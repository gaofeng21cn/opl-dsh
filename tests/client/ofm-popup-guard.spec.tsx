// @vitest-environment jsdom
import type { Context } from '@deepseek-ai/cordis'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import {
  installOfmPopupGuard,
  SkipSuppressedOnboardingStep,
} from '../../src/shared/client/ofm-popup-guard.ts'

const slot = 'settings.onboarding'
const id = 'our-free-model-announcement'
const style = 'style[data-opl-guard="ofm-global-popups"]'
const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  document.body.replaceChildren()
})

it.each(['before', 'after'])(
  'shadows OFM registered %s the guard and restores the entry',
  (when) => {
    const core = new SlotCore()
    core.registerFactory(
      {
        name: 'fixture.root',
        scope: 'root',
        children: { [slot]: { kind: 'list', scope: 'root' } },
      } as never,
      () => null,
    )
    const registerOfm = () => core.register({ name: slot, id } as never, () => null)
    if (when === 'before') registerOfm()
    const dispose = installOfmPopupGuard({
      get: () => ({
        register: core.register.bind(core),
        inject: (_name: string, mount: () => unknown) => mount(),
      }),
    } as unknown as Context)
    cleanups.push(dispose)
    if (when === 'after') registerOfm()
    expect(core.entriesOfSlot(slot)).toMatchObject([
      { component: SkipSuppressedOnboardingStep, options: { id, priority: -100 } },
    ])
    dispose()
    expect(core.entriesOfSlot(slot).map((entry) => entry.options.priority ?? 0)).toEqual([0])
  },
)

it('completes the suppressed step without rendering UI', async () => {
  const complete = vi.fn()
  const container = document.createElement('div')
  const root = createRoot(container)
  cleanups.push(() => act(() => root.unmount()))
  await act(async () => root.render(createElement(SkipSuppressedOnboardingStep, { complete })))
  expect(complete).toHaveBeenCalledOnce()
  expect(container.childNodes).toHaveLength(0)
})

function scrim(kind: 'urgent' | 'announcement' | 'login') {
  const overlay = document.createElement('div')
  overlay.className = 'ofm_scrim'
  if (kind === 'urgent') overlay.dataset.ofmUrgent = 'true'
  const content = document.createElement('div')
  content.className = kind === 'announcement' ? 'ofm_ann' : 'ofm_modal'
  overlay.append(content)
  return overlay
}

it('sweeps global announcements, preserves settings dialogs, and disconnects on disposal', async () => {
  const initial = [scrim('urgent'), scrim('announcement')]
  const local = scrim('announcement')
  const section = document.createElement('section')
  section.append(local)
  const login = scrim('login')
  document.body.append(...initial, section, login)
  const dispose = installOfmPopupGuard({ get: () => undefined } as unknown as Context)
  cleanups.push(dispose)
  expect(initial.every((overlay) => !overlay.isConnected)).toBe(true)
  expect(document.head.querySelector(style)).not.toBeNull()
  const dynamic = [scrim('urgent'), scrim('announcement')]
  document.body.append(...dynamic)
  await vi.waitFor(() => expect(dynamic.every((overlay) => !overlay.isConnected)).toBe(true))
  expect(local.isConnected).toBe(true)
  expect(login.isConnected).toBe(true)

  dispose()
  expect(document.head.querySelector(style)).toBeNull()
  const after = scrim('urgent')
  document.body.append(after)
  await Promise.resolve()
  expect(after.isConnected).toBe(true)
})
