/** Read-only official desktop session discovery for bidirectional handoff (WP3). */
import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { getSessionInfo, listSessions } from '@anthropic-ai/claude-agent-sdk'
import { attachLfLineReader } from './acp-stdio.ts'
import { commandLaunch, executablePath } from './harness-registry.ts'
import { systemEnvironment } from './adapters/environment.ts'
import type { DesktopSessionSummary, DesktopSessionDiscoveryResult } from '../contracts/views.ts'

export type { DesktopSessionSummary, DesktopSessionDiscoveryResult }

declare const __OPL_SUITE_VERSION__: string | undefined

export interface ClaudeListedSession {
  sessionId: string
  summary?: string
  customTitle?: string
  firstPrompt?: string
  lastModified?: number
  cwd?: string
  archived?: boolean
}

export interface DesktopSessionDiscoveryOptions {
  command?: string
  timeoutMs?: number
  limit?: number
  clientVersion?: string
  /** Test hook to avoid hitting the real filesystem in unit tests. */
  listClaudeSessions?: (options: {
    dir?: string
    limit?: number
    includeWorktrees?: boolean
  }) => Promise<readonly ClaudeListedSession[]>
  /** Test hook for verifying a specific Claude session before binding. */
  getClaudeSessionInfo?: (
    sessionId: string,
    options?: { dir?: string },
  ) => Promise<{ sessionId: string; cwd?: string } | undefined>
}

export function supportsDesktopSessionDiscovery(harnessId: string): boolean {
  return harnessId === 'codex' || harnessId === 'claude'
}

function normalizePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  return resolve(value.trim())
}

async function canonicalPath(value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined
  try {
    return await realpath(value)
  } catch {
    return value
  }
}

async function matchesWorkspaceCwd(
  candidate: string | undefined,
  targetNormalized: string | undefined,
  targetCanonical: string | undefined,
): Promise<boolean> {
  if (!targetNormalized || !candidate) return true
  if (candidate === targetNormalized || candidate === targetCanonical) return true
  const canonicalCandidate = await canonicalPath(candidate)
  return canonicalCandidate === targetNormalized || canonicalCandidate === targetCanonical
}

function sortDesktopSessions(sessions: DesktopSessionSummary[]): DesktopSessionSummary[] {
  return [...sessions].sort((left, right) => {
    const leftTs = left.updatedAt ? Date.parse(left.updatedAt) : Number.NaN
    const rightTs = right.updatedAt ? Date.parse(right.updatedAt) : Number.NaN
    const leftValid = Number.isFinite(leftTs)
    const rightValid = Number.isFinite(rightTs)
    if (leftValid && rightValid) return rightTs - leftTs
    if (leftValid !== rightValid) return leftValid ? -1 : 1
    return 0
  })
}

