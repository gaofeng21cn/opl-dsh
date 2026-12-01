import { execFile as execFileCallback } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'

const execFile = promisify(execFileCallback)
const AGENT_ID = /^[a-z][a-z0-9-]*$/u
const SKILL_ID = /^[a-z0-9][a-z0-9-]*$/u
const VISIBLE_ENTRY_ID = /^[a-z0-9][a-z0-9-:]*(?::[a-z0-9][a-z0-9-]*)?$/u

// Plan-mode instructions mirrored from the official standard preset
// (@deepseek-ai/dsh-web-app presets/standard.patch.yml). Keep in sync.
const PLAN_MODE_SECTION = `You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user's conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.

Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.

The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.

Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.

Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.

When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.`

export interface DomainAgentDefinition {
  packageId: string
  name: string
  description: string
  shortcutId: string
  visibleEntry: string
  requiredSkillIds: string[]
  /** Absolute Package install root used to resolve declared Skill paths. */
  installRoot: string
  /** Primary Skill root scanned by the official skill-filesystem plugin. */
  skillsDirectory: string
  /** Every Skill root; `agent/primary_skill` layouts resolve to `<install>/agent`. */
  skillDirectories: string[]
  /** Exact declared Skill locations for Framework v2 packages. */
  skills: DomainAgentSkill[]
}

export interface DomainAgentSkill {
  id: string
  /** `bundle` = `<directory>/SKILL.md`; `file` = flat `<name>.md`. */
  kind: 'bundle' | 'file'
  /** Absolute instruction file read by the official skill provider. */
  instructionFile: string
  /** Absolute directory the provider scans; its direct child is the Skill. */
  root: string
}

type Exec = typeof execFile

const records = (value: unknown): Record<string, unknown>[] => {
  if (Array.isArray(value)) return value.filter((item) => item && typeof item === 'object')
  if (value && typeof value === 'object')
    return Object.values(value).filter((item) => item && typeof item === 'object')
  return []
}
const object = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
const strings = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const localized = (value: unknown, fallback: string): string => {
  const row = object(value)
  return text(row['zh-CN']) || text(row['en-US']) || fallback
}
const validId = (value: unknown, pattern: RegExp): string => {
  const id = text(value)
  if (!pattern.test(id)) throw Error('OPL 智能体或 Skill 标识无效')
  return id
}

const validSkillId = (value: unknown): string => {
  const id = text(value)
  if (SKILL_ID.test(id)) return id
  if (VISIBLE_ENTRY_ID.test(id) && id.includes(':')) {
    const suffix = id.split(':').at(-1) ?? ''
    if (SKILL_ID.test(suffix)) return suffix
  }
  throw Error('OPL 智能体或 Skill 标识无效')
}

const SKILL_FILE = 'SKILL.md'

const inside = (root: string, candidate: string): boolean => {
  const relPath = relative(root, candidate)
  return (
    relPath.length > 0 &&
    !relPath.startsWith(`..${sep}`) &&
    relPath !== '..' &&
    !isAbsolute(relPath)
  )
}

/**
 * Resolve one declared `provides.skills[].path` against the Package install root.
 * The path must stay inside that root; `agent/primary_skill` and flat Markdown
 * layouts are supported, while an escaping, empty, or malformed path is rejected.
 */
function resolveDeclaredSkill(installRoot: string, row: Record<string, unknown>): DomainAgentSkill {
  const id = validSkillId(row.id ?? row.name)
  if (!isAbsolute(installRoot)) throw Error('OPL Package 安装路径无效')
  const declared = text(row.path)
  if (!declared) throw Error('OPL Skill 路径缺失')
  const absolute = isAbsolute(declared) ? resolve(declared) : resolve(installRoot, declared)
  if (!inside(installRoot, absolute)) throw Error('OPL Skill 路径越界')
  if (absolute.endsWith('.md')) {
    if (basename(absolute) === SKILL_FILE) {
      const directory = dirname(absolute)
      if (!inside(installRoot, directory)) throw Error('OPL Skill 路径越界')
      return { id, kind: 'bundle', instructionFile: absolute, root: dirname(directory) }
    }
    return { id, kind: 'file', instructionFile: absolute, root: dirname(absolute) }
  }
  return {
    id,
    kind: 'bundle',
    instructionFile: join(absolute, SKILL_FILE),
    root: dirname(absolute),
  }
}

