import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import type {
  SessionStatus,
  SessionStatusSnapshot,
} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  TaskNotificationController,
  type NotificationEnvironment,
} from '../../src/notifications/client/controller.ts'
import * as notifications from '../../src/notifications/client/index.tsx'
import { apply } from '../../src/notifications/client/index.tsx'
import { zh } from '../../src/notifications/client/locales.ts'

// Desktop owns the store's Zustand/Immer peers. This unit adapter supplies only
// observable snapshots; isolated official Desktop acceptance uses the real store.
vi.mock('@deepseek-ai/dsh-client-store', () => ({
  createSnapshotStore: <T>(initial: T) => {
    let snapshot = initial
    const listeners = new Set<() => void>()
    const set = (value: T) => {
      snapshot = value
      listeners.forEach((listener) => listener())
    }
    return {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      set,
      update: (mutate: (value: T) => void) => {
        const value = structuredClone(snapshot)
        mutate(value)
        set(value)
      },
    }
  },
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: () => null,
  Switch: () => null,
}))

const id = 'notification-test' as SessionId
const second = 'notification-second' as SessionId
const child = 'notification-child' as SessionId
const subagentRef = 'notification-subagent-ref' as SessionId

function environment() {
  let permission: NotificationPermission | 'unsupported' = 'granted'
  let foreground = false
  const values = new Map<string, string>()
  const notices: Array<{ title: string; options: NotificationOptions; notice: Notification }> = []
  const focus = vi.fn()
  const env: NotificationEnvironment = {
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value)
      },
    },
    permission: () => permission,
    requestPermission: vi.fn(async () => {
      permission = 'granted'
      return 'granted' as const
    }),
    foreground: () => foreground,
    create: (title, options) => {
      const notice = {
        close: vi.fn(),
        onshow: null,
        onerror: null,
        onclose: null,
        onclick: null,
      } as unknown as Notification
      notices.push({ title, options, notice })
      return notice
    },
    focus,
  }
  return {
    env,
    notices,
    values,
    focus,
    permission: (value: typeof permission) => {
      permission = value
    },
    foreground: (value: boolean) => {
      foreground = value
    },
  }
}
function fire(notice: Notification, type: 'show' | 'error' | 'click' | 'close') {
  const handler = notice[('on' + type) as 'onshow' | 'onerror' | 'onclick' | 'onclose']
  handler?.call(notice, new Event(type))
}

afterEach(() => vi.unstubAllGlobals())

