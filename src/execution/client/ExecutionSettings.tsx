import type { ReactNode } from 'react'
import { ExecutionCatalogSection } from './ExecutionCatalogSection.tsx'
import { HarnessSettings } from './HarnessSettings.tsx'
import { ExecutionLimitsSection } from './ExecutionLimitsSection.tsx'
import {
  miniMaxIntegrationEnabled,
  useMiniMaxIntegrationSnapshot,
  type MiniMaxIntegrationSeat,
} from './MiniMaxIntegration.tsx'
import css from '../../shared/client/SettingsSection.module.css'
import pageCss from './ExecutionSettings.module.css'
import type { ExecutionCall as Call } from '../../shared/client/remote-call.ts'
import { defaultExecutionT, type ExecutionSettingsT } from './execution-settings-locales.ts'

/**
 * One user-facing execution & combinations page. Model × Harness combinations and local
 * execution engines sit flat at the top as first-class cards, while turn limits and
 * cross-harness collaboration sit inside collapsible panels below.
 */
export function ExecutionSettings({
  call,
  minimax,
  collaboration,
  t = defaultExecutionT,
}: {
  call: Call
  minimax: MiniMaxIntegrationSeat
  collaboration?: ReactNode
  t?: ExecutionSettingsT
}) {
  const minimaxSnapshot = useMiniMaxIntegrationSnapshot(minimax.form)
  return (
    <div className={css.section} data-opl-panel="execution">
      <div className={css.pageHeader}>
        <h2 className={css.title}>{t('pageTitle')}</h2>
        <p className={css.intro}>{t('pageIntro')}</p>
      </div>
      <section className={css.card} data-opl-panel="combinations-card">
        <div className={css.cardHeader}>
          <div className={css.cardHeaderText}>
            <h3 className={css.cardTitle}>{t('sectionCombinationsTitle')}</h3>
            <p className={css.preferenceDescription}>{t('sectionCombinationsIntro')}</p>
          </div>
        </div>
        <ExecutionCatalogSection
          call={call}
          embedded
          refreshKey={miniMaxIntegrationEnabled(minimaxSnapshot)}
          t={t}
        />
      </section>
      <section className={css.card} data-opl-panel="engines-card">
        <div className={css.cardHeader}>
          <div className={css.cardHeaderText}>
            <h3 className={css.cardTitle}>{t('sectionEnginesTitle')}</h3>
          </div>
        </div>
        <HarnessSettings call={call} embedded t={t} />
      </section>
      <div className={pageCss.panelGroup}>
        <details className={`${css.details} ${pageCss.panel}`}>
          <summary>{t('sectionLimits')}</summary>
          <ExecutionLimitsSection call={call} t={t} />
        </details>
        {collaboration && (
          <details className={`${css.details} ${pageCss.panel}`}>
            <summary>{t('sectionCollaboration')}</summary>
            <div className={`${css.detailsBody} ${pageCss.panelBody}`}>{collaboration}</div>
          </details>
        )}
      </div>
    </div>
  )
}
