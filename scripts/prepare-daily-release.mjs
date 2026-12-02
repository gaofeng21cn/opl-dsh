/** Daily GitHub-owned release preparation; all packaging and qualification stay in the existing workflow. */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeDailyReleaseNotes } from './daily-release-notes.mjs'
import { readOfficialDesktopFeeds } from './official-desktop-feeds.mjs'
import { officialFeedFingerprint, planReleaseRecovery } from './release-recovery.mjs'
import { validateReleaseManifest } from '../installer/release-manifest.mjs'

const repository = 'gaofeng21cn/opl-dsh'
const productPaths = [
  'src',
  'installer',
  'packaging',
  'build.mjs',
  'package.mjs',
  'package.json',
  'package-lock.json',
  'cordis.patch.yml',
  'install.sh',
  'install.ps1',
  'scripts/build-native-bridge.mjs',
]
export const bootstrapPaths = [
  'installer',
  'packaging',
  'package.mjs',
  'package.json',
  'package-lock.json',
  'build.mjs',
  'install.sh',
  'install.ps1',
  'scripts/official-desktop-feeds.mjs',
  'scripts/build-native-bridge.mjs',
]
const git = (root, args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
const stable = /^\d+\.\d+\.\d+$/
const officialVersionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const frozenOfficialVersion = (root, tag) =>
  git(root, ['for-each-ref', '--format=%(contents)', `refs/tags/${tag}`]).match(
    /^Official DeepSeek Harness: (\S+)$/m,
  )?.[1]

const readLatestRelease = () => {
  const response = spawnSync('gh', ['api', `repos/${repository}/releases/latest`], {
    encoding: 'utf8',
  })
  if (response.status !== 0 && !/HTTP 404/.test(response.stderr))
    throw Error('Cannot read public Latest; no version or tag was written')
  return response.status === 0 ? JSON.parse(response.stdout) : undefined
}

const previousReleaseTag = (root, targetRef, excludeTag) => {
  const result = spawnSync(
    'git',
    ['describe', '--tags', '--abbrev=0', '--match', 'opl-dsh-v*', `${targetRef}^`],
    { cwd: root, encoding: 'utf8' },
  )
  if (result.status !== 0) return undefined
  const tag = result.stdout.trim()
  return tag && tag !== excludeTag ? tag : undefined
}

async function ensureReleaseNotesDraft(
  root,
  { version, baseline, targetRef, officialVersion, publishedOfficialVersion },
) {
  const distDir = join(root, 'dist')
  await mkdir(distDir, { recursive: true })
  const notesFile = join(distDir, `release-notes-draft-${version}.md`)
  // Keep an explicit draft prepared for this exact version in dist/.
  try {
    await readFile(notesFile)
    return notesFile
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const range = baseline ? `${baseline}..${targetRef}` : targetRef
  let changes = git(root, [
    'log',
    '--no-merges',
    `--format=- %s ([查看提交](https://github.com/${repository}/commit/%H))`,
    range,
    '--',
    ...productPaths,
  ])
  if (publishedOfficialVersion && publishedOfficialVersion !== officialVersion)
    changes = [
      `- 跟随官方 DeepSeek Harness：\`${publishedOfficialVersion}\` → \`${officialVersion}\`；按既有双平台流程重新验收联合版本。`,
      changes,
    ]
      .filter(Boolean)
      .join('\n')
  const evidencePaths = [
    ...productPaths,
    'README.md',
    'docs',
    ':!package-lock.json',
    ':!src/generated',
    ':!docs/release-notes-*.md',
  ]
  const diff = spawnSync(
    'git',
    baseline
      ? ['diff', baseline, targetRef, '--', ...evidencePaths]
      : ['show', '--format=', targetRef, '--', ...evidencePaths],
    { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  )
  const result = await writeDailyReleaseNotes(
    {
      version,
      baseline: baseline ?? null,
      sourceCommit: git(root, ['rev-parse', targetRef]),
      officialVersion,
      publishedOfficialVersion: publishedOfficialVersion ?? null,
      commitsMarkdown: changes,
      commitDetails: git(root, [
        'log',
        '--no-merges',
        '--format=%h %s%n%b',
        range,
        '--',
        ...productPaths,
      ]),
      diff: diff.status === 0 ? diff.stdout : '',
      diffComplete: diff.status === 0,
    },
    {
      apiKey: process.env.OPL_RELEASE_NOTES_CODEX_API_KEY,
      copilotToken: process.env.GITHUB_TOKEN,
    },
  )
  await writeFile(notesFile, result.notes)
  console.log(
    JSON.stringify({
      releaseNotes: result.mode,
      model: result.model,
      policy: result.policy,
      reason: result.reason,
      attempts: result.attempts,
    }),
  )
  return notesFile
}

/** Bind the comparison to the public Latest asset bytes, never Release-note prose. */
export function readPublishedOfficialVersion(latest, command = execFileSync) {
  const asset = latest.assets?.find((asset) => asset.name === 'release-manifest.json')
  if (!asset || !Number.isSafeInteger(asset.id) || !/^sha256:[a-f0-9]{64}$/.test(asset.digest))
    throw Error('Public Latest has no digest-bound release manifest')
  const bytes = command(
    'gh',
    [
      'api',
      `repos/${repository}/releases/assets/${asset.id}`,
      '-H',
      'Accept: application/octet-stream',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  if (
    `sha256:${createHash('sha256').update(bytes).digest('hex')}` !== asset.digest ||
    bytes.length !== asset.size
  )
    throw Error('Public Latest release manifest checksum differs')
  return validateReleaseManifest(JSON.parse(bytes), { tagName: latest.tag_name }).official.version
}
const compare = (a, b) => {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i]
  return 0
}

/** Decide from public Latest and real product paths, excluding derived Cask and docs-only changes. */
export async function planDailyRelease(
  root,
  latest,
  { officialVersion, officialWindowsVersion, publishedOfficialVersion } = {},
) {
  const changedPaths =
    process.env.OPL_RELEASE_BOOTSTRAP_ONLY === 'true' ? bootstrapPaths : productPaths
  const project = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (!stable.test(project.version)) throw Error('OPL version is not stable SemVer')
  if (git(root, ['status', '--porcelain'])) throw Error('Release preparation requires clean source')
  const currentTag = `opl-dsh-v${project.version}`
  for (const version of [officialVersion, officialWindowsVersion, publishedOfficialVersion])
    if (version !== undefined && !officialVersionPattern.test(version))
      throw Error('Invalid official desktop version')
  if (
    officialVersion !== undefined &&
    officialWindowsVersion !== undefined &&
    officialVersion !== officialWindowsVersion
  )
    throw Error(
      `Official mac-arm64 and win-x64 versions differ: ${officialVersion} vs ${officialWindowsVersion}`,
    )
  const upstreamChanged =
    officialVersion && publishedOfficialVersion && officialVersion !== publishedOfficialVersion
  if (latest) {
    const publishedVersion = latest.tag_name?.replace(/^opl-dsh-v/, '')
    if (
      latest.draft ||
      latest.prerelease ||
      !stable.test(publishedVersion) ||
      latest.tag_name !== `opl-dsh-v${publishedVersion}`
    )
      throw Error('Public Latest is not a canonical stable OPL DSH release')
    // Refuse a rewritten/divergent main rather than inferring which bytes were delivered.
    git(root, ['merge-base', '--is-ancestor', latest.tag_name, 'HEAD'])
    const changes = git(root, [
      'diff',
      '--name-only',
      latest.tag_name,
      'HEAD',
      '--',
      ...changedPaths,
    ])
    if (!changes && !upstreamChanged)
      return { action: 'skip', reason: '没有未发布的增强层改动或官方 DSH 版本变化' }
    if (compare(project.version, publishedVersion) <= 0) {
      const parts = publishedVersion.split('.').map(Number)
      parts[2]++
      return { action: 'prepare', version: parts.join('.'), baseline: latest.tag_name }
    }
  }
  const tagged = spawnSync('git', ['rev-parse', '--verify', `refs/tags/${currentTag}^{commit}`], {
    cwd: root,
    encoding: 'utf8',
  })
  if (tagged.status === 0) {
    git(root, ['merge-base', '--is-ancestor', currentTag, 'HEAD'])
    const frozen = JSON.parse(git(root, ['show', `${currentTag}:package.json`]))
    if (frozen.version !== project.version)
      throw Error('Pending tag has a different package version')
    const productChanges = git(root, [
      'diff',
      '--name-only',
      currentTag,
      'HEAD',
      '--',
      ...changedPaths,
    ])
    const frozenOfficial = frozenOfficialVersion(root, currentTag)
    if (
      productChanges ||
      (frozenOfficial && officialVersion && frozenOfficial !== officialVersion)
    ) {
      // A frozen tag keeps its original product bytes. Later product fixes need
      // a new identity; runner/docs-only repairs can still resume the old tag.
      const parts = project.version.split('.').map(Number)
      do {
        parts[2]++
      } while (
        spawnSync(
          'git',
          ['show-ref', '--verify', '--quiet', `refs/tags/opl-dsh-v${parts.join('.')}`],
          {
            cwd: root,
          },
        ).status === 0
      )
      return { action: 'prepare', version: parts.join('.'), baseline: latest?.tag_name }
    }
    return { action: 'resume', tag: currentTag, sourceCommit: tagged.stdout.trim() }
  }
  return { action: 'prepare', version: project.version, baseline: latest?.tag_name }
}

export async function prepareDailyRelease(root, { request = fetch, checkpointApi } = {}) {
  if (process.env.GITHUB_REPOSITORY !== repository) throw Error('Unexpected release repository')
  const ref = process.env.GITHUB_REF
  const feeds = await readOfficialDesktopFeeds(request)
  const officialVersion = feeds['mac-arm64'].version
  const officialWindowsVersion = feeds['win-x64'].version
  let candidate
  let latest
  let publishedOfficialVersion
  if (/^refs\/tags\/opl-dsh-v\d+\.\d+\.\d+$/.test(ref ?? '')) {
    const tag = ref.slice('refs/tags/'.length)
    const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
    if (tag !== `opl-dsh-v${version}`) throw Error('Tag differs from the package version')
    const frozenOfficial = frozenOfficialVersion(root, tag)
    if (frozenOfficial && frozenOfficial !== officialVersion)
      throw Error('Official feeds changed after this tag was frozen; prepare from main')
    candidate = { action: 'resume', tag, sourceCommit: git(root, ['rev-parse', `${tag}^{commit}`]) }
  } else {
    if (ref !== 'refs/heads/main') throw Error('Daily preparation requires main')
    git(root, ['fetch', 'origin', 'main', '--tags'])
    if (git(root, ['rev-parse', 'HEAD']) !== git(root, ['rev-parse', 'origin/main']))
      throw Error('main moved; retry the next daily check from fresh main')
    latest = readLatestRelease()
    publishedOfficialVersion = latest && readPublishedOfficialVersion(latest)
    candidate = await planDailyRelease(root, latest, {
      officialVersion,
      officialWindowsVersion,
      publishedOfficialVersion,
    })
    if (candidate.action === 'prepare') {
      await ensureReleaseNotesDraft(root, {
        version: candidate.version,
        baseline: candidate.baseline,
        targetRef: 'HEAD',
        officialVersion,
        publishedOfficialVersion,
      })
      for (const path of ['package.json', 'package-lock.json']) {
        const file = join(root, path)
        const value = JSON.parse(await readFile(file, 'utf8'))
        value.version = candidate.version
        if (value.packages?.['']) value.packages[''].version = candidate.version
        await writeFile(file, JSON.stringify(value, null, 2) + '\n')
      }
      git(root, ['config', 'user.name', 'github-actions[bot]'])
      git(root, ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'])
      git(root, ['add', 'package.json', 'package-lock.json'])
      if (git(root, ['diff', '--cached', '--name-only']))
        git(root, ['commit', '-m', `release: prepare OPL DSH v${candidate.version}`])
      candidate.tag = `opl-dsh-v${candidate.version}`
      git(root, [
        'tag',
        '-a',
        candidate.tag,
        '-m',
        `OPL DSH v${candidate.version}\n\nOfficial DeepSeek Harness: ${officialVersion}`,
      ])
      // Never force main or reuse a tag. The same run continues with these exact bytes:
      // tag pushes made with GITHUB_TOKEN intentionally do not trigger another workflow.
      git(root, ['push', '--atomic', 'origin', 'HEAD:main', `refs/tags/${candidate.tag}`])
      candidate.sourceCommit = git(root, ['rev-parse', 'HEAD'])
      const remote = git(root, ['ls-remote', 'origin', `refs/tags/${candidate.tag}^{}`])
      if (remote.split(/\s/)[0] !== candidate.sourceCommit)
        throw Error('Remote tag readback differs')
    }
  }
  if (candidate.action === 'resume') {
    if (!latest) {
      latest = readLatestRelease()
      publishedOfficialVersion = latest && readPublishedOfficialVersion(latest)
    }
    const version = candidate.tag.replace(/^opl-dsh-v/, '')
    const baseline =
      latest?.tag_name && latest.tag_name !== candidate.tag
        ? latest.tag_name
        : previousReleaseTag(root, candidate.sourceCommit, candidate.tag)
    await ensureReleaseNotesDraft(root, {
      version,
      baseline,
      targetRef: candidate.sourceCommit,
      officialVersion,
      publishedOfficialVersion:
        baseline === latest?.tag_name ? publishedOfficialVersion : undefined,
    })
  }
  candidate.officialVersion = officialVersion
  candidate.officialWindowsVersion = officialWindowsVersion
  if (candidate.tag) {
    const recovery = await planReleaseRecovery(
      root,
      candidate.sourceCommit,
      feeds,
      process.env.GITHUB_SHA,
      {
        reuse: candidate.action === 'resume' && process.env.OPL_RELEASE_REBUILD !== 'true',
        api: checkpointApi,
      },
    )
    const { candidate: reused, evidence, pending, packageKey, qualificationKey } = recovery
    await appendFile(
      process.env.GITHUB_OUTPUT,
      Object.entries({
        tag: candidate.tag,
        source_commit: candidate.sourceCommit,
        official_version: officialVersion,
        official_windows_version: officialWindowsVersion,
        official_feeds_sha256: officialFeedFingerprint(feeds),
        package_key: packageKey,
        qualification_key: qualificationKey,
        package_artifact: reused?.id ?? '',
        package_run: reused?.run ?? '',
        mac_artifact: evidence['macos-15']?.id ?? '',
        mac_run: evidence['macos-15']?.run ?? '',
        windows_artifact: evidence['windows-latest']?.id ?? '',
        windows_run: evidence['windows-latest']?.run ?? '',
        pending_platforms: JSON.stringify(pending),
      })
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
    )
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `构建产物：${reused ? `复用 Actions run \`${reused.run}\` 的产物 \`${reused.id}\`` : '本轮构建'}。本轮验收：${pending.join('、') || '复用双端证据'}。\n`,
    )
  }
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    candidate.tag
      ? `本轮${candidate.action === 'prepare' ? '准备' : '续作'}：\`${candidate.tag}\`，源码 \`${candidate.sourceCommit}\`。后续沿现有双平台发布流程执行。\n`
      : `${candidate.reason}，本轮跳过发布。\n`,
  )
  console.log(JSON.stringify(candidate))
  return candidate
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await prepareDailyRelease(resolve(import.meta.dirname, '..'))
