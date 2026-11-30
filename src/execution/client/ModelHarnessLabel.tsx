import { useEffect, useSyncExternalStore } from 'react'
import type {
  ModelCatalogModel,
  ModelProviderGroup,
} from '@deepseek-ai/dsh-api-session-controller/types'
import css from './ModelHarnessLabel.module.css'
import { resolveModelHarnessBadge, type ExecutionLabelStore } from './execution-label-store.ts'

export interface OfficialModelLabelProps {
  provider: Pick<ModelProviderGroup, 'id' | 'name'>
  model: ModelCatalogModel
  placement: 'trigger' | 'menu' | 'option'
  selected: boolean
  sessionId: string
  store: ExecutionLabelStore
  resolveText?: (text: unknown) => string
  notInstalledLabel?: string
}

/**
 * Render the inline model label inside the official composer selector (`conversation.input.model.label`)
 * so users always see which execution Harness powers each model across the trigger, root menu, and list.
 */
export function OfficialModelLabel({
  provider,
  model,
  placement,
  selected,
  sessionId,
  store,
  resolveText,
  notInstalledLabel = '未安装',
}: OfficialModelLabelProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    void store.ensureCatalog()
  }, [store])
  useEffect(() => {
    if (selected || placement !== 'option') {
      void store.ensureSession(sessionId)
    }
  }, [store, sessionId, selected, placement])

  const sessionState = snapshot.sessions[sessionId]
  const badge = resolveModelHarnessBadge({
    providerId: provider.id,
    modelId: model.id,
    selected,
    sessionCombinationId: sessionState?.combination,
    catalog: snapshot.catalog,
    availability: snapshot.availability,
    availabilityLoaded: snapshot.availabilityLoaded,
  })
  const rawBadge = (model as ModelCatalogModel & { badge?: { text?: unknown; tone?: string } })
    .badge
  const officialBadgeText = rawBadge?.text
    ? resolveText
      ? resolveText(rawBadge.text)
      : typeof rawBadge.text === 'string'
        ? rawBadge.text
        : ''
    : ''

  const harnessNode = badge ? (
    <span
      className={[
        css.harness,
        placement === 'trigger' ? css.harnessTrigger : '',
        badge.isCustom ? css.harnessCustom : '',
        !badge.available ? css.harnessUnavailable : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-opl-harness-badge={badge.harnessRef}
      data-opl-harness-custom={badge.isCustom ? 'true' : undefined}
      data-opl-harness-unavailable={!badge.available ? 'true' : undefined}
    >
      {badge.available ? badge.shortName : `${badge.shortName} · ${notInstalledLabel}`}
    </span>
  ) : null

  return (
    <span className={css.root} title={badge ? `${model.name} · ${badge.fullName}` : model.name}>
      {placement === 'trigger' && officialBadgeText ? (
        <span className={css.officialBadge} data-tone={rawBadge?.tone}>
          {officialBadgeText}
        </span>
      ) : null}
      <span className={css.name}>{model.name}</span>
      {placement !== 'trigger' && officialBadgeText ? (
        <span className={css.officialBadge} data-tone={rawBadge?.tone}>
          {officialBadgeText}
        </span>
      ) : null}
      {harnessNode}
    </span>
  )
}
