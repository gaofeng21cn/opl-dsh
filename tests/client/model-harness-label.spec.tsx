import { createTestDom } from './dom.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import type { ExecutionCall } from '../../src/shared/client/remote-call.ts'
import type { ExecutionCatalog } from '../../src/execution/contracts/catalog.ts'

const dom = createTestDom()
const { act } = React
const { createRoot } = await import('react-dom/client')
const { createExecutionLabelStore, resolveModelHarnessBadge } =
  await import('../../src/execution/client/execution-label-store.ts')
const { OfficialModelLabel } = await import('../../src/execution/client/ModelHarnessLabel.tsx')

const GEMINI = { provider: 'opl-gateway', model: 'gemini::gemini-4-carbon' }
const GPT = { provider: 'opl-gateway', model: 'codex::gpt-6.2' }
const DEEPSEEK = { provider: 'opl-gateway', model: 'deepseek-flash' }

function sampleCatalog(): ExecutionCatalog {
  return {
    version: 2,
    models: [
      { ref: GEMINI, name: 'Gemini 4 Carbon', source: 'OPL Gateway', available: true },
      { ref: GPT, name: 'GPT-6.2', source: 'OPL Gateway', available: true },
      { ref: DEEPSEEK, name: 'DeepSeek-V4.1-Flash', source: 'OPL Gateway', available: true },
    ],
    harnesses: [
      { id: 'dsh', name: 'DSH', kind: 'dsh' },
      { id: 'codex', name: 'Codex CLI', kind: 'acp', command: 'codex' },
      { id: 'antigravity', name: 'Antigravity CLI', kind: 'acp', command: 'agy' },
      { id: 'pi', name: 'Pi Coding Agent', kind: 'acp', command: 'pi' },
    ],
    combinations: [
      {
        id: 'auto:gemini',
        name: 'Gemini 4 Carbon + Antigravity CLI',
        modelRef: GEMINI,
        harnessRef: 'antigravity',
        permissionPolicy: 'workspace',
        isDefault: true,
        enabled: true,
        generated: true,
      },
      {
        id: 'custom:pi:gemini',
        name: 'Gemini 4 Carbon + Pi Coding Agent',
        modelRef: GEMINI,
        harnessRef: 'pi',
        permissionPolicy: 'full-access',
        isDefault: false,
        enabled: true,
        generated: false,
      },
      {
        id: 'auto:gpt',
        name: 'GPT-6.2 + Codex CLI',
        modelRef: GPT,
        harnessRef: 'codex',
        permissionPolicy: 'workspace',
        isDefault: true,
        enabled: true,
        generated: true,
      },
    ],
    supportedPairings: [
      { modelRef: GEMINI, harnessRefs: ['antigravity', 'pi', 'dsh'] },
      { modelRef: GPT, harnessRefs: ['codex', 'dsh'] },
      { modelRef: DEEPSEEK, harnessRefs: ['dsh'] },
    ],
  }
}

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  while (mounted.length) await mounted.pop()!()
})

