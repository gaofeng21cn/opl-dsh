/** Read-only official desktop session discovery for bidirectional handoff (WP3). */
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { attachLfLineReader } from './acp-stdio.ts'
import { commandLaunch, executablePath } from './harness-registry.ts'
import { systemEnvironment } from './adapters/environment.ts'
import type {
  DesktopSessionSummary,
  DesktopSessionDiscoveryResult,
} from '../contracts/views.ts'

export type { DesktopSessionSummary, DesktopSessionDiscoveryResult }

export interface DesktopSessionDiscoveryOptions {
  command?: string
  timeoutMs?: number
  limit?: number
}

function normalizePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  return resolve(value.trim())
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
  const launch = commandLaunch(command, ['app-server', '--stdio'])
  const child = spawn(launch.command, launch.args, {
    cwd: targetCwd ?? process.cwd(),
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
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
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
      clientInfo: { name: 'opl-dsh', version: '0.2.93' },
      capabilities: { experimentalApi: true },
    })
    child.stdin?.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n')
    const response = await request('thread/list', {
      ...(targetCwd ? { cwd: targetCwd } : {}),
      limit,
    })
    const rawList: unknown[] = Array.isArray(response?.data)
      ? response.data
      : Array.isArray(response?.threads)
        ? response.threads
        : []
    const sessions = rawList
      .map(projectCodexThreadSummary)
      .filter((item: DesktopSessionSummary | undefined): item is DesktopSessionSummary => Boolean(item))
      .filter((item: DesktopSessionSummary) => !targetCwd || !item.cwd || item.cwd === targetCwd)
    return {
      harnessId: 'codex',
      supported: true,
      sessions,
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
    return {
      harnessId: 'claude',
      supported: false,
      sessions: [],
      unsupportedReason: '当前 Claude Agent SDK 仅支持按已知 sessionId 恢复，尚未开放按目录列出会话的公开接口。',
    }
  }
  if (harnessId === 'antigravity') {
    return {
      harnessId: 'antigravity',
      supported: false,
      sessions: [],
      unsupportedReason: '当前官方 agy acp 尚未开放桌面会话列表发现接口，可继续通过已知 sessionId 恢复。',
    }
  }
  return {
    harnessId,
    supported: false,
    sessions: [],
    unsupportedReason: '此执行引擎暂未提供官方桌面会话发现接口。',
  }
}
