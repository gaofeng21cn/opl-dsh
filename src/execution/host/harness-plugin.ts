import type { HarnessCapabilities } from '../contracts/capabilities.ts'
import type { HarnessDefinition, ModelRef } from '../contracts/catalog.ts'
import type { HarnessInstallation } from '../contracts/installations.ts'
import type { AdapterOptions, HarnessAdapter } from './adapters/types.ts'
import type { ExternalModelSources } from './model-sources.ts'
import { isCustomAcpHarness } from '../contracts/harness-groups.ts'

export type HarnessMaintenancePlan = {
  command: string
  args: string[]
  npmGlobal?: boolean
  /** Environment values required by the official installer, such as a pinned release. */
  environment?: Record<string, string>
  /** Version proven by this plan to remain compatible with the adapter. */
  expectedVersion?: string
}

export type HarnessInstallationMetadata = {
  readonly command: string
  readonly website: string
  readonly instructions: string
  readonly installable?: boolean
  /** True when updating an already-installed CLI triggers its own updater (`grok-build`, `antigravity`). */
  readonly installerAvailableOnUpdate?: boolean
}

export type HarnessMaintenanceSpec = {
  readonly supportsSelfUpdate?: boolean
  readonly installerUrl?: {
    readonly unix: string
    readonly windows: string
    readonly supportsUpdate?: boolean
    readonly environment?: Readonly<Record<string, string>>
  }
  readonly npmPackage?: {
    readonly packageName: string
    readonly pinnedVersion: string
    readonly extraArgs?: readonly string[]
  }
  readonly versionedInstallerUrl?: {
    readonly unix: string
    readonly windows: string
    readonly versionEnvVar: string
    readonly pinnedVersion: string
  }
}

export type HarnessUpdateSourcePolicy = {
  readonly npmPackage?: string
  readonly usesPrivateUpdateDirectory?: boolean
  readonly ignoreScriptsOnPrivateInstall?: boolean
  readonly officialPath?: (platform: NodeJS.Platform, home: string) => string
  readonly customUrl?: (platform: NodeJS.Platform, arch: string) => string
  readonly unsupportedReason?: string
}

export type HarnessKnownRootsContribution = {
  readonly prepend?: readonly string[]
  readonly append?: readonly string[]
}

export type HarnessAutomaticRouteContext = {
  readonly ofmProviders: readonly string[]
  readonly ofmDshFlashModels: readonly string[]
  readonly isHiddenOfmSelection: (ref: ModelRef) => boolean
  readonly officialOpenCodeModel: (ref: ModelRef) => string | undefined
  readonly isOpenCodeGatewayGeminiModel: (ref: ModelRef) => boolean
  readonly officialHarnessFor: (ref: ModelRef) => string | undefined
}

export type HarnessSpecRegistration = {
  /** Stable identifier shared by catalog definitions, adapters, and installations. */
  readonly id: string
  readonly definition: HarnessDefinition
  readonly installation?: HarnessInstallationMetadata
  readonly knownRoots?: (
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform,
  ) => HarnessKnownRootsContribution | readonly string[]
  readonly maintenance?: HarnessMaintenanceSpec
  readonly updateSource?: HarnessUpdateSourcePolicy
  readonly maintenancePlan?: (item: HarnessInstallation) => HarnessMaintenancePlan | undefined
}

export type HarnessPluginRegistration = HarnessSpecRegistration & {
  readonly adapter: HarnessAdapter
  /** Provider-specific adapters that exclusively own routing for their matching `provider`. */
  readonly exclusiveProviders?: ReadonlyArray<{
    readonly provider: string
    readonly adapter: HarnessAdapter
  }>
  /** Optional priority tier (lower runs first) for automatic routing of matching models. */
  readonly automaticRoute?: {
    readonly priority: number
    readonly matches: (ref: ModelRef, ctx: HarnessAutomaticRouteContext) => boolean
  }
}

