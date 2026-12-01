import { nativeAvailable, prepareNative } from './native.ts'
import type { HarnessAdapter } from './types.ts'
export const claudeAdapter: HarnessAdapter = {
  id: 'claude',
  transport: 'acp',
  capabilities: {
    transport: 'official-sdk',
    authentication: 'api-source',
    protocols: ['messages'],
    customEndpoint: true,
    permissions: ['read-only', 'workspace', 'full-access'],
    sessionLoad: true,
    cancel: true,
    reasoning: 'model-declared',
    autoReview: 'official',
  },
  matches: (ref) => ref.provider === 'opl-gateway' && /^(aws|kiro|claude)::claude-/.test(ref.model),
  available: (_ctx, options) => nativeAvailable('Claude Code', 'claude', options),
  prepare: (ctx, record, options) =>
    prepareNative(ctx, record, options, (_home, base, key) => ({
      ...(process.env.CLAUDE_CONFIG_DIR
        ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
        : {}),
      // Gateway credentials and endpoint are locked at both process env and SDK flag-settings level in the bridge.
      ANTHROPIC_API_KEY: key,
      ANTHROPIC_BASE_URL: base.replace(/\/v1\/?$/, ''),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    })),
}
