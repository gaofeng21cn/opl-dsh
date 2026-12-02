import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import semver from 'semver'

const root = resolve(import.meta.dirname, '..')
const packageDir = join(root, 'dist/package')
const packageName = '@one-person-lab/dsh-opl'

export async function listFiles(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await listFiles(path, relative)))
    else if (entry.isFile()) files.push({ path, relative })
    else throw new Error('npm 包含非普通文件：' + relative)
  }
  return files
}

export function binaryKind(bytes) {
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])))
    return 'ELF'
  if (bytes.length >= 2 && bytes.subarray(0, 2).equals(Buffer.from('MZ'))) return 'PE/EXE'
  if (
    bytes.length >= 4 &&
    (bytes.readUInt32BE(0) === 0xfeedface ||
      bytes.readUInt32BE(0) === 0xcefaedfe ||
      bytes.readUInt32BE(0) === 0xfeedfacf ||
      bytes.readUInt32BE(0) === 0xcffaedfe ||
      bytes.readUInt32BE(0) === 0xcafebabe ||
      bytes.readUInt32BE(0) === 0xbebafeca ||
      bytes.readUInt32BE(0) === 0xcafebabf ||
      bytes.readUInt32BE(0) === 0xbfbafeca)
  )
    return 'Mach-O'
  return null
}

export async function findBinaryFiles(directory) {
  const binaryFiles = []
  for (const file of await listFiles(directory)) {
    if (/\.(?:exe|node|dll|dylib|so)$/iu.test(file.relative)) {
      binaryFiles.push({ ...file, kind: 'binary extension' })
      continue
    }
    const bytes = await readFile(file.path)
    const kind = binaryKind(bytes)
    if (kind) binaryFiles.push({ ...file, kind })
  }
  return binaryFiles
}

export async function validateManifest(manifest, directory) {
  if (manifest?.name !== packageName) throw new Error(`npm 包名必须为 ${packageName}`)
  if (!semver.valid(manifest.version))
    throw new Error(`npm 包版本不是合法 SemVer：${manifest.version}`)
  if (manifest.publishConfig?.access !== 'public')
    throw new Error('npm 包必须声明 publishConfig.access=public')
  if (
    typeof manifest.engines?.dsh !== 'string' ||
    !manifest.engines.dsh.trim() ||
    !semver.validRange(manifest.engines.dsh)
  )
    throw new Error('npm 包必须声明合法的 engines.dsh SemVer 范围')
  for (const entry of [
    './lib/index.js',
    './lib/client.js',
    './cordis.patch.yml',
    './skill/SKILL.md',
  ]) {
    const path = join(directory, entry)
    if (!(await stat(path).catch(() => null))?.isFile())
      throw new Error(`npm 包缺少入口文件：${entry}`)
  }
}

export async function preflight(directory) {
  const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  await validateManifest(manifest, directory)
  const binaries = await findBinaryFiles(directory)
  if (binaries.length)
    throw new Error(
      `npm 包包含原生二进制文件：${binaries.map((file) => `${file.relative} (${file.kind})`).join(', ')}`,
    )
  return manifest
}

export async function applyVersionOverride(directory, overrideVersion) {
  if (!overrideVersion?.trim())
    return JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  if (!semver.valid(overrideVersion))
    throw new Error(`--version 不是合法 SemVer：${overrideVersion}`)
  const path = join(directory, 'package.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  if (manifest.version !== overrideVersion) {
    manifest.version = overrideVersion
    await writeFile(path, JSON.stringify(manifest, null, 2) + '\n')
  }
  return manifest
}

export function npmViewResult(result, targetVersion) {
  const stdout = String(result.stdout ?? '').trim()
  if (result.status === 0 && stdout === targetVersion) return 'exists'
  const stderr = `${result.stderr ?? ''} ${stdout}`
  if (result.status !== 0 && /\b(?:E404|404 Not Found|HTTP 404)\b/iu.test(stderr)) return 'missing'
  return 'error'
}

export function checkPublishedVersion(targetVersion, registry) {
  const result = spawnSync(
    'npm',
    ['view', `${packageName}@${targetVersion}`, 'version', '--registry', registry],
    {
      encoding: 'utf8',
    },
  )
  const state = npmViewResult(result, targetVersion)
  if (state === 'error')
    throw new Error(
      `无法确认 npm 版本 ${targetVersion} 是否已发布：${String(result.stderr ?? '').trim()}`,
    )
  return state
}

function command(args, cwd) {
  const result = spawnSync('npm', args, { cwd, stdio: 'inherit', env: { ...process.env } })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`npm ${args[0]} 执行失败，退出码 ${result.status}`)
}

export async function publish({
  dryRun = false,
  tag = 'latest',
  skipBuild = false,
  version,
  registry = 'https://registry.npmjs.org',
}) {
  if (!skipBuild) command(['run', 'build'], root)
  const staging = await mkdtemp(join(tmpdir(), 'opl-dsh-npm-'))
  try {
    const stagedPackage = join(staging, 'package')
    await cp(packageDir, stagedPackage, { recursive: true })
    const manifest = await applyVersionOverride(stagedPackage, version)
    const checked = await preflight(stagedPackage)
    if (checked.version !== manifest.version) throw new Error('npm 包清单版本读取不一致')
    const publication = checkPublishedVersion(manifest.version, registry)
    if (publication === 'exists') {
      console.log(`版本已存在于 npm，跳过重复发布：${packageName}@${manifest.version}`)
      return { status: 'exists', version: manifest.version }
    }
    const args = ['publish', '--access', 'public', '--tag', tag, '--registry', registry]
    if (dryRun) args.push('--dry-run')
    else if (
      process.env.GITHUB_ACTIONS === 'true' &&
      process.env.ACTIONS_ID_TOKEN_REQUEST_URL &&
      process.env.NPM_CONFIG_PROVENANCE !== 'false' &&
      process.env.npm_config_provenance !== 'false'
    )
      args.push('--provenance')
    command(args, stagedPackage)
    return { status: dryRun ? 'dry-run' : 'published', version: manifest.version }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

function cli() {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      'dry-run': { type: 'boolean', default: false },
      tag: { type: 'string', default: 'latest' },
      'skip-build': { type: 'boolean', default: false },
      version: { type: 'string' },
      registry: { type: 'string', default: 'https://registry.npmjs.org' },
    },
    strict: true,
  })
  return publish({
    dryRun: parsed.values['dry-run'],
    tag: parsed.values.tag,
    skipBuild: parsed.values['skip-build'],
    version: parsed.values.version,
    registry: parsed.values.registry,
  })
}

if (import.meta.main) await cli()