type StoredPlugin = HarnessSpecRegistration & {
  readonly adapter?: HarnessAdapter
  readonly exclusiveProviders?: HarnessPluginRegistration['exclusiveProviders']
  readonly automaticRoute?: HarnessPluginRegistration['automaticRoute']
}

/**
 * Central host registry for built-in and dynamically registered external CLI Harness plugins.
 * Consolidates catalog definitions, discovery roots, maintenance specs, update policies, and
 * runtime adapters while allowing metadata-only consumers to initialize without cyclic imports.
 */
export class HarnessPluginRegistry {
  private readonly plugins = new Map<string, StoredPlugin>()
  private readonly listeners = new Set<() => void>()
  private readonly adapterList: HarnessAdapter[] = []

  constructor(initial: readonly HarnessPluginRegistration[] = []) {
    for (const plugin of initial) this.plugins.set(plugin.id, plugin)
    this.rebuildAdapters()
  }

  /** Register metadata specs without requiring runtime adapter instances yet. */
  registerSpecs(specs: readonly HarnessSpecRegistration[]): void {
    for (const spec of specs) {
      if (spec.id !== spec.definition.id) throw Error(`Harness ID 不一致：${spec.id}`)
      const existing = this.plugins.get(spec.id)
      this.plugins.set(spec.id, existing ? { ...existing, ...spec } : spec)
    }
  }

  /** Attach runtime adapter implementations to previously registered specs. */
  attachAdapters(
    entries: ReadonlyArray<{
      readonly id: string
      readonly adapter: HarnessAdapter
      readonly exclusiveProviders?: HarnessPluginRegistration['exclusiveProviders']
    }>,
  ): void {
    for (const entry of entries) {
      if (entry.id !== entry.adapter.id) throw Error(`Harness 适配器 ID 不一致：${entry.id}`)
      for (const exclusive of entry.exclusiveProviders ?? []) {
        if (exclusive.adapter.id !== entry.id) {
          throw Error(`独占适配器 ID 与插件 ${entry.id} 不一致`)
        }
      }
      const existing = this.plugins.get(entry.id)
      if (!existing) throw Error(`缺少 Harness 元数据声明：${entry.id}`)
      this.plugins.set(entry.id, {
        ...existing,
        adapter: entry.adapter,
        ...(entry.exclusiveProviders ? { exclusiveProviders: entry.exclusiveProviders } : {}),
      })
    }
    this.rebuildAdapters()
  }

