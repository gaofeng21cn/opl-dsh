/** Models are read-only projections of DSH's model registry. */
export const ANTIGRAVITY_GOOGLE_PROVIDER = 'antigravity-google'
export interface ModelRef {
  provider: string
  model: string
}
export interface ModelDefinition {
  ref: ModelRef
  name: string
  source: string
  available: boolean
  reason?: string
  /** Current source state; omitted when only the execution route is unavailable. */
  unavailableKind?: 'catalog-missing' | 'disabled' | 'unconfirmed'
}
export const modelRefKey = (ref: ModelRef) => JSON.stringify([ref.provider, ref.model])

/**
 * Convert a native OPL Gateway provider reference to the execution catalog's
 * route reference. The official model selector exposes each credential group
 * as its own provider, while execution combinations use one provider with a
 * group-qualified model id.
 */
export function executionModelRef(ref: ModelRef): ModelRef {
  const groups: Record<string, string> = {
    'opl-gateway-openai': 'codex',
    'opl-gateway-gemini': 'gemini',
    'opl-gateway-grok': 'grok',
    'opl-gateway-kiro': 'kiro',
    'opl-gateway-aws': 'aws',
    'opl-gateway-claude': 'claude',
  }
  const group = groups[ref.provider]
  return group === undefined || ref.model.includes('::')
    ? ref
    : { provider: 'opl-gateway', model: `${group}::${ref.model}` }
}

/** Compare native model selections with execution-catalog model references. */
export const executionModelRefKey = (ref: ModelRef) => modelRefKey(executionModelRef(ref))

/**
 * Models advertised by an older provider catalog but no longer part of the
 * OPL product surface. Keep this decision shared by projection and persistence.
 */
export function isRetiredModel(ref: ModelRef): boolean {
  const id = ref.model.includes('::') ? ref.model.slice(ref.model.lastIndexOf('::') + 2) : ref.model
  const provider = ref.provider.toLowerCase()
  if (
    id === 'deepseek-v4-pro' &&
    (provider.includes('deepseek') || provider.includes('opl-gateway'))
  )
    return true
  if (
    (id === 'gpt-5' || id === 'gpt-5-mini') &&
    (provider.includes('opl-gateway') || provider.includes('codex'))
  )
    return true
  return false
}

