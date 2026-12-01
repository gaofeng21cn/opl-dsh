import { createTestDom } from './dom.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import type { ReactNode } from 'react'
import type { ExecutionCall } from '../../src/shared/client/remote-call.ts'
import type { HarnessInstallation } from '../../src/contracts/types.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({
    children,
    type = 'button',
    ...props
  }: { children?: ReactNode } & Record<string, unknown>) =>
    React.createElement('button', { ...props, type }, children),
  IconCheckOutlineRegular: () => React.createElement('span', { 'data-icon': 'check' }),
  IconChevronDownOutlineRegular: () => null,
  IconChevronRightOutlineRegular: () => null,
  MenuGroup: ({ label, children }: { label: string; children: ReactNode }) =>
    React.createElement('section', { role: 'group', 'aria-label': label }, label, children),
  StateDot: (props: Record<string, unknown>) =>
    React.createElement('span', { ...props, 'aria-hidden': 'true' }),
  MenuSurface: React.forwardRef(function MenuSurface(
    props: { children?: ReactNode },
    ref: React.ForwardedRef<HTMLDivElement>,
  ) {
    return React.createElement('div', { ...props, ref })
  }),
}))

const dom = createTestDom()
const { act } = React
const { DesktopSessionResumeGroup } =
  await import('../../src/execution/client/DesktopSessionResumeGroup.tsx')
const { HarnessSettings } = await import('../../src/execution/client/HarnessSettings.tsx')
const { defaultExecutionT, executionSettingsEn, executionSettingsZh } =
  await import('../../src/execution/client/execution-settings-locales.ts')
const { createRoot } = await import('react-dom/client')

type ShimNode = {
  nodeName: string
  textContent: string | null
  childNodes: ShimNode[]
  parentNode: ShimNode | null
  disabled?: boolean
  getAttribute?: (name: string) => string | null
  click?: () => boolean
}

function installClickBubbling() {
  const listeners = new WeakMap<object, Map<string, Set<(event: unknown) => void>>>()
  const addListener = function (this: object, type: string, listener: (event: unknown) => void) {
    let byType = listeners.get(this)
    if (!byType) listeners.set(this, (byType = new Map()))
    const set = byType.get(type) ?? new Set()
    set.add(listener)
    byType.set(type, set)
  }
  const proto = Object.getPrototypeOf(dom.document.createElement('div')) as Record<string, unknown>
  const docProto = Object.getPrototypeOf(dom.document) as Record<string, unknown>
  proto['addEventListener'] = addListener
  docProto['addEventListener'] = addListener
  proto['click'] = function () {
    const event = {
      type: 'click',
      target: this,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      timeStamp: 0,
      eventPhase: 2,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    }
    let node = this as { parentNode: object | null } | null
    while (node) {
      for (const listener of [...(listeners.get(node)?.get('click') ?? [])]) listener(event)
      node = node.parentNode
    }
    return true
  }
}

installClickBubbling()

function walk(root: ShimNode): ShimNode[] {
  const result: ShimNode[] = [root]
  for (const child of root.childNodes ?? []) result.push(...walk(child))
  return result
}

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  while (mounted.length) await mounted.pop()!()
})

