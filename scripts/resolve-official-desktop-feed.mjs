/** Expose the live official archive identity to the compatibility matrix. */
import { appendFile } from 'node:fs/promises'
import { officialPlatformKey } from '../installer/release-manifest.mjs'
import { readOfficialDesktopFeeds } from './official-desktop-feeds.mjs'
import { officialFeedFingerprint } from './release-recovery.mjs'

const feeds = await readOfficialDesktopFeeds()
const feed = feeds[officialPlatformKey()]
if (!feed) throw Error('Expected macOS arm64 or Windows x64')
await appendFile(
  process.env.GITHUB_OUTPUT,
  `version=${feed.version}\nfingerprint=${officialFeedFingerprint(feeds)}\nfeed=${JSON.stringify({ version: feed.version, sha512: feed.sha512 })}\n`,
)