describe('system notification delivery and settings', () => {
  it('suppresses foreground or disabled tasks without replay and preserves the toggle across mounts', () => {
    const harness = environment()
    const controller = new TaskNotificationController(harness.env, (key) => zh[key])
    harness.foreground(true)
    controller.notify(id, '任务标题', 'ended')
    harness.foreground(false)
    controller.setEnabled(false)
    controller.notify(id, '任务标题', 'failed')
    expect(harness.notices).toHaveLength(0)
    const restored = new TaskNotificationController(harness.env, (key) => zh[key])
    expect(restored.state.getSnapshot().enabled).toBe(false)
    restored.setEnabled(true)
    restored.notify(id, '任务标题', 'ended')
    expect(harness.notices.map((entry) => entry.title)).toEqual(['任务已结束'])
  })
  it('sends only a bounded catalog title, focuses on click, and detaches callbacks on disposal', () => {
    const harness = environment()
    const controller = new TaskNotificationController(harness.env, (key) => zh[key])
    controller.notify(id, '\n' + '文'.repeat(150) + '\u0000', 'failed')
    const { options, notice } = harness.notices[0]!
    expect(options).toEqual({ body: '文'.repeat(120), tag: 'opl-task:notification-test' })
    fire(notice, 'show')
    expect(controller.state.getSnapshot().status).toBe('sent')
    fire(notice, 'click')
    expect(harness.focus).toHaveBeenCalledOnce()
    expect(notice.close).toHaveBeenCalledOnce()
    controller.dispose()
    expect(notice.onclick).toBeNull()
    controller.notify(id, 'after unload', 'ended')
    expect(harness.notices).toHaveLength(1)
  })
  it('requests permission only for an explicit test, reports denial and rejects late permission results after unload', async () => {
    const harness = environment()
    harness.permission('default')
    const controller = new TaskNotificationController(harness.env, (key) => zh[key])
    controller.notify(id, 'task', 'ended')
    expect(harness.env.requestPermission).not.toHaveBeenCalled()
    await controller.test()
    expect(harness.env.requestPermission).toHaveBeenCalledOnce()
    expect(harness.notices[0]!.title).toBe('OPL DSH 通知测试')
    harness.permission('denied')
    await controller.test()
    expect(controller.state.getSnapshot().status).toBe('denied')
    expect(harness.notices).toHaveLength(1)
    harness.permission('default')
    harness.env.requestPermission = async () => {
      controller.dispose()
      return 'granted'
    }
    await controller.test()
    expect(harness.notices).toHaveLength(1)
  })
  it('reports storage and native delivery failures without displaying thrown environment data', () => {
    const harness = environment()
    harness.env.storage.setItem = () => {
      throw Error('private environment data')
    }
    const controller = new TaskNotificationController(harness.env, (key) => zh[key])
    controller.setEnabled(false)
    expect(controller.state.getSnapshot()).toMatchObject({ enabled: false, savingFailed: true })
    controller.setEnabled(true)
    controller.notify(id, 'task', 'ended')
    fire(harness.notices[0]!.notice, 'error')
    expect(controller.state.getSnapshot().status).toBe('failure')
    harness.env.create = () => {
      throw Error('private environment data')
    }
    controller.notify(id, 'task', 'ended')
    expect(controller.state.getSnapshot().status).toBe('failure')
  })
})

function makeStatus(overrides: Partial<SessionStatus> = {}): SessionStatus {
  return {
    running: false,
    pendingInteraction: undefined,
    completionUnread: false,
    completionFailed: false,
    ...overrides,
  }
}

async function mountNotifications(
  options: {
    initialStatuses?: Array<readonly [SessionId, SessionStatus]>
    initialReady?: boolean
    rows?: Record<
      string,
      { displayTitle?: string; projections?: { values?: { title?: string } }; origin?: string }
    >
    subagentIds?: readonly SessionId[]
  } = {},
) {
  const harness = environment()
  class BrowserNotification {
    static permission = 'granted'
    constructor(title: string, opts: NotificationOptions) {
      return harness.env.create(title, opts)
    }
  }
  vi.stubGlobal('Notification', BrowserNotification)
  vi.stubGlobal('window', { localStorage: harness.env.storage, focus: harness.focus })
  vi.stubGlobal('document', { visibilityState: 'hidden', hasFocus: () => false })

  let statusSnapshot: SessionStatusSnapshot = new Map(options.initialStatuses ?? [])
  const statusListeners = new Set<() => void>()
  let readySnapshot = options.initialReady ?? true
  const readyListeners = new Set<() => void>()
  const rows = options.rows ?? {}
  const subagentSet = new Set(options.subagentIds ?? [])
  const slotCleanups: Array<() => void> = []

  const root = new Context()
  class StubService extends Service {
    constructor(ctx: Context, name: string, methods: object) {
      super(ctx, name)
      Object.assign(this, methods)
    }
  }
  await root.plugin({
    name: 'notification-test-services',
    apply(provider: Context) {
      new StubService(provider, 'sessions', {
        list: { getSnapshot: () => ({ byId: rows }) },
        subagentAddress: (sessionId: SessionId) =>
          subagentSet.has(sessionId) ? { parentSessionId: id } : undefined,
      })
      new StubService(provider, 'uiSession', {})
      new StubService(provider, 'uiSession.sessionStatus', {
        getSnapshot: () => statusSnapshot,
        subscribe: (listener: () => void) => {
          statusListeners.add(listener)
          return () => statusListeners.delete(listener)
        },
        readingReady: {
          getSnapshot: () => readySnapshot,
          subscribe: (listener: () => void) => {
            readyListeners.add(listener)
            return () => readyListeners.delete(listener)
          },
        },
      })
      new StubService(provider, 'locale', {
        register: () => () => {},
        bind: () => (key: keyof typeof zh) => zh[key],
      })
      new StubService(provider, 'slots', {
        inject: (_seat: string, install: () => () => void) => {
          slotCleanups.push(install())
        },
        register: () => () => {},
      })
    },
  })
  await root.plugin(notifications)

  const publishStatuses = (entries: Array<readonly [SessionId, SessionStatus]>) => {
    statusSnapshot = new Map(entries)
    for (const listener of [...statusListeners]) listener()
  }
  const setReady = (ready: boolean) => {
    readySnapshot = ready
    for (const listener of [...readyListeners]) listener()
  }

  return {
    harness,
    rows,
    statusListeners,
    readyListeners,
    publishStatuses,
    setReady,
    dispose: async () => {
      await root.fiber.dispose()
      slotCleanups.reverse().forEach((fn) => fn())
    },
  }
}

