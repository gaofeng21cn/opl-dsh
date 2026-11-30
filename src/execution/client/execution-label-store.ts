import type { ExecutionCatalog, CombinationDefinition } from '../contracts/catalog.ts'
import { officialHarnessFor } from '../contracts/official-harnesses.ts'
import type { HarnessCatalog } from '../contracts/sessions.ts'
import type { ExecutionCall } from '../../shared/client/remote-call.ts'
import {
  ANTIGRAVITY_GOOGLE_PROVIDER,
  executionModelRef,
  executionModelRefKey,
} from '../../shared/models.ts'
import type { SelectionSource } from './use-model-selection.ts'

export const HARNESS_SHORT_NAMES: Readonly<Record<string, string>> = {
  dsh: 'DSH',
  codex: 'Codex',
  claude: 'Claude Code',
  'grok-build': 'Grok Build',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  'minimax-code': 'MiniMax Code',
  'kimi-code': 'Kimi Code',
  'qwen-code': 'Qwen Code',
  pi: 'Pi',
  kilo: 'Kilo Code',
  vibe: 'Vibe',
}

/** Resolve concise Harness label shown next to model names in the composer selector. */
export function shortHarnessName(harnessRef: string, fullName?: string): string {
  return HARNESS_SHORT_NAMES[harnessRef] ?? fullName ?? harnessRef
}

export interface ModelHarnessBadge {
  harnessRef: string
  shortName: string
  fullName: string
  available: boolean
  isCustom: boolean
}

export interface ResolveModelHarnessBadgeInput {
  providerId: string
  modelId: string
  selected: boolean
  sessionCombinationId?: string | undefined
  catalog?: ExecutionCatalog | undefined
  availability?: HarnessCatalog['combinations'] | undefined
  availabilityLoaded?: boolean | undefined
}

const DEFAULT_FALLBACK_EXCLUDED_PROVIDERS = new Set([
  ANTIGRAVITY_GOOGLE_PROVIDER,
  'minimax-official',
])

/**
 * Resolve which Harness badge should be shown beside a model in the official composer
 * trigger, root menu cell, or model option list.
 */
export function resolveModelHarnessBadge(
  input: ResolveModelHarnessBadgeInput,
): ModelHarnessBadge | undefined {
  const ref = executionModelRef({ provider: input.providerId, model: input.modelId })
  const targetKey = executionModelRefKey(ref)
  const enabledCombinations =
    input.catalog?.combinations.filter(
      (item) => item.enabled && executionModelRefKey(item.modelRef) === targetKey,
    ) ?? []

  let matched: CombinationDefinition | undefined
  if (input.selected && input.sessionCombinationId) {
    matched = enabledCombinations.find((item) => item.id === input.sessionCombinationId)
  }
  if (!matched && enabledCombinations.length > 0) {
    matched =
      enabledCombinations.find((item) => item.isDefault) ??
      (enabledCombinations.length === 1 ? enabledCombinations[0] : undefined)
  }

  const official = officialHarnessFor(ref)
  let harnessRef = matched?.harnessRef
  if (!harnessRef) {
    const recommended = input.catalog?.recommendations?.find(
      (item) => executionModelRefKey(item.modelRef) === targetKey,
    )?.harnessRef
    if (official) harnessRef = official
    else if (recommended) harnessRef = recommended
    else if (input.catalog?.supportedPairings) {
      const pairing = input.catalog.supportedPairings.find(
        (item) => executionModelRefKey(item.modelRef) === targetKey,
      )
      if (pairing) {
        if (pairing.harnessRefs.includes('dsh')) harnessRef = 'dsh'
        else if (pairing.harnessRefs.length === 1) harnessRef = pairing.harnessRefs[0]
      } else if (!DEFAULT_FALLBACK_EXCLUDED_PROVIDERS.has(ref.provider)) {
        harnessRef = 'dsh'
      }
    } else if (!DEFAULT_FALLBACK_EXCLUDED_PROVIDERS.has(ref.provider)) {
      harnessRef = 'dsh'
    }
  }
  if (!harnessRef) return undefined

  const fullName =
    input.catalog?.harnesses.find((item) => item.id === harnessRef)?.name ??
    HARNESS_SHORT_NAMES[harnessRef] ??
    harnessRef
  const shortName = shortHarnessName(harnessRef, fullName)

  let available = true
  if (matched) {
    const status = input.availability?.find((item) => item.id === matched.id)
    if (status !== undefined) available = status.available === true
  } else if (harnessRef !== 'dsh' && input.catalog && input.availabilityLoaded) {
    // No enabled combination exists for a non-DSH model once live availability has settled.
    const modelCombinations = input.catalog.combinations.filter(
      (item) => executionModelRefKey(item.modelRef) === targetKey && item.harnessRef === harnessRef,
    )
    if (modelCombinations.length > 0) {
      const anyAvailable = modelCombinations.some(
        (item) => input.availability?.find((entry) => entry.id === item.id)?.available === true,
      )
      available = anyAvailable
    } else if (enabledCombinations.length === 0) {
      available = false
    }
  }

  const isCustom =
    official !== undefined
      ? official !== harnessRef
      : harnessRef !== 'dsh' && matched?.generated === false

  return {
    harnessRef,
    shortName,
    fullName,
    available,
    isCustom,
  }
}

