import { ANTIGRAVITY_GOOGLE_PROVIDER, displayModelName } from './models.ts'

export const GOOGLE_ACCOUNT_TIER_ORDER = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export const GOOGLE_ACCOUNT_TIER_SUFFIX = /^(.+)-(low|medium|high|xhigh|max|minimal)$/
type GoogleAccountTier = (typeof GOOGLE_ACCOUNT_TIER_ORDER)[number]

export function parseGoogleAccountTier(id: string, label?: string) {
  const match = label?.match(/^(.*) \((Low|Medium|High|XHigh|Max|Minimal)\)$/i)
  if (!match) return
  const [, name, labelLevel] = match as [string, string, string]
  const level = labelLevel.toLowerCase() as GoogleAccountTier
  const suffix = '-' + level
  if (!id.endsWith(suffix)) return
  const baseId = id.slice(0, -suffix.length)
  return { baseId, name, level, labelLevel, key: JSON.stringify([baseId, name]) }
}

type Family = {
  id: string
  name: string
  isFamily: true
  efforts: { id: GoogleAccountTier; label: string }[]
  defaultEffort: GoogleAccountTier
  variantIds: Map<GoogleAccountTier, string>
  rawIds: string[]
}

type CatalogEntry = Family | { id: string; name: string; isFamily: false; rawIds: string[] }

export function groupGoogleAccountCatalog(
  models: readonly string[],
  labels?: Readonly<Record<string, string>>,
): CatalogEntry[] {
  const tiersByKey = new Map<
    string,
    {
      id: string
      name: string
      variants: Map<GoogleAccountTier, { id: string; label: string }>
    }
  >()
  for (const id of models) {
    const tier = parseGoogleAccountTier(id, labels?.[id])
    if (!tier) continue
    const family = tiersByKey.get(tier.key) ?? {
      id: tier.baseId,
      name: tier.name,
      variants: new Map(),
    }
    family.variants.set(tier.level, { id, label: tier.labelLevel })
    tiersByKey.set(tier.key, family)
  }

  const families = new Map<string, Family>()
  for (const { id, name, variants } of tiersByKey.values()) {
    if (variants.size < 2) continue
    const levels = GOOGLE_ACCOUNT_TIER_ORDER.filter((level) => variants.has(level))
    const family: Family = {
      id,
      name,
      isFamily: true,
      efforts: levels.map((level) => ({ id: level, label: variants.get(level)!.label })),
      defaultEffort: variants.has('high') ? 'high' : variants.has('medium') ? 'medium' : levels[0]!,
      variantIds: new Map(levels.map((level) => [level, variants.get(level)!.id])),
      rawIds: [...variants.values()].map((variant) => variant.id),
    }
    families.set(id, family)
    for (const rawId of family.rawIds) families.set(rawId, family)
  }

  const seen = new Set<Family>()
  return models.flatMap<CatalogEntry>((id) => {
    const family = families.get(id)
    if (family) {
      if (seen.has(family)) return []
      seen.add(family)
      return [family]
    }
    return [
      {
        id,
        name:
          labels?.[id] || displayModelName({ provider: ANTIGRAVITY_GOOGLE_PROVIDER, model: id }),
        isFamily: false,
        rawIds: [id],
      },
    ]
  })
}