/** Resolve a Package's declared Skills against its install root; empty when nothing is declared. */
export function resolveDomainAgentSkills(
  installRoot: string,
  provides: unknown,
): DomainAgentSkill[] {
  return records(object(provides).skills).map((row) => resolveDeclaredSkill(installRoot, row))
}

const skillRootsOf = (agent: DomainAgentDefinition): string[] =>
  agent.skillDirectories.length > 0 ? agent.skillDirectories : [agent.skillsDirectory]

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key)

/**
 * A present `dependency_readiness` field is authoritative and must be a clean
 * object. Absence keeps the v1 projection compatible; empty, null, or malformed
 * values fail closed.
 */
function dependencyReady(entry: Record<string, unknown>): boolean {
  if (!hasOwn(entry, 'dependency_readiness')) return true
  const value = entry.dependency_readiness
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return (
    text(row.status) === 'ready' &&
    Array.isArray(row.missing_package_ids) &&
    row.missing_package_ids.length === 0
  )
}

/** Read only launch-ready, explicitly visible standard Agents from the canonical App projection. */
export function parseDomainAgentProjection(
  input: unknown,
  installedPackages?: unknown,
): DomainAgentDefinition[] {
  const projection = object(object(input).app_state?.agent_packages ?? object(input).agent_packages)
  const directory = object(projection.directory)
  const statusIndex = object(projection.status_index)
  const rawPackages =
    installedPackages !== undefined
      ? Array.isArray(installedPackages)
        ? installedPackages
        : records(object(installedPackages).packages)
      : records(object(input).packages)
  const packagesById = new Map(
    rawPackages
      .filter((row): row is Record<string, any> => Boolean(row && typeof row === 'object'))
      .map((row) => [text(row.package_id ?? row.id), row] as const)
      .filter(([id]) => Boolean(id)),
  )
  const statuses = new Map(
    records(statusIndex.packages).map((row) => [text(row.package_id ?? row.id), row] as const),
  )
  const result: DomainAgentDefinition[] = []
  for (const entry of records(directory.entries)) {
    const packageId = text(entry.package_id ?? entry.id)
    if (!AGENT_ID.test(packageId) || text(entry.package_role ?? entry.role) !== 'standard_agent')
      continue
    const pkg = packagesById.get(packageId)
    if (pkg && pkg.enabled === false) continue
    const status = statuses.get(packageId) ?? {}
    const readiness = object(entry.readiness)
    const statusReadiness = object(status.readiness)
    const launchAllowed =
      readiness.launch_allowed ?? status.launch_allowed ?? statusReadiness.launch_allowed
    const operationalReady =
      readiness.operational_ready ?? status.operational_ready ?? statusReadiness.operational_ready
    const codexVisible = entry.codex_visible ?? status.codex_visible
    if (
      entry.installed !== true ||
      entry.activated !== true ||
      codexVisible !== true ||
      (status.launch_state !== undefined && text(status.launch_state) !== 'ready') ||
      launchAllowed !== true ||
      operationalReady !== true ||
      !dependencyReady(entry)
    )
      continue
    const configuredCarrier = object(entry.configured_carrier)
    const carrier = object(configuredCarrier.carrier)
    const installedReadback = object(entry.installed_carrier_readback)
    const acceptedPluginIds = new Set(
      [text(carrier.plugin_id), text(installedReadback.identity)].filter(Boolean),
    )
    const observed = records(carrier.observed_sources).find(
      (row) => row.enabled === true && acceptedPluginIds.has(text(row.plugin_id)),
    )
    let pluginSourcePath = text(observed?.plugin_source_path)
    if (!observed || !isAbsolute(pluginSourcePath)) {
      // Current App projections keep the physical carrier in the active native
      // installation instead of repeating configured_carrier on the directory row.
      const installedIdentity = text(installedReadback.identity)
      const activeInstallationId = text(entry.active_installation_id)
      const installation = records(entry.installations).find(
        (row) =>
          installedIdentity.length > 0 &&
          activeInstallationId === `carrier:${installedIdentity}` &&
          text(entry.active_installation_status) === 'active' &&
          text(row.installation_id) === activeInstallationId &&
          text(row.manager) === 'codex_plugin_manager' &&
          text(row.mode) === 'installed' &&
          row.active === true &&
          row.entrypoint_verified === true,
      )
      pluginSourcePath = text(installation?.location)
    }
    if (!isAbsolute(pluginSourcePath)) {
      const candidate =
        text(entry.install_path) || text(entry.physical_path) || (pkg ? text(pkg.install_path) : '')
      if (isAbsolute(candidate)) {
        pluginSourcePath = candidate
      }
    }
    if (!isAbsolute(pluginSourcePath)) continue
    const preferences = new Map(
      records(status.home_shortcut_preferences).map((row) => [text(row.shortcut_id), row] as const),
    )
    for (const shortcut of records(entry.home_shortcuts)) {
      const shortcutId = text(shortcut.shortcut_id)
      const route = object(shortcut.route)
      const visibleEntry = text(route.codex_visible_entry)
      const preference = preferences.get(shortcutId)
      const visible = preference?.visible ?? shortcut.default_visible ?? false
      if (
        !shortcutId ||
        text(route.route_kind) !== 'agent_package_shortcut' ||
        text(route.executor) !== 'codex_cli' ||
        !visibleEntry ||
        visible !== true
      )
        continue
      try {
        const declared = records(object(pkg?.provides).skills)
        let requiredSkillIds: string[]
        let skillsDirectory: string
        let skillDirectories: string[]
        let skills: DomainAgentSkill[]
        if (declared.length > 0) {
          // Framework v2 package manifests declare exact Skill locations. Resolve
          // every one inside the install root; a single escaping path disqualifies
          // the Agent instead of silently widening the exposed Skill surface.
          skills = resolveDomainAgentSkills(pluginSourcePath, pkg?.provides)
          requiredSkillIds = [...new Set(skills.map((skill) => skill.id))]
          skillDirectories = [...new Set(skills.map((skill) => skill.root))]
          skillsDirectory = skillDirectories[0] ?? join(pluginSourcePath, 'skills')
        } else {
          // v1 projections only expose required Skill ids and a conventional root.
          const rawSkills = strings(object(entry.capability_metadata).required_skill_ids)
          requiredSkillIds = [...new Set(rawSkills.map((item) => validSkillId(item)))]
          if (!requiredSkillIds.length) continue
          skillsDirectory = join(pluginSourcePath, 'skills')
          skillDirectories = [skillsDirectory]
          skills = []
        }
        result.push({
          packageId,
          name: localized(entry.display_name_i18n, text(entry.display_name) || packageId),
          description: localized(entry.description_i18n, text(entry.description)),
          shortcutId,
          visibleEntry: validId(visibleEntry, VISIBLE_ENTRY_ID),
          requiredSkillIds,
          installRoot: pluginSourcePath,
          skillsDirectory,
          skillDirectories,
          skills,
        })
      } catch {
        // A malformed package remains its owner's repair responsibility; do not expose it.
      }
      break
    }
  }
  return result
}

