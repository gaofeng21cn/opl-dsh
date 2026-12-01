import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { StatisticsSettings } from '../../conversation-stats/client/PreferenceRow.tsx'
import { StatisticsPreferenceRow } from '../../conversation-stats/client/PreferenceRow.tsx'
import css from './SettingsSection.module.css'

export type SuiteFeatureSettings = StatisticsSettings & {
  dshProgressNarration?: boolean
}

export const labels = {
  zh: {
    title: '界面增强',
    description: '可选的会话统计展示。',
    countsScopeTitle: '轮次与步数',
    countsScopeDescription: '选择对话下方轮次与步数的统计范围。',
    countsScopeCurrent: '当前对话',
    countsScopeHistory: '历史累计',
    countsScopeHelp:
      '当前对话不计被编辑替换的执行记录；历史累计包含全部执行记录。此选项不改变耗时和用量统计。',
    progressNarration: '执行进度旁白',
    progressNarrationDescription:
      '在多步骤任务开始和关键节点用 1–2 句交代进展，仅作用于 DSH 原生对话。',
    remember: '记住权限预设',
    rememberDescription: '将此后在原生会话中明确选择的权限预设保存为官方默认权限，用于新会话。',
    saveFailed: '设置未能保存，请重试。',
  },
  en: {
    title: 'Interface enhancements',
    description: 'Optional conversation statistics display.',
    countsScopeTitle: 'Turn and step counts',
    countsScopeDescription: 'Choose which turns and steps are counted below the conversation.',
    countsScopeCurrent: 'Current conversation',
    countsScopeHistory: 'All history',
    countsScopeHelp:
      'Current conversation excludes execution records replaced by an edit; all history includes every execution record. Time and token accounting are unchanged.',
    progressNarration: 'Progress narration',
    progressNarrationDescription:
      'Share a brief 1–2 sentence update at the start and key milestones of multi-step DSH native conversations.',
    remember: 'Remember permission preset',
    rememberDescription:
      'Save future explicit native-session permission choices as the official default permission for new conversations.',
    saveFailed: 'Could not save. Please try again.',
  },
} as const

export const SUITE_FEATURE_NAMESPACE = 'settings.oplSuiteFeatures'
export type SuiteFeatureLocaleKey = keyof typeof labels.zh

export function FeatureSwitch<T>({
  form,
  field,
  title,
  description,
  saveFailed,
  busyLabel,
  defaultValue = false,
}: {
  form: ConfigForm<T>
  field: keyof T & string
  title: string
  description: string
  saveFailed: string
  busyLabel?: string
  defaultValue?: boolean
}) {
  const source = useRef({
    subscribe: (listener: () => void) => form.subscribe(listener),
    getSnapshot: () => form.getSnapshot(),
  }).current
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
  const rawValue = state.value?.[field]
  const checked = typeof rawValue === 'boolean' ? rawValue : defaultValue
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const live = useRef(false)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  return (
    <div className={css.officialRow}>
      <div className={css.preferenceContent}>
        <div className={css.preferenceText}>
          <h3 className={css.preferenceTitle}>{title}</h3>
          <p className={css.preferenceDescription}>{description}</p>
        </div>
        <Switch
          label={title}
          checked={checked}
          disabled={busy || state.status !== 'ready' || !state.writable}
          onChange={(value) => {
            if (busy || value === checked) return
            setBusy(true)
            setFailed(false)
            void form
              .set(field, value)
              .then((accepted) => {
                if (live.current) setFailed(!accepted)
              })
              .catch(() => {
                if (live.current) setFailed(true)
              })
              .finally(() => {
                if (live.current) setBusy(false)
              })
          }}
        />
      </div>
      {busy && busyLabel && (
        <p role="status" className={css.muted}>
          {busyLabel}
        </p>
      )}
      {failed && (
        <p role="alert" className={css.error}>
          {saveFailed}
        </p>
      )}
    </div>
  )
}

/** Existing suite settings rows for optional presentation features. */
export function SuiteFeaturePreferences({
  form,
  t,
}: PropsLocale<'settings.oplSuiteFeatures'> & { form: ConfigForm<SuiteFeatureSettings> }) {
  return (
    <div className={css.preferenceGroup} data-opl-preference="suite-features">
      <StatisticsPreferenceRow
        form={form}
        labels={{
          title: t('countsScopeTitle'),
          description: t('countsScopeDescription'),
          current: t('countsScopeCurrent'),
          history: t('countsScopeHistory'),
          help: t('countsScopeHelp'),
          saveFailed: t('saveFailed'),
        }}
      />
      <FeatureSwitch
        form={form}
        field="dshProgressNarration"
        title={t('progressNarration')}
        description={t('progressNarrationDescription')}
        saveFailed={t('saveFailed')}
        defaultValue={true}
      />
    </div>
  )
}

export interface PermissionMemorySettings {
  rememberPermissionPreset: boolean
}

/** Persist the opt-in to the existing execution configuration owner. */
export function PermissionMemoryPreference({
  form,
  t,
}: PropsLocale<'settings.oplSuiteFeatures'> & { form: ConfigForm<PermissionMemorySettings> }) {
  return (
    <>
      <FeatureSwitch
        form={form}
        field="rememberPermissionPreset"
        title={t('remember')}
        description={t('rememberDescription')}
        saveFailed={t('saveFailed')}
      />
    </>
  )
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'settings.oplSuiteFeatures': SuiteFeatureLocaleKey
  }
}
