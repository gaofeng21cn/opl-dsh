import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, mkdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export function officialArchiveName(version, platform = process.platform, archivePath = '') {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version))
    throw Error('Invalid official desktop archive version')
  if (platform !== 'darwin') return `deepseek-harness-${version}-win-x64.exe`
  const suffix = archivePath.split(/[?#]/u, 1)[0].endsWith('.dmg') ? '.dmg' : '.zip'
  return `deepseek-harness-${version}${suffix}`
}

export async function officialArchiveSha512(path) {
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('base64')
}

export async function restoreOfficialArchive(cacheDir, destination, feed) {
  const cached = join(cacheDir, officialArchiveName(feed.version, process.platform, feed.path))
  const info = await stat(cached).catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!info?.isFile() || (await officialArchiveSha512(cached)) !== feed.sha512) return false
  await mkdir(dirname(destination), { recursive: true })
  await copyFile(cached, destination, constants.COPYFILE_FICLONE)
  return true
}