describe('official uiSession.sessionStatus integration', () => {
  it('requires uiSession.sessionStatus via Cordis inject before reading it', async () => {
    const root = new Context()
    await root.plugin({
      name: 'missing-session-status',
      apply(provider: Context) {
        provider.provide('sessions', {
          list: { getSnapshot: () => ({ byId: {} }) },
          subagentAddress: () => undefined,
        })
        provider.provide('uiSession', {})
        provider.provide('locale', {
          register: () => () => {},
          bind: () => (k: keyof typeof zh) => zh[k],
        })
        provider.provide('slots', { inject: () => {}, register: () => () => {} })
      },
    })
    expect(notifications.inject).toContain('uiSession.sessionStatus')
    let mounted = false
    await root.plugin({
      name: 'probe',
      inject: notifications.inject,
      apply() {
        mounted = true
      },
    })
    expect(mounted).toBe(false)
    expect(() => apply({ uiSession: {} } as unknown as Context)).toThrow()
    await root.fiber.dispose()
  })

  it('arms active tasks on mount, notifies ended and failed completions, ignores idle/unread baselines, manual unread marks, and internal subagents', async () => {
    const mounted = await mountNotifications({
      initialReady: false,
      initialStatuses: [
        [id, makeStatus({ running: true })],
        [second, makeStatus({ running: false, completionUnread: true })],
      ],
      rows: {
        [id]: { displayTitle: 'M3.1 实际任务' },
        [second]: { projections: { values: { title: '投影标题会话' } } },
        [child]: { displayTitle: '内部子任务', origin: 'subagent' },
        [subagentRef]: { displayTitle: '引用子任务' },
      },
      subagentIds: [subagentRef],
    })
    try {
      // Async reading baseline arrives: must NOT trigger notifications on idle/unread sessions.
      mounted.publishStatuses([
        [id, makeStatus({ running: true })],
        [second, makeStatus({ running: false, completionUnread: true })],
      ])
      mounted.setReady(true)
      expect(mounted.harness.notices).toHaveLength(0)

      mounted.publishStatuses([
        [id, makeStatus({ running: true })],
        [second, makeStatus({ running: false, completionUnread: true })],
        [child, makeStatus({ running: true })],
        [subagentRef, makeStatus({ running: true })],
      ])
      expect(mounted.harness.notices).toHaveLength(0)

      // Active-on-mount session completes, while internal subagents also finish silently.
      mounted.publishStatuses([
        [id, makeStatus({ running: false, completionUnread: true })],
        [second, makeStatus({ running: false, completionUnread: true })],
        [child, makeStatus({ running: false, completionUnread: true })],
        [subagentRef, makeStatus({ running: false, completionUnread: true })],
      ])
      expect(
        mounted.harness.notices.map(({ title, options }) => ({ title, body: options.body })),
      ).toEqual([{ title: '任务已结束', body: 'M3.1 实际任务' }])

      // Consecutive runs on already-unread sessions notify each completion and failure.
      mounted.publishStatuses([
        [id, makeStatus({ running: true, completionUnread: true })],
        [second, makeStatus({ running: true, completionUnread: true })],
      ])
      mounted.publishStatuses([
        [id, makeStatus({ running: false, completionUnread: true, completionFailed: true })],
        [second, makeStatus({ running: false, completionUnread: true })],
      ])
      expect(
        mounted.harness.notices.map(({ title, options }) => ({ title, body: options.body })),
      ).toEqual([
        { title: '任务已结束', body: 'M3.1 实际任务' },
        { title: '任务失败', body: 'M3.1 实际任务' },
        { title: '任务已结束', body: '投影标题会话' },
      ])

      // A subsequent run after a failure must NOT remain muted; it notifies when succeeding.
      mounted.publishStatuses([
        [id, makeStatus({ running: true, completionUnread: true, completionFailed: true })],
      ])
      mounted.publishStatuses([
        [id, makeStatus({ running: false, completionUnread: true, completionFailed: false })],
      ])
      expect(
        mounted.harness.notices.map(({ title, options }) => ({ title, body: options.body })),
      ).toEqual([
        { title: '任务已结束', body: 'M3.1 实际任务' },
        { title: '任务失败', body: 'M3.1 实际任务' },
        { title: '任务已结束', body: '投影标题会话' },
        { title: '任务已结束', body: 'M3.1 实际任务' },
      ])
    } finally {
      await mounted.dispose()
    }
    expect(mounted.statusListeners.size).toBe(0)
    expect(mounted.readyListeners.size).toBe(0)
  })

  it('fences completions that occurred while disconnected and keeps still-running tasks armed after reconnect', async () => {
    const mounted = await mountNotifications({
      initialReady: true,
      initialStatuses: [
        [id, makeStatus({ running: true })],
        [second, makeStatus({ running: true })],
      ],
      rows: {
        [id]: { displayTitle: '断线期间已结束任务' },
        [second]: { displayTitle: '重连后仍在运行任务' },
      },
    })
    try {
      mounted.setReady(false)
      mounted.publishStatuses([
        [id, makeStatus({ running: false, completionUnread: true })],
        [second, makeStatus({ running: true })],
      ])
      mounted.setReady(true)
      expect(mounted.harness.notices).toHaveLength(0)

      mounted.publishStatuses([
        [id, makeStatus({ running: false, completionUnread: true })],
        [second, makeStatus({ running: false, completionUnread: true })],
      ])
      expect(
        mounted.harness.notices.map(({ title, options }) => ({ title, body: options.body })),
      ).toEqual([{ title: '任务已结束', body: '重连后仍在运行任务' }])
    } finally {
      await mounted.dispose()
    }
  })

  it('ignores manual unread flips on idle sessions and falls back to session id when no title exists', async () => {
    const mounted = await mountNotifications({
      initialReady: true,
      initialStatuses: [[id, makeStatus({ running: false, completionUnread: false })]],
      rows: {},
    })
    try {
      mounted.publishStatuses([[id, makeStatus({ running: false, completionUnread: true })]])
      expect(mounted.harness.notices).toHaveLength(0)

      mounted.publishStatuses([[id, makeStatus({ running: true })]])
      mounted.publishStatuses([[id, makeStatus({ running: false, completionUnread: true })]])
      expect(
        mounted.harness.notices.map(({ title, options }) => ({ title, body: options.body })),
      ).toEqual([{ title: '任务已结束', body: id }])
    } finally {
      await mounted.dispose()
    }
  })
})
