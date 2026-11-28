import type { HarnessDefinition, ModelRef } from '../../contracts/catalog.ts'
import { BUILTIN_HARNESS_IDS, isCustomAcpHarness } from '../../contracts/harness-groups.ts'
import { createCustomAcpAdapter } from './custom-acp.ts'
import { antigravityAdapter, antigravityGoogleAdapter } from './antigravity/index.ts'
import { openCodeAdapter } from './opencode/index.ts'
import { isOpenCodeGatewayGeminiModel } from './opencode/opencode-models.ts'
import { piAdapter } from './pi/index.ts'
import { kiloAdapter } from './kilo/index.ts'
import type { HarnessAdapter } from './types.ts'
import type { ExternalModelSources } from '../model-sources.ts'
import { officialHarnessFor } from '../../contracts/official-harnesses.ts'
import { officialOpenCodeModel, isHiddenOfmSelection } from '../ofm-source/selection-policy.ts'
import { OFM_PROVIDER, OFM_PROVIDERS } from '../ofm-source/provider.ts'
import { builtinHarnessPlugins } from './builtin-plugins.ts'

export { BUILTIN_HARNESS_IDS, isCustomAcpHarness, builtinHarnessPlugins }
export const harnessAdapters: readonly HarnessAdapter[] = builtinHarnessPlugins.adapters()

const OFM_DSH_FLASH_MODELS = [
  'deepseek-ai/deepseek-v4.1-flash',
  'amd/DeepSeek-V4.1-Flash',
  'amd/DeepSeek-V4-Flash',
] as const

export function adapterFor(
  id: string,
  ref: ModelRef,
  sources?: ExternalModelSources,
  harnesses?: readonly HarnessDefinition[],
): HarnessAdapter | undefined {
  return builtinHarnessPlugins.adapterFor(id, ref, sources, harnesses, createCustomAcpAdapter)
}
export function nativeHarnessMatches(id: string, ref: ModelRef): boolean {
  return (id === 'codex' || id === 'claude') && adapterFor(id, ref) !== undefined
}
/** Known channel-specific adapters override vendor pairing; arbitrary models stay manual. */
export function automaticHarness(ref: ModelRef): string | undefined {
  if (isHiddenOfmSelection(ref)) return undefined
  if (antigravityGoogleAdapter.matches(ref)) return antigravityAdapter.id
  if (antigravityAdapter.matches(ref)) return antigravityAdapter.id
  if (officialOpenCodeModel(ref) !== undefined) return 'opencode'
  if (
    ref.provider === OFM_PROVIDER &&
    OFM_DSH_FLASH_MODELS.includes(ref.model as (typeof OFM_DSH_FLASH_MODELS)[number])
  )
    return 'dsh'
  if (OFM_PROVIDERS.includes(ref.provider)) {
    const recommended = [openCodeAdapter, piAdapter, kiloAdapter].find((adapter) =>
      adapter.matches(ref),
    )
    if (recommended) return recommended.id
  }
  if (ref.provider === 'opl-gateway') {
    const recommended = [piAdapter, kiloAdapter].find((adapter) => adapter.matches(ref))
    if (recommended) return recommended.id
    const official = officialHarnessFor(ref)
    if (official) return official
    if (isOpenCodeGatewayGeminiModel(ref)) return openCodeAdapter.id
    return undefined
  }
  const routeCtx = {
    ofmProviders: OFM_PROVIDERS,
    ofmDshFlashModels: OFM_DSH_FLASH_MODELS,
    isHiddenOfmSelection,
    officialOpenCodeModel,
    isOpenCodeGatewayGeminiModel,
    officialHarnessFor,
  }
  for (const plugin of builtinHarnessPlugins.dynamicAutomaticRoutes()) {
    if (plugin.automaticRoute!.matches(ref, routeCtx)) return plugin.id
  }
  return officialHarnessFor(ref)
}
export function defaultHarness(ref: ModelRef): string {
  return automaticHarness(ref) ?? 'dsh'
}