describe('WP3 DesktopSessionResumeGroup & WP4 i18n transparency', () => {
  it('loads desktop sessions only on demand, blocks active turns, and binds idle sessions', async () => {
    const calls: Array<{ method: string; args: unknown }> = []
    const onBound = vi.fn()
    const call = (async (method: string, args: unknown) => {
      calls.push({ method, args })
      if (method === 'desktop-sessions') {
        return {
          harnessId: 'codex',
          supported: true,
          canBind: true,
          sessions: [
            {
              sessionId: 't-active',
              title: 'Active desktop session',
              updatedAt: '2026-12-01T11:00:00.000Z',
              active: true,
            },
            {
              sessionId: 't-idle-1234',
              title: 'Idle desktop session',
              updatedAt: '2026-12-01T10:00:00.000Z',
            },
          ],
        }
      }
      if (method === 'bind-desktop-session') {
        return {
          sessionId: 's-1',
          harnessId: 'codex',
          combination: 'codex/gpt-5',
          externalSessionId: 't-idle-1234',
          title: 'Idle desktop session',
        }
      }
      throw Error('unexpected rpc ' + method)
    }) as unknown as ExecutionCall

    const container = dom.container() as unknown as ShimNode
    const root = createRoot(container as unknown as Element)
    mounted.push(() => act(async () => root.unmount()))
    await act(async () => {
      root.render(
        React.createElement(DesktopSessionResumeGroup, {
          sessionId: 's-1',
          harnessRef: 'codex',
          harnessName: 'Codex CLI',
          call,
          disabled: false,
          onBound,
        }),
      )
    })

    // Never auto-launches CLI discovery until the user clicks.
    expect(calls).toEqual([])
    const loadBtn = walk(container).find(
      (node) => node.getAttribute?.('data-opl-load-desktop-sessions') === 'codex',
    )!
    expect(loadBtn.textContent).toContain('查看本机 Codex CLI 桌面会话')

    await act(async () => {
      loadBtn.click?.()
    })
    expect(calls).toContainEqual({
      method: 'desktop-sessions',
      args: { harnessId: 'codex', sessionId: 's-1' },
    })

    const activeItem = walk(container).find(
      (node) => node.getAttribute?.('data-opl-desktop-session-item') === 't-active',
    )!
    expect(activeItem.textContent).toContain('另一端活跃中')
    expect(activeItem.getAttribute?.('disabled')).not.toBeNull()
    await act(async () => {
      activeItem.click?.()
    })
    expect(calls.filter((item) => item.method === 'bind-desktop-session')).toHaveLength(0)

    const idleItem = walk(container).find(
      (node) => node.getAttribute?.('data-opl-desktop-session-item') === 't-idle-1234',
    )!
    expect(idleItem.getAttribute?.('disabled')).toBeNull()
    await act(async () => {
      idleItem.click?.()
    })
    expect(calls).toContainEqual({
      method: 'bind-desktop-session',
      args: {
        sessionId: 's-1',
        harnessId: 'codex',
        externalSessionId: 't-idle-1234',
        title: 'Idle desktop session',
      },
    })
    expect(onBound).toHaveBeenCalledOnce()
    expect(
      walk(container).find(
        (node) => node.getAttribute?.('data-opl-desktop-sessions-bound-notice') === 'codex',
      )?.textContent,
    ).toContain('已接续')
  })

  it('surfaces bind errors such as activeWriterConflict without clearing the session list', async () => {
    const call = (async (method: string) => {
      if (method === 'desktop-sessions') {
        return {
          harnessId: 'codex',
          supported: true,
          canBind: true,
          sessions: [{ sessionId: 't-1', title: 'Race turn' }],
        }
      }
      if (method === 'bind-desktop-session') {
        throw Error('目标桌面会话正在另一端活跃执行，已停止接续；请等待另一端完成或停止后再试。')
      }
      throw Error('unexpected rpc ' + method)
    }) as unknown as ExecutionCall

    const container = dom.container() as unknown as ShimNode
    const root = createRoot(container as unknown as Element)
    mounted.push(() => act(async () => root.unmount()))
    await act(async () => {
      root.render(
        React.createElement(DesktopSessionResumeGroup, {
          sessionId: 's-2',
          harnessRef: 'codex',
          harnessName: 'Codex CLI',
          call,
          disabled: false,
        }),
      )
    })

    const loadBtn = walk(container).find(
      (node) => node.getAttribute?.('data-opl-load-desktop-sessions') === 'codex',
    )!
    await act(async () => {
      loadBtn.click?.()
    })
    const item = walk(container).find(
      (node) => node.getAttribute?.('data-opl-desktop-session-item') === 't-1',
    )!
    await act(async () => {
      item.click?.()
    })
    const alert = walk(container).find(
      (node) => node.getAttribute?.('data-opl-desktop-sessions-error') === 'codex',
    )!
    expect(alert.textContent).toContain('目标桌面会话正在另一端活跃执行')
  })

  it('renders HarnessSettings transparency metadata cleanly in both Chinese and English', async () => {
    const installations: HarnessInstallation[] = [
      {
        id: 'antigravity',
        name: 'Antigravity',
        installed: true,
        runnable: true,
        instructions: 'Official Antigravity CLI',
        website: '',
        configSource: '中文旧字段不应出现在英文界面',
        capabilityNotes: '中文旧能力说明不应出现在英文界面',
        workflowInheritance: { kind: 'antigravity-posix', configPath: '~/.gemini' },
      },
      {
        id: 'claude',
        name: 'Claude Code',
        installed: true,
        runnable: true,
        instructions: 'Official Claude Code',
        website: '',
        workflowInheritance: { kind: 'claude', configPath: '/custom/claude' },
      },
    ]
    const call = (async (method: string) => {
      if (method === 'harness-installations') return installations
      if (method === 'engine-updates')
        return { settings: { autoCheck: false, autoInstall: false }, items: [], busy: false }
      throw Error('unexpected rpc ' + method)
    }) as unknown as ExecutionCall

    const makeTranslator =
      (dict: Record<string, string>) => (key: string, params?: Record<string, unknown>) => {
        let text = dict[key] ?? defaultExecutionT(key as never, params)
        if (params) {
          for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, String(v))
        }
        return text
      }

    // English UI must show English localized text without mixed Chinese fallback.
    const enContainer = dom.container() as unknown as ShimNode
    const enRoot = createRoot(enContainer as unknown as Element)
    mounted.push(() => act(async () => enRoot.unmount()))
    await act(async () => {
      enRoot.render(
        React.createElement(HarnessSettings, {
          call,
          t: makeTranslator(executionSettingsEn) as never,
        }),
      )
    })
    const enSource = walk(enContainer).find(
      (node) => node.getAttribute?.('data-opl-harness-config-source') === 'antigravity',
    )!
    const enNotes = walk(enContainer).find(
      (node) => node.getAttribute?.('data-opl-harness-capability-notes') === 'claude',
    )!
    expect(enSource.textContent).toContain('Config source: ~/.gemini')
    expect(enSource.textContent).toContain('shared assets belong in ~/.gemini/config/')
    expect(enSource.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(enNotes.textContent).toContain('OPL Gateway')
    expect(enNotes.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // Chinese UI renders Chinese copy.
    const zhContainer = dom.container() as unknown as ShimNode
    const zhRoot = createRoot(zhContainer as unknown as Element)
    mounted.push(() => act(async () => zhRoot.unmount()))
    await act(async () => {
      zhRoot.render(
        React.createElement(HarnessSettings, {
          call,
          t: makeTranslator(executionSettingsZh) as never,
        }),
      )
    })
    const zhSource = walk(zhContainer).find(
      (node) => node.getAttribute?.('data-opl-harness-config-source') === 'claude',
    )!
    expect(zhSource.textContent).toContain('配置来源：/custom/claude')
  })
})