function codexUpdatedAt(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  // The official Thread schema uses Unix seconds.
  if (typeof value !== 'number') return undefined
  const date = new Date(value * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function projectCodexThreadSummary(raw: unknown): DesktopSessionSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const item = raw as Record<string, unknown>
  const sessionId = typeof item.id === 'string' ? item.id.trim() : ''
  if (!sessionId) return undefined
  const titleCandidate = [item.name, item.title, item.preview].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  )
  const title = (titleCandidate ?? sessionId).trim().slice(0, 120)
  const cwd = normalizePath(item.cwd)
  const updatedAt = codexUpdatedAt(item.updatedAt ?? item.updated_at)
  const status = typeof item.status === 'string' ? item.status.toLowerCase() : ''
  const statusType = (item.status as { type?: unknown } | null | undefined)?.type
  const active =
    statusType === 'active' ||
    item.active === true ||
    item.hasActiveTurn === true ||
    status === 'running' ||
    status === 'in_progress'
  return {
    sessionId,
    title,
    ...(cwd ? { cwd } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(active ? { active: true } : {}),
  }
}

async function listCodexDesktopSessions(
  cwd: string,
  options: DesktopSessionDiscoveryOptions = {},
): Promise<DesktopSessionDiscoveryResult> {
  const command = await executablePath(options.command || 'codex', 'codex')
  if (!command) {
    return {
      harnessId: 'codex',
      supported: false,
      sessions: [],
      unsupportedReason: '未找到本机官方 Codex CLI，无法读取桌面会话列表。',
    }
  }
  const timeoutMs = options.timeoutMs ?? 8000
  const limit = Math.max(1, Math.min(options.limit ?? 20, 50))
  const targetCwd = normalizePath(cwd)
  const canonicalTargetCwd = await canonicalPath(targetCwd)
  const launch = commandLaunch(command, ['app-server', '--stdio'])
  const child = spawn(launch.command, launch.args, {
    cwd: canonicalTargetCwd ?? targetCwd ?? process.cwd(),
    env: {
      ...systemEnvironment(),
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  })
  child.stderr?.resume()

  let seq = 0
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void }
  >()
  const request = (method: string, params: object): Promise<any> =>
    new Promise((resolveReq, rejectReq) => {
      if (!child.stdin?.writable) {
        rejectReq(Error('Codex app-server stdin 不可用'))
        return
      }
      const id = ++seq
      pending.set(id, { resolve: resolveReq, reject: rejectReq })
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })

  const failAll = (error: Error) => {
    for (const item of pending.values()) item.reject(error)
    pending.clear()
  }
  child.once('error', () => failAll(Error('无法启动 Codex app-server')))
  child.once('exit', () => failAll(Error('Codex app-server 提前退出')))

  const reader = attachLfLineReader(child.stdout!, (line) => {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg?.id === undefined || msg.method) return
    const waiter = pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id)
    if (msg.error) waiter.reject(Error('Codex app-server 拒绝会话发现请求'))
    else waiter.resolve(msg.result)
  })

  const timer = setTimeout(() => {
    failAll(Error('读取 Codex 桌面会话超时'))
    try {
      child.kill('SIGTERM')
    } catch {
      // ignore
    }
  }, timeoutMs)

  try {
    await request('initialize', {
      clientInfo: {
        name: 'opl-dsh',
        version:
          options.clientVersion ??
          (typeof __OPL_SUITE_VERSION__ === 'string' ? __OPL_SUITE_VERSION__ : '0.2.93'),
      },
      capabilities: { experimentalApi: true },
    })
    child.stdin?.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n')
    const response = await request('thread/list', {
      ...(canonicalTargetCwd ? { cwd: canonicalTargetCwd } : targetCwd ? { cwd: targetCwd } : {}),
      limit,
    })
    const rawList: unknown[] = Array.isArray(response?.data)
      ? response.data
      : Array.isArray(response?.threads)
        ? response.threads
        : []
    const parsed = rawList
      .map(projectCodexThreadSummary)
      .filter((item: DesktopSessionSummary | undefined): item is DesktopSessionSummary =>
        Boolean(item),
      )
    const matched: DesktopSessionSummary[] = []
    for (const item of parsed) {
      if (await matchesWorkspaceCwd(item.cwd, targetCwd, canonicalTargetCwd)) matched.push(item)
    }
    return {
      harnessId: 'codex',
      supported: true,
      sessions: sortDesktopSessions(matched),
    }
  } catch (error) {
    return {
      harnessId: 'codex',
      supported: false,
      sessions: [],
      unsupportedReason:
        error instanceof Error ? error.message : '无法通过官方 Codex 接口读取桌面会话。',
    }
  } finally {
    clearTimeout(timer)
    reader.close()
    try {
      child.stdin?.end()
    } catch {
      // ignore
    }
    if (child.exitCode === null) {
      try {
        child.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
  }
}

async function listClaudeDesktopSessions(
  cwd: string,
  options: DesktopSessionDiscoveryOptions = {},
): Promise<DesktopSessionDiscoveryResult> {
  const targetCwd = normalizePath(cwd)
  if (!targetCwd) {
    return {
      harnessId: 'claude',
      supported: false,
      sessions: [],
      unsupportedReason: '未指定有效的项目目录。',
    }
  }
  const canonicalTargetCwd = await canonicalPath(targetCwd)
  const limit = Math.max(1, Math.min(options.limit ?? 20, 50))
  const listFn = options.listClaudeSessions ?? listSessions
  try {
    const rawList = await listFn({
      dir: canonicalTargetCwd ?? targetCwd,
      limit,
      includeWorktrees: false,
    })
    const sessions: DesktopSessionSummary[] = []
    for (const item of rawList) {
      if (item.archived === true) continue
      const sessionId = typeof item.sessionId === 'string' ? item.sessionId.trim() : ''
      if (!sessionId) continue
      const itemCwd = normalizePath(item.cwd)
      if (!(await matchesWorkspaceCwd(itemCwd, targetCwd, canonicalTargetCwd))) continue
      const titleCandidate = [item.customTitle, item.summary, item.firstPrompt].find(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      )
      const updatedAt =
        typeof item.lastModified === 'number' && Number.isFinite(item.lastModified)
          ? new Date(item.lastModified).toISOString()
          : undefined
      sessions.push({
        sessionId,
        title: (titleCandidate ?? sessionId).trim().slice(0, 120),
        cwd: itemCwd ?? targetCwd,
        ...(updatedAt ? { updatedAt } : {}),
      })
    }
    return {
      harnessId: 'claude',
      supported: true,
      sessions: sortDesktopSessions(sessions),
    }
  } catch {
    return {
      harnessId: 'claude',
      supported: false,
      sessions: [],
      unsupportedReason: '无法通过官方 Claude Agent SDK 读取本机会话。',
    }
  }
}

export async function verifyClaudeDesktopSession(
  sessionId: string,
  cwd: string,
  options: Pick<DesktopSessionDiscoveryOptions, 'getClaudeSessionInfo'> = {},
): Promise<boolean> {
  const targetCwd = normalizePath(cwd)
  if (!targetCwd) return false
  const canonicalTargetCwd = await canonicalPath(targetCwd)
  const reader = options.getClaudeSessionInfo ?? getSessionInfo
  const info = await reader(sessionId, { dir: canonicalTargetCwd ?? targetCwd })
  if (!info || typeof info.sessionId !== 'string' || info.sessionId.trim() !== sessionId)
    return false
  if (info.cwd) return matchesWorkspaceCwd(normalizePath(info.cwd), targetCwd, canonicalTargetCwd)
  return true
}

/**
 * List resumable official desktop sessions using only public upstream interfaces.
 * Harnesses without an official discovery API honestly report `supported: false`
 * instead of parsing private on-disk files.
 */
export async function listDesktopSessions(
  harnessId: string,
  cwd: string,
  options: DesktopSessionDiscoveryOptions = {},
): Promise<DesktopSessionDiscoveryResult> {
  if (harnessId === 'codex') {
    return listCodexDesktopSessions(cwd, options)
  }
  if (harnessId === 'claude') {
    return listClaudeDesktopSessions(cwd, options)
  }
  if (harnessId === 'antigravity') {
    return {
      harnessId: 'antigravity',
      supported: false,
      sessions: [],
      unsupportedReason:
        '当前官方 agy acp 尚未开放按项目目录发现桌面会话的结构化接口，可继续在 DSH 中按已知会话自动恢复。',
    }
  }
  return {
    harnessId,
    supported: false,
    sessions: [],
    unsupportedReason: '此执行引擎暂未提供官方桌面会话发现接口。',
  }
}
