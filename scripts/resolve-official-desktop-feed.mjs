/** Expose the live official archive identity to the compatibility matrix. */
import { appendFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { officialPlatformKey } from '../installer/release-manifest.mjs'
import { readOfficialDesktopFeeds } from './official-desktop-feeds.mjs'
import { officialFeedFingerprint } from './release-recovery.mjs'

export function formatOfficialFeedOutput(feeds, platformKey = officialPlatformKey()) {
  const feed = feeds[platformKey]
  if (!feed) throw Error('Expected macOS arm64 or Windows x64')
  return `version=${feed.version}\nfingerprint=${officialFeedFingerprint(feeds)}\nfeed=${JSON.stringify({ version: feed.version, path: feed.path, sha512: feed.sha512 })}\n`
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const feeds = await readOfficialDesktopFeeds()
  await appendFile(process.env.GITHUB_OUTPUT, formatOfficialFeedOutput(feeds))
}
