/** Validate composer registrations against the official single/list slot semantics. */
import * as cordis from '@deepseek-ai/cordis'
import * as ts from 'typescript/unstable/ast'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots/client'
import { withTypeScriptSources } from '../../scripts/lib/typescript-source.mjs'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: () => null,
  IconCheckOutlineRegular: () => null,
  IconChevronDownOutlineRegular: () => null,
  IconChevronRightOutlineRegular: () => null,
  IconCloseOutlineRegular: () => null,
  IconEditOutlineRegular: () => null,
  MenuGroup: () => null,
  MenuSurface: () => null,
  StateDot: () => null,
  Switch: () => null,
  Tooltip: () => null,
}))

const execution = await import('../../src/execution/client/index.tsx')

class StubService extends cordis.Service {
  constructor(ctx: cordis.Context, name: string, members: object = {}) {
    super(ctx, name)
    Object.assign(this, members)
  }
}

const contexts: cordis.Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map((ctx) => ctx.fiber.dispose()))
})

describe('composer slot registrations', () => {
  it('keeps model, editing and queue contributions registered without colliding on activity', () => {
    const path = new URL('../../src/execution/client/index.tsx', import.meta.url)
    withTypeScriptSources([path], (sourceFile) => {
      const source = sourceFile(path)
      const core = new SlotCore()
      core.register(
        {
          name: 'root',
          children: {
            'conversation.input.model': { kind: 'single', scope: 'session' },
            'conversation.input.activity': { kind: 'single', scope: 'session' },
            'conversation.input.right': { kind: 'list', scope: 'session' },
          },
        },
        () => null,
      )
      // Simulate official VoiceInput occupying the single conversation.input.activity slot at priority 0.
      core.register({ name: 'conversation.input.activity' }, () => null)
      // Simulate official ModelSelect declaring child slots inside conversation.input.model.
      core.register(
        {
          name: 'conversation.input.model',
          children: {
            'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
            'conversation.input.model.options': { kind: 'list', scope: 'session' },
            'conversation.input.model.pane': { kind: 'keyed', scope: 'session' },
          },
        },
        () => null,
      )
      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'register' &&
          node.arguments[0] &&
          ts.isObjectLiteralExpression(node.arguments[0])
        ) {
          const fields = node.arguments[0].properties
          const field = (name: string) =>
            fields.find(
              (item): item is ts.PropertyAssignment =>
                ts.isPropertyAssignment(item) && item.name.getText(source) === name,
            )?.initializer
          const name = field('name')
          if (name && ts.isStringLiteral(name) && core.specDynamic(name.text)) {
            const priority = field('priority')
            const id = field('id')
            const key = field('key')
            const numericPriority = priority ? Number(priority.getText(source)) : undefined
            core.register(
              {
                name: name.text,
                ...(id && ts.isStringLiteral(id) ? { id: id.text } : {}),
                ...(key && ts.isStringLiteral(key) ? { key: key.text } : {}),
                ...(priority
                  ? {
                      priority: Number.isFinite(numericPriority)
                        ? numericPriority
                        : execution.availableSinglePriority(core, name.text, -10),
                    }
                  : {}),
              },
              () => null,
            )
          }
        }
        node.forEachChild(visit)
      }
      visit(source)
      expect(core.entries('conversation.input.model')).toHaveLength(2)
      expect(core.entries('conversation.input.activity')).toHaveLength(1)
      expect(core.entries('conversation.input.right').map((entry) => entry.options.id)).toEqual([
        'opl-queue-status',
        'opl-message-edit',
      ])
      expect(core.entries('conversation.input.model.label')).toHaveLength(1)
      expect(core.entries('conversation.input.model.options')).toHaveLength(1)
      expect(core.entries('conversation.input.model.pane')).toHaveLength(1)
    })
  })

  it('mounts cleanly alongside VoiceInput and occupied single label slots at runtime', async () => {
    const core = new SlotCore()
    const rootChildren = {
      'conversation.input.model': { kind: 'single', scope: 'session' },
      'conversation.input.activity': { kind: 'single', scope: 'session' },
      'conversation.input.right': { kind: 'list', scope: 'session' },
      'conversation.composer.bar': { kind: 'single', scope: 'session-maybe' },
      'conversation.hero.workspace': { kind: 'list', scope: 'root' },
      'conversation.chat.node': { kind: 'keyed', scope: 'session' },
      'tool.call.toolview': { kind: 'keyed', scope: 'session' },
      'sidebar.workspaces': { kind: 'list', scope: 'root' },
      'settings.models.footer': { kind: 'list', scope: 'root' },
      'settings.general.item': { kind: 'list', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
    } as const
    core.register({ name: 'root', children: rootChildren }, () => null)

    const OfficialVoiceInput = () => null
    const PlaceholderLabel = () => null
    core.register({ name: 'conversation.input.activity', priority: 0 }, OfficialVoiceInput)
    core.register(
      {
        name: 'conversation.input.model',
        priority: 0,
        children: {
          'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
          'conversation.input.model.options': { kind: 'list', scope: 'session' },
          'conversation.input.model.pane': { kind: 'keyed', scope: 'session' },
        },
      },
      () => null,
    )
    core.register({ name: 'conversation.input.model.label', priority: 0 }, PlaceholderLabel)

    const ctx = new cordis.Context()
    contexts.push(ctx)
    await ctx.plugin({
      name: 'fixture-services',
      apply(provider: cordis.Context) {
        new StubService(provider, 'slots', {
          entries: (key: string) => core.entries(key),
          subscribe: (key: string, fn: () => void) => core.subscribe(key, fn),
          register: (options: Record<string, unknown>, component: unknown) =>
            core.register(options as never, component),
          inject: (key: string, callback: () => unknown) => {
            if (!core.specDynamic(key)) return () => {}
            const dispose = callback()
            return typeof dispose === 'function' ? (dispose as () => void) : () => {}
          },
        })
        new StubService(provider, 'locale', {
          register: () => () => {},
          bind: () => (key: string) => key,
          resolveText: (value: unknown) => (typeof value === 'string' ? value : ''),
          getSnapshot: () => ({ active: 'zh' }),
        })
        new StubService(provider, 'sessions', {
          binding: () => undefined,
          subagentAddress: () => undefined,
          create: vi.fn(async () => 'session-1'),
        })
        new StubService(provider, 'uiConversation', {
          events: { register: () => () => {} },
          views: { entries: () => [], subscribe: () => () => {} },
        })
        new StubService(provider, 'uiWorkspace', {
          startSession: vi.fn(async () => 'session-1'),
          openSession: vi.fn(),
        })
        new StubService(provider, 'layout', { beginNavigation: () => new AbortController().signal })
        new StubService(provider, 'configForms', {
          get: () => ({
            getSnapshot: () => ({ value: {} }),
            subscribe: () => () => {},
            actions: { patch: vi.fn() },
          }),
        })
        new StubService(provider, 'remote', {})
        new StubService(provider, 'remote.oplExecution', {
          'antigravity-account-status': vi.fn(async () => ({
            ok: true,
            value: { signedIn: false },
          })),
        })
        new StubService(provider, 'remote.session', {
          prompt: vi.fn(async () => ({ ok: true, value: {} })),
        })
      },
    })

    let suite!: cordis.Context
    await ctx.plugin({
      name: 'fixture-client',
      inject: [
        'remote',
        'slots',
        'locale',
        'sessions',
        'uiConversation',
        'uiWorkspace',
        'layout',
        'configForms',
        'remote.oplExecution',
        'remote.session',
      ],
      apply(client: cordis.Context) {
        suite = client
      },
    })
    await suite.plugin(execution)

    expect(core.entriesOfSlot('conversation.input.activity').map((e) => e.component)).toEqual([
      OfficialVoiceInput,
    ])
    expect(core.entries('conversation.input.right').map((e) => e.options.id)).toEqual([
      'opl-queue-status',
      'opl-message-edit',
    ])
    const labelEntries = core.entries('conversation.input.model.label')
    expect(labelEntries).toHaveLength(2)
    expect(core.entriesOfSlot('conversation.input.model.label')[0]?.options.priority).toBe(-10)
    expect(core.entries('conversation.input.model.options').map((e) => e.options.id)).toContain(
      'opl-combination',
    )
    expect(core.entries('conversation.input.model.pane').map((e) => e.options.key)).toContain(
      'opl-combinations',
    )
    expect(core.entries('settings.section').map((e) => e.options.id)).toContain('opl-execution')
  })
})
