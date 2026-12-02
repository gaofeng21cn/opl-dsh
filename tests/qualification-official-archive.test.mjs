import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  officialArchiveName,
  restoreOfficialArchive,
} from '../scripts/qualification-official-archive.mjs'
import { formatOfficialFeedOutput } from '../scripts/resolve-official-desktop-feed.mjs'

const version = '0.2.3-alpha.3'
const dmg = `https://download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-${version}-mac-arm64.dmg`

test('official archive names preserve ZIP and EXE defaults and recognize DMG path suffixes', () => {
  assert.equal(officialArchiveName(version, 'darwin'), `deepseek-harness-${version}.zip`)
  assert.equal(officialArchiveName(version, 'win32'), `deepseek-harness-${version}-win-x64.exe`)
  assert.equal(officialArchiveName(version, 'darwin', dmg), `deepseek-harness-${version}.dmg`)
  assert.equal(
    officialArchiveName(version, 'darwin', dmg + '?token=fixture#download'),
    `deepseek-harness-${version}.dmg`,
  )
  assert.equal(
    officialArchiveName(version, 'darwin', 'archive.zip#name.dmg'),
    `deepseek-harness-${version}.zip`,
  )
  assert.throws(() => officialArchiveName('../0.2.3', 'darwin', dmg), /Invalid.*version/)
})

test('only the exact verified upstream archive seeds the isolated installer cache', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'opl-dsh-cache-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const body = 'official desktop fixture'
  const feed = {
    version,
    path: process.platform === 'darwin' ? dmg : 'archive.exe',
    sha512: createHash('sha512').update(body).digest('base64'),
  }
  const archiveName = officialArchiveName(version, process.platform, feed.path)
  const cached = join(root, archiveName)
  const destination = join(root, 'suite', 'cache', archiveName)

  if (process.platform === 'darwin') await writeFile(join(root, officialArchiveName(version)), body)
  assert.equal(await restoreOfficialArchive(root, destination, feed), false)
  await writeFile(cached, 'corrupt')
  assert.equal(await restoreOfficialArchive(root, destination, feed), false)
  await assert.rejects(readFile(destination), { code: 'ENOENT' })
  await writeFile(cached, body)
  assert.equal(await restoreOfficialArchive(root, destination, feed), true)
  assert.equal(await readFile(destination, 'utf8'), body)
})

test('resolve-official-desktop-feed forwards feed.path so macOS DMG qualification keeps its .dmg filename', () => {
  const feeds = {
    'mac-arm64': {
      url: 'https://download.deepseek.com/dsh-desk/feeds/mac-arm64/nightly-mac.yml',
      version,
      path: dmg,
      sha512: createHash('sha512').update('dmg').digest('base64'),
    },
    'win-x64': {
      url: 'https://download.deepseek.com/dsh-desk/feeds/win-x64/nightly.yml',
      version,
      path: `https://download.deepseek.com/dsh-desk/bin/win-x64/deepseek-harness-${version}-win-x64.exe`,
      sha512: createHash('sha512').update('exe').digest('base64'),
    },
  }
  const output = formatOfficialFeedOutput(feeds, 'mac-arm64')
  const feedLine = output.split('\n').find((line) => line.startsWith('feed='))
  assert.ok(feedLine)
  const parsed = JSON.parse(feedLine.slice('feed='.length))
  assert.equal(parsed.path, dmg)
  assert.equal(
    officialArchiveName(parsed.version, 'darwin', parsed.path),
    `deepseek-harness-${version}.dmg`,
  )
})