/** Older routes remain resolvable for explicit selections and saved sessions. */
export function isSupersededModelDefault(group: string, id: string): boolean {
  return (
    (group === 'gemini' &&
      /^(gemini-4-argon|gemini-3\.8-flash)(?:-(low|medium|high|xhigh|max|minimal))?$/.test(id)) ||
    (group === 'codex' && ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol'].includes(id))
  )
}

/** Gateway Gemini models natively paired with the official Antigravity CLI (and OpenCode fallback). */
export const GATEWAY_ANTIGRAVITY_GEMINI_MODELS = [
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-hydrogen',
  'gemini-4-argon',
  'gemini-3.8-flash',
] as const

const gatewayGeminiNames = new Map([
  ['gemini-4-neon', 'Gemini 4 Neon'],
  ['gemini-4-carbon', 'Gemini 4 Carbon'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
  ['gemini-4-argon', 'Gemini 4 Argon'],
  ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
  ['gemini-3.1-pro', 'Gemini 3.1 Pro'],
])
const gatewayFamilyOrder = ['deepseek', 'gpt', 'claude', 'gemini', 'grok', 'minimax']
const gatewayDeepSeekOrder = ['deepseek', 'codex']
const gatewayClaudeChannels = ['claude', 'aws', 'kiro']
const gatewayClaudeSeries = ['opus', 'sonnet', 'fable', 'haiku']
const gatewayGeminiOrder = [...gatewayGeminiNames.keys()]
const gatewayGptOrder = ['sol', 'astra', 'terra', 'luna']
const gatewayGptId = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/i
const gatewayClaudeId = /^claude-([a-z]+)-(\d+(?:[.-]\d+)?)/i
const modelOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const rank = (order: readonly string[], value: string) => {
  const index = order.indexOf(value.toLowerCase())
  return index < 0 ? order.length : index
}
const gatewayModelParts = (raw: string) => {
  const separator = raw.indexOf('::')
  return separator < 0
    ? (['deepseek', raw] as const)
    : ([raw.slice(0, separator), raw.slice(separator + 2)] as const)
}

/** Presentation order only. Group-qualified IDs continue to select the original route. */
export function compareGatewayModels(left: string, right: string): number {
  const [leftGroup, leftId] = gatewayModelParts(left)
  const [rightGroup, rightId] = gatewayModelParts(right)
  const leftFamily = leftId.toLowerCase().split('-')[0]!
  const rightFamily = rightId.toLowerCase().split('-')[0]!
  const familyOrder = rank(gatewayFamilyOrder, leftFamily) - rank(gatewayFamilyOrder, rightFamily)
  if (familyOrder) return familyOrder

  if (leftFamily === 'gpt') {
    const a = gatewayGptId.exec(leftId)
    const b = gatewayGptId.exec(rightId)
    if (a && b) {
      const order =
        Number(b[1]) - Number(a[1]) ||
        rank(gatewayGptOrder, a[2] ?? '') - rank(gatewayGptOrder, b[2] ?? '')
      if (order) return order
    } else if (a || b) return a ? -1 : 1
  }
  if (leftFamily === 'claude') {
    const a = gatewayClaudeId.exec(leftId)
    const b = gatewayClaudeId.exec(rightId)
    if (a && b) {
      const order =
        rank(gatewayClaudeSeries, a[1]!) - rank(gatewayClaudeSeries, b[1]!) ||
        Number(b[2]!.replace('-', '.')) - Number(a[2]!.replace('-', '.'))
      if (order) return order
    } else if (a || b) return a ? -1 : 1
  }
  if (leftFamily === 'gemini') {
    const order = rank(gatewayGeminiOrder, leftId) - rank(gatewayGeminiOrder, rightId)
    if (order) return order
  }
  const model = modelOrder.compare(leftId, rightId)
  if (model) return model
  if (leftFamily === 'deepseek') {
    const order = rank(gatewayDeepSeekOrder, leftGroup) - rank(gatewayDeepSeekOrder, rightGroup)
    if (order) return order
  }
  if (leftFamily === 'claude') {
    const order = rank(gatewayClaudeChannels, leftGroup) - rank(gatewayClaudeChannels, rightGroup)
    if (order) return order
  }
  return modelOrder.compare(left, right)
}

/** EAC models served through the OFM OpenCode relay, keyed by their complete catalog IDs. */
export const EAC_OPENCODE_NAMES: ReadonlyMap<string, string> = new Map([
  ['opencode/nemotron-3.5-lightning-free', 'EAC Nemotron 3.5 Lightning Free'],
  ['opencode/nemotron-3.5-super-vl-free', 'EAC Nemotron 3.5 Super VL Free'],
  ['opencode/flint-40b-free', 'EAC Flint 40B Free'],
  ['opencode/longcat-2.5-free', 'EAC LongCat 2.5 Free'],
  ['opencode/mimo-v2.6-flash-free', 'EAC MiMo V2.6 Flash Free'],
  ['opencode/hy4-flash-free', 'EAC Hy4 Flash Free'],
  ['opencode/tidepool-alpha-free', 'EAC Tidepool Alpha Free'],
  ['opencode/beam-free', 'EAC Beam Free'],
  ['opencode/iceman-free', 'EAC Iceman Free'],
  ['opencode/big-pickle', 'EAC Big Pickle'],
])

/** EAC Chat lanes recommended for Pi, distinct from their Kilo and OpenCode counterparts. */
export const EAC_PI_NAMES: ReadonlyMap<string, string> = new Map([
  ['nvidia/nemotron-3.5-lightning-30b-a3b', 'EAC Nemotron 3.5 Lightning 30B-A3B'],
  ['nvidia/nemotron-3.5-bolt-e4b', 'EAC Nemotron 3.5 Bolt E4B'],
  ['nvidia/nemotron-3-ultra-550b-a55b', 'EAC Nemotron 3 Ultra 550B-A55B'],
  ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'EAC Nemotron 3.5 Super VL 120B-A12B'],
  ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'EAC Nemotron 3 Nano Omni 30B-A3B Reasoning'],
  ['meta/muse-glimmer-30b', 'EAC Muse Glimmer 30B'],
])

/** Domain-specific EAC models remain available for manual use. */
export const EAC_SPECIALIST_LABELS: ReadonlyMap<string, string> = new Map([
  ['nvidia/ising-calibration-1.5-31b', '量子校准 · 仅可手动尝试'],
  ['nvidia/riva-translate-4b-instruct-v2', '机器翻译 · 仅可手动尝试'],
])