  /** Register or replace a full Harness plugin and return a Cordis-compatible disposer. */
  register(plugin: HarnessPluginRegistration): () => void {
    if (plugin.id !== plugin.definition.id || plugin.id !== plugin.adapter.id) {
      throw Error(`Harness 插件 ID 不一致：${plugin.id}`)
    }
    for (const entry of plugin.exclusiveProviders ?? []) {
      if (entry.adapter.id !== plugin.id) throw Error(`独占适配器 ID 与插件 ${plugin.id} 不一致`)
    }
    const previous = this.plugins.get(plugin.id)
    this.plugins.set(plugin.id, plugin)
    this.rebuildAdapters()
    this.emitChange()
    return () => {
      if (this.plugins.get(plugin.id) !== plugin) return
      if (previous) this.plugins.set(plugin.id, previous)
      else this.plugins.delete(plugin.id)
      this.rebuildAdapters()
      this.emitChange()
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emitChange(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private rebuildAdapters(): void {
    const next: HarnessAdapter[] = []
    for (const plugin of this.plugins.values()) {
      if (plugin.adapter) next.push(plugin.adapter)
    }
    this.adapterList.splice(0, this.adapterList.length, ...next)
  }

  /** Live view of registered primary adapters (`this.adapterList` stays referentially stable for tests). */
  adapters(): readonly HarnessAdapter[] {
    return this.adapterList
  }

  get(id: string): StoredPlugin | undefined {
    return this.plugins.get(id)
  }

  definitions(): HarnessDefinition[] {
    return [...this.plugins.values()].map((plugin) => ({ ...plugin.definition }))
  }

  builtinIds(): readonly string[] {
    return [...this.plugins.keys()]
  }

  capabilities(id: string): HarnessCapabilities | undefined {
    return this.plugins.get(id)?.adapter?.capabilities
  }

  installationMetadata(id: string): HarnessInstallationMetadata | undefined {
    return this.plugins.get(id)?.installation
  }

  hasInstallation(id: string): boolean {
    return this.plugins.get(id)?.installation !== undefined
  }

  pluginIdForCommand(command: string): string | undefined {
    for (const plugin of this.plugins.values()) {
      if (plugin.installation?.command === command) return plugin.id
    }
    return undefined
  }

  maintenanceSpec(id: string): HarnessMaintenanceSpec | undefined {
    return this.plugins.get(id)?.maintenance
  }

  updateSource(id: string): HarnessUpdateSourcePolicy | undefined {
    return this.plugins.get(id)?.updateSource
  }

  npmPackage(id: string): string | undefined {
    return this.plugins.get(id)?.updateSource?.npmPackage
  }

  usesPrivateUpdateDirectory(id: string): boolean {
    return this.plugins.get(id)?.updateSource?.usesPrivateUpdateDirectory === true
  }

  knownRootsContribution(
    id: string,
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
  ): HarnessKnownRootsContribution {
    const raw = this.plugins.get(id)?.knownRoots?.(env, platform)
    if (!raw) return {}
    if (Array.isArray(raw)) return { append: raw }
    return raw as HarnessKnownRootsContribution
  }

  knownRoots(
    id: string,
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
  ): string[] {
    const { prepend = [], append = [] } = this.knownRootsContribution(id, env, platform)
    return [...new Set([...prepend, ...append].filter(Boolean))]
  }

  maintenancePlan(item: HarnessInstallation): HarnessMaintenancePlan | undefined {
    return this.plugins.get(item.id)?.maintenancePlan?.(item)
  }

  exclusiveProviderAdapter(ref: ModelRef): HarnessAdapter | undefined {
    for (const plugin of this.plugins.values()) {
      for (const entry of plugin.exclusiveProviders ?? []) {
        if (entry.provider === ref.provider) return entry.adapter
      }
    }
    return undefined
  }

  adapterFor(
    id: string,
    ref: ModelRef,
    sources?: ExternalModelSources,
    harnesses: readonly HarnessDefinition[] = [],
    createCustomAcp?: (definition: HarnessDefinition) => HarnessAdapter,
  ): HarnessAdapter | undefined {
    const exclusive = this.exclusiveProviderAdapter(ref)
    if (exclusive) {
      return exclusive.id === id && exclusive.matches(ref) ? exclusive : undefined
    }
    const builtin = this.adapterList.find(
      (adapter) =>
        adapter.id === id &&
        (adapter.matches(ref) ||
          (adapter.capabilities.customEndpoint && sources?.supports(id, ref) === true)),
    )
    if (builtin) return builtin
    const definition = harnesses.find((item) => item.id === id)
    if (!definition || !isCustomAcpHarness(definition) || !createCustomAcp) return undefined
    const custom = createCustomAcp(definition)
    return custom.matches(ref) ? custom : undefined
  }

  nativeMatches(ref: ModelRef, sources?: ExternalModelSources): HarnessAdapter[] {
    const exclusive = this.exclusiveProviderAdapter(ref)
    if (exclusive) return exclusive.matches(ref) ? [exclusive] : []
    return this.adapterList.filter(
      (adapter) =>
        adapter.matches(ref) ||
        (adapter.capabilities.customEndpoint && sources?.supports(adapter.id, ref) === true),
    )
  }

  dynamicAutomaticRoutes(): readonly StoredPlugin[] {
    return [...this.plugins.values()]
      .filter((plugin) => plugin.automaticRoute !== undefined)
      .sort((left, right) => left.automaticRoute!.priority - right.automaticRoute!.priority)
  }

  isRegistered(id: string): boolean {
    return this.plugins.has(id)
  }
}

export const builtinHarnessPlugins = new HarnessPluginRegistry()

export type AdapterFactoryOptions = AdapterOptions