export interface ExecutionLabelSnapshot {
  catalog: ExecutionCatalog | undefined
  availability: HarnessCatalog['combinations']
  availabilityLoaded: boolean
  sessions: Readonly<
    Record<string, { combination?: string | undefined; modelKey?: string | undefined }>
  >
}

export interface ExecutionLabelStore {
  getSnapshot: () => ExecutionLabelSnapshot
  subscribe: (listener: () => void) => () => void
  ensureCatalog: () => Promise<void>
  ensureSession: (sessionId: string) => Promise<void>
  invalidate: (sessionId?: string, opts?: { catalogChanged?: boolean }) => void
  dispose: () => void
}

const CATALOG_CACHE_TTL_MS = 5_000

/**
 * Shared client cache for model-menu Harness badges. Deduplicates concurrent reads across
 * the trigger, root cell, and model rows while refreshing immediately after writes or
 * pushed official selection changes.
 */
export function createExecutionLabelStore({
  call,
  selectionSource,
  changes,
}: {
  call: ExecutionCall
  selectionSource?: SelectionSource | undefined
  changes?: EventTarget | undefined
}): ExecutionLabelStore {
  let disposed = false
  let catalog: ExecutionCatalog | undefined
  let availability: HarnessCatalog['combinations'] = []
  let availabilityLoaded = false
  let catalogLoadedAt = 0
  let catalogEpoch = 0
  let inflightCatalog: Promise<void> | undefined

  const sessions = new Map<
    string,
    { combination?: string | undefined; modelKey?: string | undefined }
  >()
  const sessionEpochs = new Map<string, number>()
  const inflightSessions = new Map<string, Promise<void>>()
  const sessionCleanups = new Map<string, () => void>()
  const listeners = new Set<() => void>()

  let snapshot: ExecutionLabelSnapshot = {
    catalog,
    availability,
    availabilityLoaded,
    sessions: {},
  }

  const publish = () => {
    if (disposed) return
    const nextSessions: Record<
      string,
      { combination?: string | undefined; modelKey?: string | undefined }
    > = {}
    for (const [id, value] of sessions) nextSessions[id] = value
    snapshot = {
      catalog,
      availability,
      availabilityLoaded,
      sessions: nextSessions,
    }
    for (const listener of [...listeners]) listener()
  }

  const attachSessionWatchers = (sessionId: string) => {
    if (disposed || sessionCleanups.has(sessionId)) return
    const face = selectionSource?.(sessionId)
    const readFaceKey = () => {
      const state = face?.getSnapshot()
      const current = state?.next ?? state?.lastUsed
      return current ? executionModelRefKey(current) : undefined
    }
    let lastFaceKey = readFaceKey()
    const offFace = face?.subscribe(() => {
      const nextFaceKey = readFaceKey()
      if (nextFaceKey === lastFaceKey) return
      lastFaceKey = nextFaceKey
      invalidate(sessionId)
    })
    const onChange = () => invalidate(sessionId)
    changes?.addEventListener(sessionId, onChange)
    sessionCleanups.set(sessionId, () => {
      offFace?.()
      changes?.removeEventListener(sessionId, onChange)
    })
  }

  const ensureCatalog = (force = false): Promise<void> => {
    if (disposed) return Promise.resolve()
    if (!force && inflightCatalog) return inflightCatalog
    if (!force && catalog && Date.now() - catalogLoadedAt < CATALOG_CACHE_TTL_MS) {
      return Promise.resolve()
    }
    const epoch = ++catalogEpoch
    const run = Promise.all([
      call('catalog').catch(() => undefined),
      call('combinations', {}).catch(() => undefined),
    ])
      .then(([nextCatalog, nextAvailability]) => {
        if (disposed || epoch !== catalogEpoch) return
        let changed = false
        if (nextCatalog) {
          catalog = nextCatalog
          catalogLoadedAt = Date.now()
          changed = true
        }
        if (nextAvailability) {
          availability = nextAvailability
          availabilityLoaded = true
          changed = true
        }
        if (changed) publish()
      })
      .finally(() => {
        if (inflightCatalog === run) inflightCatalog = undefined
      })
    inflightCatalog = run
    return run
  }

  const ensureSession = (sessionId: string, force = false): Promise<void> => {
    if (disposed || !sessionId) return Promise.resolve()
    attachSessionWatchers(sessionId)
    if (!force && inflightSessions.has(sessionId)) return inflightSessions.get(sessionId)!
    if (!force && sessions.has(sessionId)) return Promise.resolve()
    const epoch = (sessionEpochs.get(sessionId) ?? 0) + 1
    sessionEpochs.set(sessionId, epoch)
    const run = call('model-selection', { sessionId })
      .then((result) => {
        if (disposed || sessionEpochs.get(sessionId) !== epoch) return
        const nextEntry = {
          ...(result.combination ? { combination: result.combination } : {}),
          ...(result.current ? { modelKey: executionModelRefKey(result.current) } : {}),
        }
        const prev = sessions.get(sessionId)
        if (
          prev &&
          prev.combination === nextEntry.combination &&
          prev.modelKey === nextEntry.modelKey
        ) {
          return
        }
        sessions.set(sessionId, nextEntry)
        publish()
      })
      .catch(() => {})
      .finally(() => {
        if (inflightSessions.get(sessionId) === run) inflightSessions.delete(sessionId)
      })
    inflightSessions.set(sessionId, run)
    return run
  }

  const invalidate = (sessionId?: string, opts?: { catalogChanged?: boolean }) => {
    if (disposed) return
    if (opts?.catalogChanged || sessionId === undefined) {
      catalogLoadedAt = 0
      inflightCatalog = undefined
      void ensureCatalog(true)
    }
    if (sessionId !== undefined) {
      sessions.delete(sessionId)
      inflightSessions.delete(sessionId)
      void ensureSession(sessionId, true)
    } else {
      const watched = [...sessions.keys(), ...sessionCleanups.keys()]
      sessions.clear()
      inflightSessions.clear()
      for (const id of new Set(watched)) void ensureSession(id, true)
    }
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const cleanup of sessionCleanups.values()) cleanup()
    sessionCleanups.clear()
    listeners.clear()
    sessions.clear()
    inflightSessions.clear()
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    ensureCatalog: () => ensureCatalog(false),
    ensureSession: (sessionId) => ensureSession(sessionId, false),
    invalidate,
    dispose,
  }
}
