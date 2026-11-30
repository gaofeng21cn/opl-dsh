import {
  ANTIGRAVITY_GOOGLE_PROVIDER,
  EAC_SPECIALIST_LABELS,
  isSupersededModelDefault,
} from '../../shared/models.ts'
import { GOOGLE_ACCOUNT_TIER_SUFFIX } from '../../shared/google-account-models.ts'
import { invokeHostRemote } from '../../compat/host/remote-invocation.ts'
/** Owns live model/combination projection; persisted catalog stores references only. */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import {
  gatewayGeminiNativeEndpointConfigured,
  internalGatewayProvider,
  gatewayModelSettings,
} from '../../gateway/host/execution-access.ts'
import { DSH_COMBINATION } from '../contracts/sessions.ts'
import {
  displayModelName,
  displayModelSource,
  isRetiredModel,
  modelRefKey,
  type CombinationDefinition,
  type ModelRef,
} from '../contracts/catalog.ts'
import { ExecutionCatalogStore, type ExecutionCatalog } from './catalog.ts'
import { defaultHarness, automaticHarness } from './adapters/index.ts'
import { officialHarnessFor } from '../contracts/official-harnesses.ts'
import {
  isMiniMaxCodeRoute,
  minimaxCodeCombinations,
  MINIMAX_CODE_HARNESS,
  MINIMAX_CODE_PROVIDER,
  MINIMAX_DEFAULT_MODEL,
} from './adapters/minimax.ts'
import { isHiddenOfmSelection, officialOpenCodeModel } from './ofm-source/selection-policy.ts'
import {
  OFM_PROVIDER,
  OFM_PROVIDERS,
  isExcludedOfmModel,
  isOfmVirtualModelId,
} from './ofm-source/provider.ts'
import { ofmModelReadiness, type OfmModelReadiness } from './ofm-source/readiness.ts'
import { adapterFor } from './adapters/index.ts'
import { isQwenModel, QWEN_CODE_HARNESS } from './adapters/qwen/models.ts'
export class ExecutionModelResolver {
  constructor(
    private readonly ctx: Context,
    private readonly store: ExecutionCatalogStore,
    /**
     * Probes a model that an external official CLI owns. These models bypass the OPL
     * Gateway registry entirely, so their availability must come from the CLI itself
     * (installed, signed in) rather than from a Gateway credential.
     */
    private readonly probeExternal?: (
      ref: ModelRef,
    ) => Promise<{ available: boolean; reason?: string }>,
    private readonly readOfm?: () => Promise<unknown>,
    private readonly minimaxCodeEnabled: () => boolean = () => true,
  ) {}
  async resolve(): Promise<ExecutionCatalog> {
    const miniMaxEnabled = this.minimaxCodeEnabled()
    let catalog = await this.store.get()
    const providers = this.ctx.llm?.listProviders() ?? []
    const configurable = this.ctx.llm?.listConfigurableProviders() ?? []
    const nativeCustomProviders = new Set(
      configurable.flatMap((item) =>
        item.provider !== 'opl-gateway' &&
        !internalGatewayProvider(item.provider) &&
        !OFM_PROVIDERS.includes(item.provider) &&
        item.provider !== MINIMAX_CODE_PROVIDER
          ? [item.provider]
          : [],
      ),
    )
    // An independently configured native protocol provider remains directly usable by
    // DSH when no vendor-owned or recommended external Harness exists. Suite-owned
    // Gateway/OFM routes and CLI-account providers are not native custom fallbacks.
    // Generation and cleanup share this decision so a saved row is not removed first.
    const supersededDefault = (ref: ModelRef) => {
      if (ref.provider === MINIMAX_CODE_PROVIDER) return ref.model !== MINIMAX_DEFAULT_MODEL
      if (ref.provider === ANTIGRAVITY_GOOGLE_PROVIDER)
        return isSupersededModelDefault('gemini', ref.model)
      if (ref.provider !== 'opl-gateway') return false
      const [group, id] = ref.model.split('::')
      return group !== undefined && id !== undefined && isSupersededModelDefault(group, id)
    }
    const automaticCombinationHarness = (ref: ModelRef) => {
      if (supersededDefault(ref)) return undefined
      const official = officialHarnessFor(ref)
      const automatic = automaticHarness(ref)
      if (automatic !== official) return undefined
      if (official === undefined && nativeCustomProviders.has(ref.provider)) return 'dsh'
      return official
    }
    // Remove combinations from old releases before projecting the live model
    // registry. The write is idempotent and keeps the on-disk catalog clean so
    // retired entries cannot return after a restart.
    const retired = catalog.combinations.filter((item) => isRetiredModel(item.modelRef))
    const legacyDefault = catalog.combinations.find(
      (item) => item.id === DSH_COMBINATION && item.name === 'DeepSeek + DSH',
    )
    const userEdited = (item: CombinationDefinition) =>
      item.autoEnabled === false || item.autoEnabledDisabled === true
    // Only explicitly managed rows follow automatic migrations and readiness.
    const unmodifiedManaged = (item: CombinationDefinition) =>
      (item.generated === true || item.id.startsWith('auto:') || item.autoEnabled === true) &&
      item.generated !== false &&
      !userEdited(item)
    const unmodifiedAutomatic = (item: CombinationDefinition) =>
      item.id.startsWith('auto:') && unmodifiedManaged(item)
    const legacyNemotronKiloRoute = (item: CombinationDefinition) =>
      unmodifiedManaged(item) &&
      item.modelRef.provider === OFM_PROVIDER &&
      item.modelRef.model === 'nvidia/nemotron-3-super-120b-a12b:free' &&
      item.harnessRef === 'opencode'
    const staleAutomatic = (item: CombinationDefinition) =>
      unmodifiedAutomatic(item) && automaticCombinationHarness(item.modelRef) !== item.harnessRef
    const stalePersisted = (item: CombinationDefinition) =>
      staleAutomatic(item) ||
      (item.id === 'minimax-code/MiniMax-M3' &&
        item.name === 'MiniMax-M3' &&
        (item.enabled || item.autoEnabled === true) &&
        item.autoEnabled !== false &&
        item.autoEnabledDisabled !== true &&
        item.defaultDisabled !== true)
    if (retired.length || legacyDefault || catalog.combinations.some(stalePersisted)) {
      catalog = await this.store.cleanLegacyCombinations(stalePersisted)
    }
    if (catalog.combinations.some(legacyNemotronKiloRoute)) {
      catalog = await this.store.set({
        ...catalog,
        combinations: catalog.combinations.map((item) =>
          legacyNemotronKiloRoute(item)
            ? {
                ...item,
                name: 'Kilo Nemotron 3 Super + Kilo Code',
                harnessRef: 'kilo',
              }
            : item,
        ),
      })
    }
    catalog.combinations = catalog.combinations.filter((item) => !stalePersisted(item))
    const settings = this.ctx.get('settings')
    const externalAvailability = new Map<string, Promise<{ available: boolean; reason?: string }>>()
    const probeExternal = (ref: ModelRef) => {
      const model = modelRefKey(ref)
      const existing = externalAvailability.get(model)
      if (existing) return existing
      const pending =
        this.probeExternal?.(ref) ??
        Promise.resolve({ available: false, reason: '外部 Harness 未就绪' })
      externalAvailability.set(model, pending)
      return pending
    }
    const ofmSummary = this.readOfm?.().catch(() => undefined)
    const ofmAvailability = new Map<string, Promise<OfmModelReadiness>>()
    const probeOfm = (ref: ModelRef) => {
      const model = modelRefKey(ref)
      const existing = ofmAvailability.get(model)
      if (existing) return existing
      const pending: Promise<OfmModelReadiness> =
        ofmSummary === undefined
          ? Promise.resolve({ available: true })
          : ofmSummary.then((summary) =>
              summary === undefined
                ? {
                    available: false,
                    reason: 'OFM 状态读取失败，对应模型尚未确认启用',
                    unavailableKind: 'unconfirmed' as const,
                  }
                : ofmModelReadiness(summary, ref, defaultHarness(ref) !== 'dsh'),
            )
      ofmAvailability.set(model, pending)
      return pending
    }
    const providerModels = await Promise.all(
      providers.map(async (provider) => {
        if (provider.id === MINIMAX_CODE_PROVIDER && !miniMaxEnabled) return []
        if (internalGatewayProvider(provider.id)) return []
        const directory = configurable.find((item) => item.provider === provider.id)
        let configured = true
        if (directory && provider.id !== 'opl-gateway') {
          let profile = settings?.describe().find((item) => item.ns === directory.settingsNs)
            ?.value as any
          for (const key of directory.settingsPath) profile = profile?.[key]
          if (profile?.apiKeyEnv)
            configured = !!(
              await this.ctx.get('credentials')?.resolve(credentialRef(profile.apiKeyEnv))
            )?.value
        }
        // The official DeepSeek adapter always exposes its built-in catalog, but
        // that catalog is not a usable connection until a key is configured.
        // A missing descriptor therefore means "not configured", rather than a
        // reason to populate the combination picker with empty models.
        if ((provider.id === 'deepseek-official' || provider.id === 'deepseek') && !directory)
          configured = false
        if (provider.id === 'deepseek-account') {
          try {
            configured =
              (
                (await invokeHostRemote(this.ctx, {
                  namespace: 'account',
                  method: 'getState',
                  args: {},
                })) as { status: string }
              ).status === 'credential-stored'
          } catch {
            configured = false
          }
          // Account model discovery requires a signed-in connection. Saved model
          // references remain visible as unavailable below without making that request.
          if (!configured) return []
        }
        try {
          const models = await this.ctx.llm.listModels(provider.id)
          return await Promise.all(
            models.flatMap((model) => {
              if (isHiddenOfmSelection({ provider: provider.id, model: model.id })) return []
              const ref = { provider: provider.id, model: model.id }
              if (
                isRetiredModel(ref) ||
                (provider.id === MINIMAX_CODE_PROVIDER && model.id !== MINIMAX_DEFAULT_MODEL)
              )
                return []
              const external =
                provider.id === MINIMAX_CODE_PROVIDER ? probeExternal(ref) : undefined
              const ofm = OFM_PROVIDERS.includes(provider.id) ? probeOfm(ref) : undefined
              const source =
                provider.id === 'deepseek-account'
                  ? 'DeepSeek 官方'
                  : provider.id === 'opl-gateway'
                    ? 'OPL Gateway'
                    : provider.name
              return [
                Promise.resolve<OfmModelReadiness | undefined>(external ?? ofm).then(
                  (availability) => ({
                    ref,
                    name: displayModelName(ref, model.name),
                    source: displayModelSource(
                      ref,
                      officialOpenCodeModel(ref) ? 'OpenCode 官方免费通道' : source,
                    ),
                    available: availability?.available ?? configured,
                    ...(availability
                      ? availability.available
                        ? {}
                        : {
                            reason: availability.reason ?? '外部 Harness 未就绪',
                            ...(availability.unavailableKind
                              ? { unavailableKind: availability.unavailableKind }
                              : {}),
                          }
                      : !configured
                        ? { reason: '凭据未配置' }
                        : {}),
                  }),
                ),
              ]
            }),
          )
        } catch {
          /* Keep saved references visible as unavailable below. */
          return []
        }
      }),
    )
    const rawSummary = ofmSummary ? await ofmSummary : undefined
    const rawCatalog =
      rawSummary !== null && typeof rawSummary === 'object' && rawSummary !== undefined
        ? (rawSummary as { catalog?: unknown }).catalog
        : undefined
    const currentOfmModels = Array.isArray(rawCatalog)
      ? new Set(
          rawCatalog.flatMap((entry) => {
            if (entry === null || typeof entry !== 'object' || !('id' in entry)) return []
            if ('channel' in entry && (entry as { channel?: unknown }).channel === 'combo')
              return []
            const id = (entry as { id?: unknown }).id
            return typeof id === 'string' && id && !isOfmVirtualModelId(id) ? [id] : []
          }),
        )
      : undefined
    // A successful OFM snapshot with a live membership route is authoritative for
    // generated external routes. Remove generated rows whose model disappeared
    // from that live route, while retaining user-created rows so a transient
    // upstream change cannot destroy an explicit choice. A failed, cached-only,
    // or incomplete summary never prunes.
    const rawSettings =
      rawSummary !== null && typeof rawSummary === 'object' && rawSummary !== undefined
        ? (rawSummary as { settings?: unknown }).settings
        : undefined
    const rawMembership =
      rawSummary !== null && typeof rawSummary === 'object' && rawSummary !== undefined
        ? (rawSummary as { membership?: unknown }).membership
        : undefined
    const membershipModels =
      rawMembership !== null && typeof rawMembership === 'object' && rawMembership !== undefined
        ? Object.values(rawMembership as Record<string, unknown>).flatMap((value) =>
            Array.isArray(value)
              ? value.filter((model): model is string => typeof model === 'string')
              : [],
          )
        : []
    const hasLiveMembership = membershipModels.length > 0
    const checkOfmMembership =
      currentOfmModels &&
      rawSettings !== null &&
      typeof rawSettings === 'object' &&
      (rawSettings as { enabled?: unknown }).enabled === true &&
      hasLiveMembership
    const liveGoogleModels = new Set(
      providerModels
        .flat()
        .flatMap(({ ref }) => (ref.provider === ANTIGRAVITY_GOOGLE_PROVIDER ? [ref.model] : [])),
    )
    const staleLiveAutomatic = (item: CombinationDefinition) => {
      if (!unmodifiedAutomatic(item)) return false
      const { provider, model } = item.modelRef
      if (checkOfmMembership && OFM_PROVIDERS.includes(provider))
        return !currentOfmModels.has(model) || !membershipModels.includes(model)
      if (provider !== ANTIGRAVITY_GOOGLE_PROVIDER || !item.enabled || item.defaultDisabled)
        return false
      const base = GOOGLE_ACCOUNT_TIER_SUFFIX.exec(model)?.[1]
      return base !== undefined && liveGoogleModels.has(base) && !liveGoogleModels.has(model)
    }
    if (catalog.combinations.some(staleLiveAutomatic))
      catalog = await this.store.cleanLegacyCombinations(staleLiveAutomatic)
    catalog.combinations = catalog.combinations.filter(
      (item) => !isHiddenOfmSelection(item.modelRef),
    )
    for (const item of catalog.combinations) {
      if (!item.id.startsWith('auto:')) continue
      const generated = unmodifiedManaged(item)
      item.generated = generated
      if (!item.enabled && generated) item.autoEnabledDisabled = true
    }
    // Cleanup reloads persisted references; attach the live projection afterwards.
    for (const models of providerModels) catalog.models.push(...models)
    if (Array.isArray(rawCatalog))
      for (const entry of rawCatalog) {
        if (entry === null || typeof entry !== 'object' || !('id' in entry)) continue
        const id = (entry as { id?: unknown }).id
        if (typeof id !== 'string' || !id || isOfmVirtualModelId(id)) continue
        if ('channel' in entry && (entry as { channel?: unknown }).channel === 'combo') continue
        const ref = { provider: OFM_PROVIDER, model: id }
        if (isHiddenOfmSelection(ref) || isRetiredModel(ref)) continue
        const readiness = ofmModelReadiness(rawSummary, ref, automaticHarness(ref) !== 'dsh')
        const entryName = (entry as { name?: unknown }).name
        const name = displayModelName(ref, typeof entryName === 'string' ? entryName : undefined)
        const existing = catalog.models.find((model) => modelRefKey(model.ref) === modelRefKey(ref))
        if (existing) {
          existing.name = name
          existing.available = readiness.available
          if (readiness.unavailableKind) existing.unavailableKind = readiness.unavailableKind
          else delete existing.unavailableKind
          if (readiness.available) delete existing.reason
          else existing.reason = readiness.reason ?? 'OFM 模型尚未就绪'
        } else {
          catalog.models.push({
            ref,
            name,
            source: displayModelSource(
              ref,
              officialOpenCodeModel(ref) ? 'OpenCode 官方免费通道' : 'Our Free Model',
            ),
            available: readiness.available,
            ...(readiness.available
              ? {}
              : {
                  reason: readiness.reason ?? 'OFM 模型尚未就绪',
                  ...(readiness.unavailableKind
                    ? { unavailableKind: readiness.unavailableKind }
                    : {}),
                }),
          })
        }
      }
    if (this.ctx.get('settings')) {
      const configured = await gatewayModelSettings(this.ctx)
      for (const group of configured.groups)
        for (const model of group.models) {
          const ref = {
            provider: 'opl-gateway',
            model: group.id === 'deepseek' ? model.id : group.id + '::' + model.id,
          }
          if (isRetiredModel(ref)) continue
          if (!catalog.models.some((item) => modelRefKey(item.ref) === modelRefKey(ref)))
            catalog.models.push({
              ref,
              name: displayModelName(ref, model.name),
              source: 'OPL Gateway',
              available: group.ready,
              ...(group.ready
                ? {}
                : {
                    reason:
                      group.state === 'unauthorized'
                        ? '分组凭据未授权'
                        : group.state === 'error'
                          ? '分组状态异常'
                          : '分组凭据未就绪',
                  }),
            })
        }
    }
    // Advertise the current model through the CLI account. Keep the adapter able to resolve historical models.
    if (miniMaxEnabled) {
      for (const fixed of minimaxCodeCombinations()) {
        const modelRef = { provider: MINIMAX_CODE_PROVIDER, model: fixed.model }
        if (supersededDefault(modelRef)) continue
        const available = await probeExternal(modelRef)
        if (!catalog.models.some((item) => modelRefKey(item.ref) === modelRefKey(modelRef))) {
          catalog.models.push({
            ref: modelRef,
            name: displayModelName(modelRef),
            source: displayModelSource(modelRef),
            available: available.available,
            ...(available.available
              ? {}
              : { reason: available.reason ?? '官方 MiniMax Code 未就绪' }),
          })
        }
        const existing = catalog.combinations.find((item) => item.id === fixed.combination)
        const name = fixed.name + ' + MiniMax Code'
        if (existing?.name === fixed.model) existing.name = name
        const hasOtherDefault = catalog.combinations.some(
          (item) =>
            item !== existing &&
            item.enabled &&
            item.isDefault &&
            modelRefKey(item.modelRef) === modelRefKey(modelRef),
        )
        const isDefault = existing?.defaultDisabled !== true && !hasOtherDefault
        if (!existing)
          catalog.combinations.push({
            id: fixed.combination,
            name,
            modelRef,
            harnessRef: MINIMAX_CODE_HARNESS,
            permissionPolicy: 'full-access',
            isDefault,
            enabled: available.available,
            autoEnabled: true,
          })
        else if (unmodifiedManaged(existing)) {
          // Existing rows from before this field was introduced keep their
          // current state on first projection. A disabled row is treated as an
          // explicit user choice; an enabled row remains managed by readiness.
          if (existing.autoEnabled === undefined) existing.autoEnabled = existing.enabled
          Object.assign(existing, {
            modelRef,
            harnessRef: MINIMAX_CODE_HARNESS,
            permissionPolicy: 'full-access',
            isDefault,
            ...(existing.autoEnabled && !existing.autoEnabledDisabled
              ? { enabled: available.available }
              : {}),
          })
        }
      }
    }
    for (const combination of catalog.combinations)
      if (
        !isRetiredModel(combination.modelRef) &&
        !catalog.models.some(
          (model) => modelRefKey(model.ref) === modelRefKey(combination.modelRef),
        )
      ) {
        const ofm = OFM_PROVIDERS.includes(combination.modelRef.provider)
          ? await probeOfm(combination.modelRef)
          : undefined
        const external =
          miniMaxEnabled && combination.modelRef.provider === MINIMAX_CODE_PROVIDER
            ? await probeExternal(combination.modelRef)
            : undefined
        const { provider, model } = combination.modelRef
        const historicalGoogleModel =
          provider === ANTIGRAVITY_GOOGLE_PROVIDER && GOOGLE_ACCOUNT_TIER_SUFFIX.test(model)
            ? await this.ctx.llm?.resolveModelInfo(provider, model).catch(() => undefined)
            : undefined
        if (historicalGoogleModel) {
          catalog.models.push({
            ref: combination.modelRef,
            name: historicalGoogleModel.name,
            source: displayModelSource(combination.modelRef),
            available: true,
          })
          continue
        }
        catalog.models.push({
          ref: combination.modelRef,
          name: displayModelName(combination.modelRef),
          source: displayModelSource(combination.modelRef),
          available: external?.available ?? false,
          ...(external?.available
            ? {}
            : {
                reason:
                  external?.reason ??
                  (ofm
                    ? ofm.available
                      ? 'OFM 目录包含此模型，但模型服务尚未加载'
                      : (ofm.reason ?? 'OFM 模型状态尚未确认')
                    : '模型未配置或分组未授权'),
              }),
          ...(ofm?.available
            ? { unavailableKind: 'unconfirmed' as const }
            : ofm?.unavailableKind
              ? { unavailableKind: ofm.unavailableKind }
              : {}),
        })
      }
    const nativeGemini = gatewayGeminiNativeEndpointConfigured(this.ctx)
    let defaultMigrationChanged = false
    for (const model of catalog.models) {
      const official = officialHarnessFor(model.ref)
      if (official === 'antigravity' && model.ref.provider === 'opl-gateway' && !nativeGemini)
        continue
      const hasDefault = catalog.combinations.some(
        (item) =>
          !isRetiredModel(item.modelRef) &&
          modelRefKey(item.modelRef) === modelRefKey(model.ref) &&
          item.enabled &&
          item.isDefault,
      )
      const existingOfficial = official
        ? catalog.combinations.find(
            (item) =>
              item.enabled &&
              !isRetiredModel(item.modelRef) &&
              modelRefKey(item.modelRef) === modelRefKey(model.ref) &&
              item.harnessRef === official,
          )
        : undefined
      const disabledOfficial = official
        ? catalog.combinations.some(
            (item) =>
              !item.enabled &&
              (item.autoEnabledDisabled === true || item.id === 'auto:' + modelRefKey(model.ref)) &&
              !isRetiredModel(item.modelRef) &&
              modelRefKey(item.modelRef) === modelRefKey(model.ref) &&
              item.harnessRef === official,
          )
        : false
      const harnessRef = automaticCombinationHarness(model.ref)
      const nativeCustom = official === undefined && harnessRef === 'dsh'
      const existingNative = nativeCustom
        ? catalog.combinations.find(
            (item) =>
              item.enabled &&
              !isRetiredModel(item.modelRef) &&
              modelRefKey(item.modelRef) === modelRefKey(model.ref) &&
              item.harnessRef === 'dsh',
          )
        : undefined
      const disabledNative = nativeCustom
        ? catalog.combinations.some(
            (item) =>
              !item.enabled &&
              (item.autoEnabledDisabled === true || item.id === 'auto:' + modelRefKey(model.ref)) &&
              !isRetiredModel(item.modelRef) &&
              modelRefKey(item.modelRef) === modelRefKey(model.ref) &&
              item.harnessRef === 'dsh',
          )
        : false
      // Older releases saved an exact official pairing as a user-created row with
      // isDefault=false. Promote that row only when the model has no other default.
      // Once the user explicitly selects another default, defaultDisabled preserves it.
      if (
        harnessRef &&
        !hasDefault &&
        existingOfficial &&
        existingOfficial.defaultDisabled !== true
      ) {
        existingOfficial.isDefault = true
        existingOfficial.defaultDisabled = false
        defaultMigrationChanged = true
      }
      // Native fallback respects an existing exact DSH choice without promoting it or
      // adding a persistence side effect. defaultDisabled and explicit stops stay intact.
      const hasResolvedDefault =
        hasDefault ||
        existingOfficial !== undefined ||
        disabledOfficial ||
        existingNative !== undefined ||
        disabledNative
      if (!isRetiredModel(model.ref) && model.available && !hasResolvedDefault && harnessRef) {
        const harnessName = catalog.harnesses.find((h) => h.id === harnessRef)?.name ?? 'DSH'
        catalog.combinations.push({
          id: 'auto:' + modelRefKey(model.ref),
          name:
            displayModelName(model.ref, model.name) +
            ' + ' +
            harnessName +
            (officialOpenCodeModel(model.ref) ? '（官方免费通道）' : ''),
          modelRef: model.ref,
          harnessRef,
          permissionPolicy:
            harnessRef === 'pi' || model.ref.provider === ANTIGRAVITY_GOOGLE_PROVIDER
              ? 'full-access'
              : 'read-only',
          isDefault: true,
          enabled: true,
          generated: true,
        })
      }
    }
    if (defaultMigrationChanged) await this.store.set(catalog)
    // Keep hidden rows through every migration write above; only the returned live
    // projection is filtered. This covers both official-provider and custom mcode pairs.
    if (!miniMaxEnabled) {
      catalog.models = catalog.models.filter((item) => item.ref.provider !== MINIMAX_CODE_PROVIDER)
      catalog.combinations = catalog.combinations.filter((item) => !isMiniMaxCodeRoute(item))
    }
    if (!nativeGemini)
      catalog.combinations = catalog.combinations.filter(
        (item) =>
          !(
            item.harnessRef === 'antigravity' &&
            item.modelRef.provider === 'opl-gateway' &&
            officialHarnessFor(item.modelRef) === 'antigravity' &&
            unmodifiedAutomatic(item)
          ),
      )
    // A persisted automatic row is a projection, not a user decision. Keep its
    // identity and permission settings, but make its enabled state follow the
    // model that actually owns it. This also repairs rows written by an older
    // release that enabled every advertised OFM lane before the source was ready.
    for (const combination of catalog.combinations) {
      if (!combination.generated || isRetiredModel(combination.modelRef)) continue
      const model = catalog.models.find(
        (item) => modelRefKey(item.ref) === modelRefKey(combination.modelRef),
      )
      // An absent model row means the fixture or source never projected a
      // readiness verdict. Keep the saved state in that case; a projected row
      // is an explicit verdict and owns the automatic row's enabled state.
      if (model && !combination.autoEnabledDisabled) combination.enabled = model.available
    }
    catalog.recommendations = catalog.models.flatMap((model) => {
      const harnessRef = automaticHarness(model.ref)
      const official = officialHarnessFor(model.ref)
      if (supersededDefault(model.ref)) return []
      const recommendations: Array<{ modelRef: ModelRef; harnessRef: string; name: string }> = []
      if (
        model.available &&
        harnessRef &&
        harnessRef !== official &&
        catalog.harnesses.some((h) => h.id === harnessRef)
      ) {
        const harnessName = catalog.harnesses.find((h) => h.id === harnessRef)!.name
        recommendations.push({
          modelRef: model.ref,
          harnessRef,
          name: model.name + ' + ' + harnessName,
        })
      }
      // These alternate engines stay opt-in. In particular Qwen Code requires
      // full access, so discovering it must not change an existing AMD route.
      const alternative = isQwenModel(model.ref) ? QWEN_CODE_HARNESS : undefined
      const alternativeHarness = catalog.harnesses.find((h) => h.id === alternative)
      if (model.available && alternativeHarness) {
        recommendations.push({
          modelRef: model.ref,
          harnessRef: alternativeHarness.id,
          name: model.name + ' + ' + alternativeHarness.name + '（备用）',
        })
      }
      const pi = catalog.harnesses.find((harness) => harness.id === 'pi')
      if (
        model.available &&
        official === 'antigravity' &&
        nativeGemini &&
        pi &&
        adapterFor(pi.id, model.ref, undefined, catalog.harnesses)
      ) {
        recommendations.push({
          modelRef: model.ref,
          harnessRef: pi.id,
          name: model.name + ' + ' + pi.name,
        })
      }
      return recommendations
    })
    const advertisedOfmModels = new Set(
      providerModels.flat().map((model) => modelRefKey(model.ref)),
    )
    const ofmDiscovery = new Map<string, (typeof catalog.models)[number]>()
    for (const model of catalog.models)
      if (
        OFM_PROVIDERS.includes(model.ref.provider) &&
        (currentOfmModels
          ? currentOfmModels.has(model.ref.model)
          : advertisedOfmModels.has(modelRefKey(model.ref)))
      )
        ofmDiscovery.set(modelRefKey(model.ref), model)
    catalog.ofmDiscovery = [...ofmDiscovery.values()].map((model) => {
      const declaredOfficial = officialHarnessFor(model.ref)
      const official =
        declaredOfficial &&
        !officialOpenCodeModel(model.ref) &&
        catalog.harnesses.some(
          (harness) =>
            harness.id === declaredOfficial &&
            adapterFor(harness.id, model.ref, undefined, catalog.harnesses) !== undefined,
        )
          ? declaredOfficial
          : undefined
      const automatic = automaticHarness(model.ref)
      const harnesses = catalog.harnesses
        .filter(
          (harness) =>
            adapterFor(harness.id, model.ref, undefined, catalog.harnesses) !== undefined,
        )
        .map((harness) => harness.id)
      const status = isExcludedOfmModel(model.ref.model)
        ? {
            kind: 'excluded' as const,
            reason: '决策或内容安全用途，不加入对话组合',
            label: '非对话模型',
          }
        : official
          ? {
              kind: 'official' as const,
              harness: official,
              label: `官方 ${catalog.harnesses.find((h) => h.id === official)?.name ?? official}`,
            }
          : automatic && harnesses.includes(automatic)
            ? {
                kind: 'recommended' as const,
                harness: automatic,
                label: `推荐 ${catalog.harnesses.find((h) => h.id === automatic)?.name ?? automatic}`,
              }
            : harnesses.length
              ? {
                  kind: 'manual' as const,
                  harnesses,
                  label:
                    (model.ref.provider === OFM_PROVIDER &&
                      EAC_SPECIALIST_LABELS.get(model.ref.model)) ||
                    '仅可手动尝试',
                }
              : { kind: 'unknown' as const, label: '尚未适配' }
      return {
        modelRef: model.ref,
        name: model.name,
        available: model.available,
        ...(!model.available
          ? { reason: model.reason, unavailableKind: model.unavailableKind }
          : {}),
        status,
      }
    })
    catalog.minimaxCodeEnabled = miniMaxEnabled
    return catalog
  }
}
