import { ANTIGRAVITY_GOOGLE_PROVIDER } from '../../../shared/models.ts'
import { builtinHarnessPlugins } from '../builtin-harness-specs.ts'
import { dshAdapter } from './dsh.ts'
import { codexAdapter } from './codex.ts'
import { claudeAdapter } from './claude.ts'
import { grokAdapter } from './grok.ts'
import { antigravityAdapter, antigravityGoogleAdapter } from './antigravity/index.ts'
import { openCodeAdapter } from './opencode/index.ts'
import { minimaxCodeAdapter } from './minimax.ts'
import { withMinimaxPermissions } from './minimax-permissions.ts'
import { kimiCodeAdapter } from './kimi/index.ts'
import { qwenCodeAdapter } from './qwen/index.ts'
import { piAdapter } from './pi/index.ts'
import { kiloAdapter } from './kilo/index.ts'
import { vibeAdapter } from './vibe.ts'

builtinHarnessPlugins.attachAdapters([
  { id: 'dsh', adapter: dshAdapter },
  { id: 'codex', adapter: codexAdapter },
  { id: 'claude', adapter: claudeAdapter },
  { id: 'grok-build', adapter: grokAdapter },
  {
    id: 'antigravity',
    adapter: antigravityAdapter,
    exclusiveProviders: [
      { provider: ANTIGRAVITY_GOOGLE_PROVIDER, adapter: antigravityGoogleAdapter },
    ],
  },
  { id: 'opencode', adapter: openCodeAdapter },
  { id: 'minimax-code', adapter: withMinimaxPermissions(minimaxCodeAdapter) },
  { id: 'kimi-code', adapter: kimiCodeAdapter },
  { id: 'qwen-code', adapter: qwenCodeAdapter },
  { id: 'pi', adapter: piAdapter },
  { id: 'kilo', adapter: kiloAdapter },
  { id: 'vibe', adapter: vibeAdapter },
])

export { builtinHarnessPlugins }
export { PINNED_COMPATIBLE_RELEASES } from '../builtin-harness-specs.ts'