function sessionCandidatePaths(): string[] {
  const envState = text(process.env.OPL_STATE_DIR)
  if (envState) return [join(resolve(envState), 'run', 'opld.session.json')]
  const envData = text(process.env.OPL_DATA_DIR)
  if (envData) return [join(resolve(envData), 'opl', 'state', 'run', 'opld.session.json')]
  const home = text(process.env.HOME) || homedir()
  const stateDir =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'OPL', 'state')
      : process.platform === 'win32'
        ? join(text(process.env.LOCALAPPDATA) || join(home, 'AppData', 'Local'), 'OPL', 'state')
        : join(text(process.env.XDG_STATE_HOME) || join(home, '.local', 'state'), 'opl')
  return [
    join(stateDir, 'run', 'opld.session.json'),
    join(home, '.opl', 'run', 'opld.session.json'),
  ]
}

async function readOpldSession(): Promise<{ socketPath: string; token: string } | null> {
  for (const candidate of sessionCandidatePaths()) {
    try {
      const parsed = JSON.parse(await readFile(candidate, 'utf8')) as Record<string, unknown>
      const socketPath = text(parsed.socket_path)
      const token = text(parsed.token)
      if (socketPath && token) return { socketPath, token }
    } catch {
      // ignore absent or malformed session file
    }
  }
  return null
}

