import type { Context } from '@deepseek-ai/cordis'
import type { AssembleContext, PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { expect, it, vi } from 'vitest'
import { apply, Config } from '../../src/suite/host.ts'

it('adds progress instructions to the native main session even when external execution is off', async () => {
  const section = vi.fn<(value: PromptSection) => void>()
  const ctx = {
    plugin: vi.fn(),
    inject: (services: string[], mount: (child: unknown) => void) => {
      if (services.includes('systemPrompt')) mount({ systemPrompt: { section } })
    },
  } as unknown as Context
  const config = Config({ executionEnabled: false, collaborationEnabled: false })
  expect(config.dshProgressNarration.get()).toBe(true)
  await apply(ctx, config)

  expect(section).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      name: 'opl:progress-updates',
      order: 9500,
      retirement: 'The earlier progress-update instructions no longer apply.',
    }),
  )
  const render = section.mock.calls[0]![0].text as (context: AssembleContext) => string
  expect(render({})).toContain('in the SAME assistant turn')
  expect(render({})).toContain('never end a turn with only a status announcement')
  for (const session of [
    { header: { origin: 'subagent' } },
    { header: { parentSession: 'root' } },
    { meta: { origin: 'subagent' } },
    { meta: { parentSession: 'root' } },
  ])
    expect(render({ session } as AssembleContext)).toBe('')
  const view = vi.fn(() => new Map([['structured_output', {}]]))
  expect(render({ toolSet: { view } } as unknown as AssembleContext)).toBe('')
  config.dshProgressNarration = Config({ dshProgressNarration: false }).dshProgressNarration
  expect(render({})).toBe('')
})