describe('OfficialModelLabel & execution label store', () => {
  it('resolves official defaults, active session overrides, custom pairings, and unavailability', () => {
    const catalog = sampleCatalog()

    // Official default Antigravity pairing for OPL Gateway Gemini (also works via sub-provider id)
    expect(
      resolveModelHarnessBadge({
        providerId: 'opl-gateway-gemini',
        modelId: 'gemini-4-carbon',
        selected: false,
        catalog,
        availability: [{ id: 'auto:gemini', available: true }],
        availabilityLoaded: true,
      }),
    ).toMatchObject({
      harnessRef: 'antigravity',
      shortName: 'Antigravity',
      available: true,
      isCustom: false,
    })

    // Selected session uses Pi Coding Agent custom override
    expect(
      resolveModelHarnessBadge({
        providerId: 'opl-gateway',
        modelId: 'gemini::gemini-4-carbon',
        selected: true,
        sessionCombinationId: 'custom:pi:gemini',
        catalog,
        availability: [
          { id: 'auto:gemini', available: true },
          { id: 'custom:pi:gemini', available: true },
        ],
        availabilityLoaded: true,
      }),
    ).toMatchObject({
      harnessRef: 'pi',
      shortName: 'Pi',
      available: true,
      isCustom: true,
    })

    // Official default unavailable when availability says false
    expect(
      resolveModelHarnessBadge({
        providerId: 'opl-gateway',
        modelId: 'codex::gpt-6.2',
        selected: false,
        catalog,
        availability: [{ id: 'auto:gpt', available: false }],
        availabilityLoaded: true,
      }),
    ).toMatchObject({
      harnessRef: 'codex',
      shortName: 'Codex',
      available: false,
      isCustom: false,
    })

    // Fallback to DSH when no external official harness exists
    expect(
      resolveModelHarnessBadge({
        providerId: 'opl-gateway',
        modelId: 'deepseek-flash',
        selected: false,
        catalog,
        availability: [],
        availabilityLoaded: true,
      }),
    ).toMatchObject({
      harnessRef: 'dsh',
      shortName: 'DSH',
      available: true,
      isCustom: false,
    })
  })

  it('deduplicates concurrent catalog reads and refreshes after invalidation', async () => {
    const catalog = sampleCatalog()
    let sessionCombination = 'auto:gemini'
    const calls: string[] = []
    const call = (async (method: string) => {
      calls.push(method)
      if (method === 'catalog') return catalog
      if (method === 'combinations') {
        return [
          { id: 'auto:gemini', available: true },
          { id: 'custom:pi:gemini', available: true },
          { id: 'auto:gpt', available: false },
        ]
      }
      if (method === 'model-selection') {
        return { current: GEMINI, groups: [], combination: sessionCombination }
      }
      throw Error('unexpected rpc ' + method)
    }) as unknown as ExecutionCall

    const changes = new EventTarget()
    const store = createExecutionLabelStore({ call, changes })
    await Promise.all([store.ensureCatalog(), store.ensureCatalog(), store.ensureCatalog()])
    await Promise.all([store.ensureSession('s-1'), store.ensureSession('s-1')])

    expect(calls.filter((m) => m === 'catalog')).toHaveLength(1)
    expect(calls.filter((m) => m === 'combinations')).toHaveLength(1)
    expect(calls.filter((m) => m === 'model-selection')).toHaveLength(1)
    expect(store.getSnapshot().sessions['s-1']?.combination).toBe('auto:gemini')

    sessionCombination = 'custom:pi:gemini'
    store.invalidate('s-1')
    await vi.waitFor(() => {
      expect(store.getSnapshot().sessions['s-1']?.combination).toBe('custom:pi:gemini')
    })
    store.dispose()
  })

  it('renders Harness badges across trigger, menu, and option placements while preserving official badges', async () => {
    const catalog = sampleCatalog()
    const call = (async (method: string) => {
      if (method === 'catalog') return catalog
      if (method === 'combinations') {
        return [
          { id: 'auto:gemini', available: true },
          { id: 'custom:pi:gemini', available: true },
          { id: 'auto:gpt', available: false },
        ]
      }
      if (method === 'model-selection') {
        return { current: GEMINI, groups: [], combination: 'custom:pi:gemini' }
      }
      throw Error('unexpected rpc ' + method)
    }) as unknown as ExecutionCall

    const store = createExecutionLabelStore({ call })
    const container = dom.container()
    const root = createRoot(container as unknown as Element)
    mounted.push(() => act(async () => root.unmount()))

    await act(async () => {
      root.render(
        React.createElement(
          'div',
          null,
          React.createElement(OfficialModelLabel, {
            provider: { id: 'opl-gateway', name: 'OPL Gateway' },
            model: {
              id: 'gemini::gemini-4-carbon',
              name: 'Gemini 4 Carbon',
              badge: { text: 'New', tone: 'info' },
            } as never,
            placement: 'trigger',
            selected: true,
            sessionId: 's-1',
            store,
            resolveText: (text: unknown) => String(text),
            notInstalledLabel: '未安装',
          }),
          React.createElement(OfficialModelLabel, {
            provider: { id: 'opl-gateway', name: 'OPL Gateway' },
            model: { id: 'codex::gpt-6.2', name: 'GPT-6.2' } as never,
            placement: 'option',
            selected: false,
            sessionId: 's-1',
            store,
            notInstalledLabel: '未安装',
          }),
        ),
      )
    })

    await vi.waitFor(() => {
      expect(container.textContent).toContain('Pi')
      expect(container.textContent).toContain('Codex · 未安装')
    })
    expect(container.textContent).toContain('New')
    expect(container.textContent).toContain('Gemini 4 Carbon')
    expect(container.textContent).toContain('GPT-6.2')
    store.dispose()
  })
})
