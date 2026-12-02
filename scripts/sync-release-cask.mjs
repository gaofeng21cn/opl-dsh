import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = 'gaofeng21cn/opl-dsh'
const archiveName = 'OPL-DSH-Enhancements.zip'
const manifestName = 'release-manifest.json'
const caskPath = 'Casks/opl-dsh.rb'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const versionLine = /^  version "(\d+\.\d+\.\d+)"$/m
const sha256Line = /^  sha256 "([a-f0-9]{64})"$/m

export async function readPublicCaskRelease(release, directory, expectedTag) {
  const tag = release.tag_name
  if (
    release.draft !== false ||
    release.prerelease !== false ||
    !/^opl-dsh-v\d+\.\d+\.\d+$/.test(tag ?? '') ||
    (expectedTag && expectedTag !== tag)
  )
    throw Error('Cask sync requires the canonical public Latest release')
  const version = tag.slice('opl-dsh-v'.length)
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]))
  const bytes = await readFile(join(directory, archiveName))
  const asset = assets.get(archiveName)
  const sha256 = digest(bytes)
  if (!bytes.length || asset?.size !== bytes.length || asset.digest !== 'sha256:' + sha256)
    throw Error('Public release asset digest differs: ' + archiveName)
  const manifest = JSON.parse(await readFile(join(directory, manifestName), 'utf8'))
  if (
    manifest.tagName !== tag ||
    manifest.releaseVersion !== version ||
    manifest.enhancement?.asset !== archiveName ||
    manifest.enhancement?.sha256 !== 'sha256:' + sha256 ||
    manifest.enhancement?.size !== bytes.length ||
    !/^[a-f0-9]{40}$/.test(manifest.sourceCommit ?? '')
  )
    throw Error('Public release manifest does not match its tag or enhancement ZIP')
  return { tag, version, sha256, sourceCommit: manifest.sourceCommit }
}

export function updateCaskMetadata(current, { version, sha256 }) {
  const previous = current.match(versionLine)?.[1]
  if (!previous || !sha256Line.test(current))
    throw Error('Cask version or SHA-256 stanza is missing')
  const [oldMajor, oldMinor, oldPatch] = previous.split('.').map(Number)
  const [newMajor, newMinor, newPatch] = version.split('.').map(Number)
  if ((newMajor - oldMajor || newMinor - oldMinor || newPatch - oldPatch) < 0)
    throw Error('Cask already points to a newer version')
  return current
    .replace(versionLine, '  version "' + version + '"')
    .replace(sha256Line, '  sha256 "' + sha256 + '"')
}

export async function syncReleaseCask(root) {
  if (process.env.GITHUB_REPOSITORY !== repository) throw Error('Unexpected release repository')
  const command = (program, args) =>
    execFileSync(program, args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  const git = (...args) => command('git', args)
  const latest = () =>
    JSON.parse(command('gh', ['api', 'repos/' + repository + '/releases/latest']))
  const release = latest()
  const expectedTag = process.env.OPL_RELEASE_TAG
  if (
    !/^opl-dsh-v\d+\.\d+\.\d+$/.test(release.tag_name ?? '') ||
    (expectedTag && release.tag_name !== expectedTag)
  )
    throw Error('Public Latest has moved or has an invalid tag')

  const directory = await mkdtemp(join(tmpdir(), 'opl-dsh-public-release-'))
  try {
    command('gh', [
      'release',
      'download',
      release.tag_name,
      '--repo',
      repository,
      '--dir',
      directory,
      '--pattern',
      archiveName,
      '--pattern',
      manifestName,
    ])
    const identity = await readPublicCaskRelease(release, directory, expectedTag)
    if (git('status', '--porcelain')) throw Error('Cask sync requires a clean checkout')
    for (let attempt = 0; attempt <= 3; attempt++) {
      git('fetch', 'origin', 'main', '--tags')
      const sourceCommit = git('rev-parse', identity.tag + '^{commit}')
      if (sourceCommit !== identity.sourceCommit)
        throw Error('Public release manifest does not match its canonical tag')
      git('merge-base', '--is-ancestor', sourceCommit, 'origin/main')
      const readback = latest()
      if (
        readback.id !== release.id ||
        readback.tag_name !== identity.tag ||
        readback.draft !== false ||
        readback.prerelease !== false ||
        !readback.assets.some(
          (asset) => asset.name === archiveName && asset.digest === 'sha256:' + identity.sha256,
        )
      )
        throw Error('Public Latest changed during Cask sync')
      const current = git('show', 'origin/main:' + caskPath)
      const updated = updateCaskMetadata(current, identity)
      if (updated === current) {
        console.log(
          JSON.stringify({
            ...identity,
            sourceCommit,
            homebrew: 'passed',
            mainCommit: git('rev-parse', 'origin/main'),
          }),
        )
        return
      }
      if (attempt === 3) throw Error('Cask update did not reach main after 3 push attempts')
      git('switch', '--detach', 'origin/main')
      await writeFile(join(root, caskPath), updated)
      command('ruby', ['-c', caskPath])
      git('add', '--', caskPath)
      git(
        '-c',
        'user.name=github-actions[bot]',
        '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit',
        '-m',
        'chore: update Homebrew Cask to OPL DSH v' + identity.version,
      )
      // A normal push rejects a moved main. Reconcile origin/main before any retry.
      const push = spawnSync('git', ['push', 'origin', 'HEAD:main'], {
        cwd: root,
        encoding: 'utf8',
      })
      if (push.status !== 0)
        console.warn('Cask push did not confirm success, checking origin/main.')
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await syncReleaseCask(process.cwd())
