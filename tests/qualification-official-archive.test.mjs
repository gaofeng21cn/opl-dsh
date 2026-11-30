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

test('only the exact verified upstream archive seeds the isolated installer cache', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'opl-dsh-cache-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const body = 'official desktop fixture'
  const version = '0.2.3-alpha.2'
  const feed = { version, sha512: createHash('sha512').update(body).digest('base64') }
  const cached = join(root, officialArchiveName(version))
  const destination = join(root, 'suite', 'cache', officialArchiveName(version))

  assert.equal(await restoreOfficialArchive(root, destination, feed), false)
  await writeFile(cached, 'corrupt')
  assert.equal(await restoreOfficialArchive(root, destination, feed), false)
  await assert.rejects(readFile(destination), { code: 'ENOENT' })
  await writeFile(cached, body)
  assert.equal(await restoreOfficialArchive(root, destination, feed), true)
  assert.equal(await readFile(destination, 'utf8'), body)

  assert.equal(officialArchiveName(version, 'darwin'), 'deepseek-harness-0.2.3-alpha.2.zip')
  assert.equal(officialArchiveName(version, 'win32'), 'deepseek-harness-0.2.3-alpha.2-win-x64.exe')
})
