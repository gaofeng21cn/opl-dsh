/** Background task notices backed by the official Client session-status service. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TaskNotificationController } from './controller.ts'
import { NotificationSection } from './NotificationSection.tsx'
import { zh, en, type NoticeLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'settings.oplNotifications': NoticeLocaleKey
  }
}

export const inject = ['sessions', 'uiSession', 'uiSession.sessionStatus', 'slots', 'locale']

interface SessionRow {
  origin?: unknown
  displayTitle?: unknown
  projections?: { values?: { title?: unknown } }
}

function titleOf(id: SessionId, row: SessionRow | undefined): string {
  if (typeof row?.displayTitle === 'string') return row.displayTitle
  const projected = row?.projections?.values?.title
  return typeof projected === 'string' ? projected : id
}

/** @param ctx - Official Client root. */
export function apply(ctx: Context): void {
  const ns = 'settings.oplNotifications'
  ctx.effect(() => ctx.locale.register(ns, { zh, en }))
  const controller = new TaskNotificationController(
    {
      // Access storage inside the controller's guarded calls, including the property getter.
      storage: {
        getItem: (key) => window.localStorage.getItem(key),
        setItem: (key, value) => window.localStorage.setItem(key, value),
      },
      permission: () =>
        typeof Notification === 'function' ? Notification.permission : 'unsupported',
      requestPermission: () => Notification.requestPermission(),
      foreground: () => document.visibilityState === 'visible' && document.hasFocus(),
      create: (title, options) => new Notification(title, options),
      focus: () => window.focus(),
    },
    ctx.locale.bind(ns),
  )
  const status = ctx.uiSession.sessionStatus
  let previous = status.getSnapshot()
  let wasReady = status.readingReady.getSnapshot()
  let reconnecting = false

  const isSubagent = (id: SessionId, row: SessionRow | undefined): boolean =>
    row?.origin === 'subagent' || ctx.sessions.subagentAddress(id) !== undefined

  const publish = () => {
    const next = status.getSnapshot()
    if (reconnecting) {
      previous = next
      return
    }
    const rows = ctx.sessions.list.getSnapshot().byId
    for (const [id, current] of next) {
      const prior = previous.get(id)
      if (prior?.running !== true || current.running !== false) continue
      const row = rows[id] as SessionRow | undefined
      if (isSubagent(id, row)) continue
      controller.notify(id, titleOf(id, row), current.completionFailed ? 'failed' : 'ended')
    }
    previous = next
  }

  const syncReadiness = () => {
    const ready = status.readingReady.getSnapshot()
    if (wasReady && !ready) reconnecting = true
    else if (!wasReady && ready && reconnecting) {
      reconnecting = false
      previous = status.getSnapshot()
    }
    wasReady = ready
  }

  ctx.effect(() => {
    const disposeStatus = status.subscribe(publish)
    const disposeReady = status.readingReady.subscribe(syncReadiness)
    return () => {
      disposeStatus()
      disposeReady()
      controller.dispose()
    }
  })
  ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register(
      {
        name: 'settings.general.item',
        id: 'opl-notifications',
        order: 50,
        locale: ns,
        inject: () => ({ controller }),
      },
      NotificationSection,
    ),
  )
}
