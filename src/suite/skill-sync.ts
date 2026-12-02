import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  cp,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
  chmod,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'

const helper = 'coordinator/macos-process'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function files(directory: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const result: string[] = []
  for (const entry of entries) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) result.push(...(await files(join(directory, entry.name), name)))
    else if (entry.isFile()) result.push(name)
    else throw Error(`Codex Skill 文件类型无效：${name}`)
  }
  return result
}

async function hashes(directory: string) {
  const result: Record<string, string> = Object.create(null)
  for (const name of await files(directory))
    if (name !== '.opl-install.json') result[name] = hash(await readFile(join(directory, name)))
  return result
}

function sameFiles(current: Record<string, string>, expected: Record<string, string>) {
  return (
    Object.keys(current).length === Object.keys(expected).length &&
    Object.entries(current).every(([name, digest]) => expected[name] === digest)
  )
}

function defaultSourceRoot(): string {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url))
  return join(moduleDirectory, '../skill')
}

export interface SkillSyncOptions {
  targetRoot?: string
  sourceRoot?: string
  codexHome?: string
  platform?: NodeJS.Platform
  logger?: { warn(message: string): void }
}

export async function syncCodexSkill(options: SkillSyncOptions = {}): Promise<boolean> {
  const codexHome =
    options.codexHome ??
    process.env.OPL_CODEX_HOME ??
    process.env.CODEX_HOME ??
    join(homedir(), '.codex')
  const targetRoot = options.targetRoot ?? join(codexHome, 'skills/opl-dsh-official')
  const sourceRoot = options.sourceRoot ?? defaultSourceRoot()
  const platform = options.platform ?? process.platform
  const manifestPath = join(targetRoot, '.opl-install.json')
  const targetStats = await lstat(targetRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!targetStats) return false
  const warn = (message: string) => {
    options.logger?.warn(message)
    return false
  }
  if (!targetStats.isDirectory()) return warn('Codex Skill 目录类型无效，已跳过自同步')
  const marker = await lstat(manifestPath).catch(() => undefined)
  if (!marker?.isFile()) return warn('Codex Skill 缺少有效安装清单，已跳过自同步')
  const manifestBytes = await readFile(manifestPath, 'utf8')
  let manifest: { owner?: string; files?: Record<string, string> }
  try {
    manifest = JSON.parse(manifestBytes) as typeof manifest
  } catch {
    return warn('Codex Skill 安装清单无效，已跳过自同步')
  }
  if (
    manifest?.owner !== 'opl-dsh-suite' ||
    !manifest.files ||
    Array.isArray(manifest.files) ||
    typeof manifest.files !== 'object'
  )
    return warn('Codex Skill 安装清单 owner 或 files 无效，已跳过自同步')
  const current = await hashes(targetRoot).catch(() => null)
  if (!current || !sameFiles(current, manifest.files))
    return warn('Codex Skill 含手动修改或清单外文件，已跳过自同步')
  const embedded = await hashes(sourceRoot)
  const changed = Object.keys(embedded).filter(
    (name) => name !== 'config.json' && name !== helper && embedded[name] !== current[name],
  )
  if (!changed.length) return false

  const tempParent = await mkdtemp(join(dirname(targetRoot), '.opl-skill-sync-'))
  const stage = join(tempParent, 'skill')
  const backup = join(tempParent, 'previous')
  let keepBackup = false
  try {
    await cp(targetRoot, stage, { recursive: true })
    for (const name of changed) {
      const file = join(stage, name)
      await mkdir(dirname(file), { recursive: true })
      await cp(join(sourceRoot, name), file)
      if (hash(await readFile(file)) !== embedded[name]) throw Error('嵌入的 Codex Skill 已变化')
    }
    if (platform === 'darwin' && current[helper]) await chmod(join(stage, helper), 0o700)
    const next = {
      ...current,
      ...Object.fromEntries(changed.map((name) => [name, embedded[name]])),
    }
    if (!sameFiles(await hashes(stage), next)) throw Error('Codex Skill 暂存内容校验失败')
    await writeFile(
      join(stage, '.opl-install.json'),
      JSON.stringify({ ...manifest, files: next }) + '\n',
      { mode: 0o600 },
    )
    const latest = await lstat(targetRoot)
    if (
      latest.ino !== targetStats.ino ||
      !latest.isDirectory() ||
      (await readFile(manifestPath, 'utf8')) !== manifestBytes ||
      !sameFiles(await hashes(targetRoot), current)
    )
      return warn('Codex Skill 在同步期间已变化，已保留当前内容')
    await rename(targetRoot, backup)
    keepBackup = true
    try {
      await rename(stage, targetRoot)
    } catch (error) {
      await rename(backup, targetRoot)
      keepBackup = false
      throw error
    }
    keepBackup = false
    return true
  } finally {
    if (!keepBackup) await rm(tempParent, { recursive: true, force: true })
  }
}

export function startSkillSync(ctx: { logger: { warn(message: string): void } }): void {
  void syncCodexSkill({ logger: ctx.logger }).catch((error) => {
    ctx.logger.warn(`Codex Skill 自同步失败，已继续启动 Host：${String(error)}`)
  })
}