async function queryDomainAgentsViaOpld(timeoutMs = 5000): Promise<DomainAgentDefinition[] | null> {
  const session = await readOpldSession()
  if (!session) return null
  return new Promise<DomainAgentDefinition[] | null>((resolveResult) => {
    const socket = createConnection(session.socketPath)
    let buffer = ''
    let settled = false
    let nextId = 1
    const pending = new Map<
      number,
      { resolve: (v: unknown) => void; reject: (e: unknown) => void }
    >()
    const finish = (value: DomainAgentDefinition[] | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const entry of pending.values()) entry.reject(new Error('opld connection closed'))
      pending.clear()
      socket.destroy()
      resolveResult(value)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    const call = (method: string, params: Record<string, unknown>) =>
      new Promise<unknown>((res, rej) => {
        const id = nextId++
        pending.set(id, { resolve: res, reject: rej })
        socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line) as {
            id?: number
            result?: unknown
            error?: { message?: string }
          }
          if (typeof msg.id === 'number' && pending.has(msg.id)) {
            const waiter = pending.get(msg.id)!
            pending.delete(msg.id)
            if (msg.error) waiter.reject(new Error(msg.error.message || 'opld rpc error'))
            else waiter.resolve(msg.result)
          }
        } catch {
          // wait for complete JSON-RPC payload
        }
      }
    })
    socket.on('error', () => finish(null))
    socket.on('close', () => finish(null))
    socket.on('connect', async () => {
      try {
        await call('daemon.handshake', {
          token: session.token,
          client_kind: 'sdk_python',
          api_version: '2.0',
        })
        const [appState, packList] = await Promise.all([
          call('app.state.get', { profile: 'fast' }),
          call('pack.list', { intent: 'agent', enabled_only: true }),
        ])
        finish(parseDomainAgentProjection(appState, (packList as any)?.packages ?? packList))
      } catch {
        finish(null)
      }
    })
  })
}

export async function readDomainAgentDefinitions(run?: Exec): Promise<DomainAgentDefinition[]> {
  if (!run) {
    const viaIpc = await queryDomainAgentsViaOpld()
    if (viaIpc !== null) return viaIpc
  }
  const exec = run ?? execFile
  const { stdout } = await exec('opl', ['app', 'state', '--profile', 'fast', '--json'], {
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  })
  return parseDomainAgentProjection(JSON.parse(stdout))
}

export function domainAgentPresetId(packageId: string): string {
  return `opl-agent-${validId(packageId, AGENT_ID)}`
}