/** Stable product names for IDs whose upstream display text changed. */
export function displayModelName(ref: ModelRef, name?: string): string {
  ref = executionModelRef(ref)
  const id = ref.model.includes('::') ? ref.model.slice(ref.model.lastIndexOf('::') + 2) : ref.model
  if (ref.provider === 'our-free-model') {
    if (id === 'moonshotai/kimi-k3.1-pro') return 'EAC Kimi K3.1 Pro'
    if (id === 'amd/Qwen3.8-27B') return 'EAC Qwen3.8 27B（AMD）'
    if (id === 'amd/DeepSeek-V4.1-Flash') return 'EAC DeepSeek V4.1 Flash（AMD）'
    if (id === 'amd/DeepSeek-V4-Flash') return 'EAC DeepSeek V4 Flash（AMD）'
    if (id === 'amd/MiMo-V2.6-Flash') return 'EAC MiMo V2.6 Flash（AMD）'
    if (id === 'amd/GLM-5.3-Flash') return 'EAC GLM 5.3 Flash（AMD）'
    if (id === 'amd/MiniCPM-V-4.7-35B-A3B') return 'EAC MiniCPM-V 4.7 35B-A3B（AMD）'
    if (id === 'amd/MiniCPM5-2B') return 'EAC MiniCPM5 2B（AMD）'
    if (id === 'amd/Gemma-4-31B-IT') return 'EAC Gemma 4 31B IT（AMD）'
    if (id === 'amd/MiniCPM-V-4.7-1B') return 'EAC MiniCPM-V 4.7 1B（AMD）'
    if (id === 'longcat-2.5-free') return 'LongCat 2.5 Free'
    if (id === 'iceman-free') return 'Iceman Free'
    if (id === 'inkling-2-small-free') return 'Inkling 2 Small Free'
    if (id === 'poolside/laguna-xs-2.1') return 'EAC Laguna XS 2.1'
    if (id === 'nvidia/ising-calibration-1.5-31b') return 'EAC Ising Calibration 1.5 31B'
    if (id === 'nvidia/riva-translate-4b-instruct-v2') return 'EAC Riva Translate 4B Instruct v2'
    const eacName = EAC_OPENCODE_NAMES.get(id) ?? EAC_PI_NAMES.get(id)
    if (eacName) return eacName
    if (id === 'thinkingmachines/inkling:free') return 'Kilo Inkling'
    if (id === 'google/gemma-4-31b-it:free') return 'Kilo Gemma 4 31B'
    if (id === 'minimaxai/minimax-m3.1-flash') return 'EAC MiniMax M3.1 Flash'
    if (id === 'stepfun-ai/step-5-preview') return 'EAC Step 5 Preview'
    if (id === 'mistralai/mistral-large-4-1t-a52b') return 'EAC Mistral Large 4'
    if (id === 'inclusionai/ling-3.1-flash-1019-free') return 'Kilo Ling 3.1 Flash 1019'
    if (id === 'inclusionai/ling-3.2-flash:free') return 'Kilo Ling 3.2 Flash'
    if (id === 'stealth/crouton-alpha') return 'Kilo Crouton Alpha'
    if (id === 'liquid/lfm-3-1.7b:free') return 'Kilo LFM3-1.7B'
    if (id === 'thinkingmachines/inkling-2-small:free') return 'Kilo Inkling 2 Small'
    if (id === 'baidu/ernie-5.5-flash-preview:free') return 'Kilo ERNIE-5.5-Flash-Preview'
    if (id === 'particle-ai/particle-1:free') return 'Kilo Particle-1'
    if (id === 'apodex/apodex-1.1-mini:free') return 'Kilo Apodex 1.1 Mini'
    if (id === 'minimax-m3.1-flash-free') return 'MiniMax M3.1 Flash Free'
    if (id === 'minimax/minimax-m3.1-flash:free') return 'Kilo MiniMax M3.1 Flash'
    if (id === 'nvidia/nemotron-3-super-120b-a12b:free') return 'Kilo Nemotron 3 Super'
    if (id === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free')
      return 'Kilo Nemotron 3 Nano Omni'
    if (id === 'nvidia/nemotron-3.5-lightning:free') return 'Kilo Nemotron 3.5 Lightning'
    if (id === 'cohere/north-mini-code:free') return 'Kilo North Mini Code'
    if (id === 'nvidia/nemotron-3-ultra-550b-a55b:free') return 'Kilo Nemotron 3 Ultra'
    if (id === 'openrouter/free') return 'Kilo OpenRouter Free'
    if (id === 'hy4-flash-free') return 'Hy4 Flash Free'
    if (id === 'tidepool-alpha-free') return 'Tidepool Alpha Free'
    if (id === 'flint-40b-free') return 'Flint 40B Free'
    if (id === 'recursive/flint-v1.0:free') return 'Flint v1.0 Free'
  }
  if (['opl-gateway', 'catalog'].includes(ref.provider) && id === 'deepseek-v4.1-flash')
    return 'DeepSeek V4.1 Flash（固定版本）'
  if (['opl-gateway', 'catalog'].includes(ref.provider) && id === 'deepseek-flash') {
    const label = name?.trim()
    if (
      label &&
      ![id, ref.model, 'DeepSeek', 'DeepSeek-V4.1-Flash', 'DeepSeek V4.1 Flash'].includes(label)
    )
      return name!
    return ref.model.startsWith('codex::')
      ? 'DeepSeek V4.1 Flash · OpenAI 协议'
      : 'DeepSeek V4.1 Flash'
  }
  if (
    ref.provider === ANTIGRAVITY_GOOGLE_PROVIDER ||
    ref.provider === 'catalog' ||
    (ref.provider === 'opl-gateway' && ref.model.startsWith('gemini::'))
  ) {
    const canonical = gatewayGeminiNames.get(id)
    if (canonical) return canonical
  }
  if (ref.provider === 'opl-gateway' && (id === 'MiniMax-M3.1-Flash' || id === 'MiniMax-M3')) {
    const label = name?.trim()
    if (label && label !== id && label !== ref.model) return name!
    return id === 'MiniMax-M3.1-Flash' ? 'MiniMax M3.1 Flash' : 'MiniMax M3'
  }
  // MiniMax models belong to the official CLI account, not to a Gateway channel.
  // The name stays a bare model name: the Harness is appended once by the model
  // menu, and the thinking setting lives in the reasoning menu, so neither may be
  // baked into this label.
  if (ref.provider === 'minimax-official') {
    if (id === 'MiniMax-M3.1-Flash') return 'MiniMax M3.1 Flash'
    if (id === 'MiniMax-M3') return 'MiniMax-M3'
  }
  const route = ref.provider === 'opl-gateway' ? ref.model.split('::')[0] : ''
  const suffix =
    route === 'aws' ? 'AWS' : route === 'kiro' ? 'Kiro' : route === 'claude' ? 'Claude' : ''
  const gatewayGpt = route === 'codex' || ref.provider === 'catalog' ? gatewayGptId.exec(id) : null
  const label =
    id === 'claude-opus-5-5'
      ? 'Claude Opus 5.5'
      : id === 'claude-fable-5-2'
        ? 'Claude Fable 5.2'
        : gatewayGpt && gatewayGpt[2] && gatewayGptOrder.includes(gatewayGpt[2].toLowerCase())
          ? `GPT-${gatewayGpt[1]} ${gatewayGpt[2][0]!.toUpperCase()}${gatewayGpt[2].slice(1).toLowerCase()}`
          : (route === 'grok' || ref.provider === 'catalog') && id === 'grok-4.7'
            ? 'Grok 4.7'
            : name?.trim() || id
  return suffix && !label.endsWith(' · ' + suffix) ? label + ' · ' + suffix : label
}

export function displayModelSource(ref: ModelRef, source?: string): string {
  if (ref.provider === ANTIGRAVITY_GOOGLE_PROVIDER) return 'Antigravity（Google 账号）'
  if (ref.provider === 'opl-gateway') return 'OPL Gateway'
  if (ref.provider === 'minimax-official') return 'MiniMax'
  if (ref.provider === 'our-free-model')
    return source === 'OpenCode 官方免费通道' ? source : 'Our Free Model'
  if (ref.provider === 'our-free-model-region') return 'Our Free Model · region-limited'
  if (ref.provider === 'deepseek-account' || ref.provider === 'deepseek-official')
    return 'DeepSeek 官方'
  return source?.trim() || ref.provider
}

/** Compact source status; the full reason remains available on hover. */
export function unavailableModelLabel(kind: ModelDefinition['unavailableKind']): string {
  if (kind === 'catalog-missing') return '目录已移除'
  if (kind === 'disabled') return '未启用'
  if (kind === 'unconfirmed') return '状态未确认'
  return '不可用'
}

/** User-facing choices: credential-ready models, with one preferred route per Gateway model.
 * Preserve the full catalog and saved refs for diagnostics and existing combinations.
 */
export function selectableModels(models: readonly ModelDefinition[]): ModelDefinition[] {
  const choices = new Map<string, ModelDefinition>()
  for (const model of models) {
    if (!model.available || isRetiredModel(model.ref)) continue
    const key =
      model.ref.provider === 'opl-gateway'
        ? gatewayChoiceKey(model.ref.model)
        : modelRefKey(model.ref)
    const previous = choices.get(key)
    if (!previous) choices.set(key, model)
  }
  return [...choices.values()]
}

/** Paid channels remain distinct even when they serve the same model. */
export function gatewayChoiceKey(model: string): string {
  return model
}