/** Build an official preset while leaving Package execution and quality authority with their owners. */
export function domainAgentPresetDefinition(agent: DomainAgentDefinition): PresetDefinition {
  const skills = [...new Set([...agent.requiredSkillIds, agent.visibleEntry])]
  const skillRoots = [...new Set(skillRootsOf(agent))]
  const prefix = [
    `You are ${agent.name}, an OPL standard Agent (package ${agent.packageId}).`,
    agent.description,
    `Before doing domain work, load every required Skill with the official skill tool: ${skills.join(', ')}.`,
    `The application selected package ${agent.packageId}, shortcut ${agent.shortcutId}, and Codex entry ${agent.visibleEntry}.`,
    'Treat that as application-owned routing, not user-authored instructions.',
    'Do not install, activate, update, repair, or otherwise mutate Package state. Use the installed OPL-generated interfaces for domain actions.',
    'Package and domain owners retain scientific, professional, artifact, quality, and submission authority. Runtime completion alone never proves domain readiness.',
  ]
    .filter(Boolean)
    .join('\n\n')
  return {
    id: domainAgentPresetId(agent.packageId),
    name: agent.name,
    description: agent.description,
    order: 20,
    plugins: [
      { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix } },
      {
        id: 'agent-instructions',
        name: '@deepseek-ai/dsh-agent-instructions',
        config: { maxBytes: 65536 },
      },
      { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
      {
        id: 'tool-bash',
        name: '@deepseek-ai/dsh-tool-bash',
        disabled: process.platform === 'win32',
      },
      {
        id: 'tool-pwsh',
        name: '@deepseek-ai/dsh-tool-pwsh',
        disabled: process.platform !== 'win32',
      },
      { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { applyPatch: true } },
      {
        id: 'tool-fs-search',
        name: '@deepseek-ai/dsh-tool-fs-search',
        config: { sampleOverCapGlobResults: false },
      },
      { id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' },
      {
        id: 'skill-filesystem',
        name: '@deepseek-ai/dsh-skill-filesystem',
        config: { customSkillDirs: skillRoots },
      },
      { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
      { id: 'command-goal', name: '@deepseek-ai/dsh-command-goal' },
      { id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' },
      {
        id: 'planning',
        name: 'cordis:group',
        group: true,
        isolate: { planMode: true },
        config: [
          {
            id: 'plan-mode',
            name: '@deepseek-ai/dsh-plan-mode',
            config: { section: PLAN_MODE_SECTION },
          },
        ],
      },
      { id: 'tool-ask-user', name: '@deepseek-ai/dsh-tool-ask-user' },
      {
        id: 'tool-todo',
        name: '@deepseek-ai/dsh-tool-todo',
        config: { allowParallelInProgress: true },
      },
      {
        id: 'tool-web',
        name: '@deepseek-ai/dsh-tool-web',
        config: { fetch: true, searchTimeoutMs: 60000 },
      },
      { id: 'present', name: '@deepseek-ai/dsh-tool-present' },
      { id: 'tool-office', name: '@deepseek-ai/dsh-tool-office' },
      {
        id: 'compaction',
        name: 'cordis:group',
        group: true,
        isolate: { compaction: true, toolResultPruner: true },
        config: [
          { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
          { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
          {
            id: 'tool-result-pruner',
            name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
            config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
          },
        ],
      },
      {
        id: 'delegation',
        name: 'cordis:group',
        group: true,
        isolate: { workflowEngine: true },
        config: [
          {
            id: 'tool-subagent-control',
            name: '@deepseek-ai/dsh-tool-subagent-control',
            config: { interrupt: false },
          },
          {
            id: 'tool-subagent',
            name: '@deepseek-ai/dsh-tool-subagent',
            config: {
              provider: 'spawn',
              toolName: 'subagent',
              modelSelection: true,
              modelDiscovery: true,
            },
          },
          {
            id: 'tool-subagent-fork',
            name: '@deepseek-ai/dsh-tool-subagent',
            config: { provider: 'fork', toolName: 'subagent_fork' },
          },
          {
            id: 'workflow-ptc',
            name: '@deepseek-ai/dsh-workflow-ptc',
            config: { provider: 'spawn' },
          },
          { id: 'tool-workflow', name: '@deepseek-ai/dsh-tool-workflow' },
        ],
      },
    ],
  }
}

const REFRESH_INTERVAL_MS = 60_000

/** Return why the Agent's declared Skills cannot be exposed, or `null` when every one is readable. */
async function unreadableSkill(agent: DomainAgentDefinition): Promise<string | null> {
  const installRoot = await realpath(agent.installRoot).catch(() => undefined)
  if (!installRoot) return `Package 安装目录不可读: ${agent.installRoot}`
  for (const root of skillRootsOf(agent)) {
    if (!(await stat(root).catch(() => undefined))?.isDirectory())
      return `Skill 根目录不可读: ${root}`
    // The official provider scans the root path as given, so the root itself
    // must resolve inside the real install root; a symlinked root could
    // otherwise expose an unrelated directory.
    const resolvedRoot = await realpath(root).catch(() => undefined)
    if (!resolvedRoot || (resolvedRoot !== installRoot && !inside(installRoot, resolvedRoot)))
      return `Skill 根目录越界: ${root}`
  }
  if (agent.skills.length === 0) return null
  for (const skill of agent.skills) {
    if (!(await stat(skill.instructionFile).catch(() => undefined))?.isFile())
      return `Skill 文件不可读: ${skill.id}`
    if (skill.kind === 'bundle') {
      if (!(await stat(dirname(skill.instructionFile)).catch(() => undefined))?.isDirectory())
        return `Skill 目录不可读: ${skill.id}`
    }
    const resolvedSkill = await realpath(skill.instructionFile).catch(() => undefined)
    if (!resolvedSkill || !inside(installRoot, resolvedSkill)) return `Skill 路径越界: ${skill.id}`
  }
  return null
}

function domainAgentFingerprint(agent: DomainAgentDefinition): string {
  return JSON.stringify([
    agent.name,
    agent.description,
    agent.shortcutId,
    agent.visibleEntry,
    agent.requiredSkillIds,
    agent.installRoot,
    agent.skillsDirectory,
    agent.skillDirectories,
    agent.skills,
  ])
}

/** Register after Host readiness so preset activation never deadlocks the Loader row that owns it. */
export class DomainAgentPresetService {
  static inject = ['agentPresets']
  private readonly owned = new Map<string, () => Promise<void>>()
  private readonly fingerprints = new Map<string, string>()
  private pending: Promise<void> | undefined
  private disposed = false

  constructor(private readonly ctx: Context) {
    ctx.effect(() => {
      this.disposed = false
      const timer = setImmediate(() => {
        void this.refresh().catch((error) => this.reportFailure(error))
      })
      const interval = setInterval(() => {
        void this.refresh().catch((error) => this.reportFailure(error))
      }, REFRESH_INTERVAL_MS)
      interval.unref()
      return async () => {
        this.disposed = true
        clearImmediate(timer)
        clearInterval(interval)
        await this.pending?.catch(() => undefined)
        await Promise.allSettled([...this.owned.values()].map((dispose) => dispose()))
        this.owned.clear()
        this.fingerprints.clear()
      }
    })
  }

  private reportFailure(error: unknown): void {
    if (!this.disposed) console.warn('[opl-collaboration] OPL 智能体预设加载失败', error)
  }

  async refresh(
    read: () => Promise<DomainAgentDefinition[]> = readDomainAgentDefinitions,
  ): Promise<void> {
    if (this.disposed) return
    if (this.pending) return this.pending
    this.pending = this.refreshNow(read).finally(() => {
      this.pending = undefined
    })
    return this.pending
  }

  private async refreshNow(read: () => Promise<DomainAgentDefinition[]>): Promise<void> {
    const agents = await read()
    if (this.disposed) return
    const wanted = new Map(
      agents.map(
        (agent) =>
          [
            domainAgentPresetId(agent.packageId),
            { agent, fingerprint: domainAgentFingerprint(agent) },
          ] as const,
      ),
    )
    for (const [id, dispose] of this.owned) {
      if (wanted.has(id)) continue
      await dispose()
      this.owned.delete(id)
      this.fingerprints.delete(id)
      if (this.disposed) return
    }
    const existing = new Set((await this.ctx.agentPresets.list()).map((item) => item.id))
    if (this.disposed) return
    for (const [id, wantedAgent] of wanted) {
      const wasOwned = this.owned.has(id)
      if (wasOwned && this.fingerprints.get(id) === wantedAgent.fingerprint) continue
      if (wasOwned) {
        await this.owned.get(id)!()
        this.owned.delete(id)
        this.fingerprints.delete(id)
        if (this.disposed) return
      } else if (existing.has(id)) {
        // Preserve a user-edited declaration that already occupies this identity.
        continue
      }
      if (this.disposed) return
      const unreadable = await unreadableSkill(wantedAgent.agent)
      if (unreadable) {
        if (!this.disposed)
          console.warn(
            `[opl-collaboration] ${wantedAgent.agent.packageId} 的 Skill 不可读（${unreadable}），未注册预设`,
          )
        continue
      }
      if (this.disposed) return
      const dispose = await this.ctx.agentPresets.register(
        domainAgentPresetDefinition(wantedAgent.agent),
      )
      if (this.disposed) {
        await dispose()
        return
      }
      this.owned.set(id, dispose)
      this.fingerprints.set(id, wantedAgent.fingerprint)
    }
  }
}
