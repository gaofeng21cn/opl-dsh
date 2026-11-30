import { describe, expect, it, vi } from 'vitest'
import { LlmAdapter, LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { GatewayModelAdapter } from '../../src/gateway/host/model-router.ts'
import { compareGatewayModels, displayModelName } from '../../src/shared/models.ts'
const request: GenerateOptions = {
  provider: 'opl-gateway',
  model: 'deepseek-flash',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
}
class Adapter extends LlmAdapter {
  constructor(
    readonly run: (options: GenerateOptions) => AsyncIterable<StreamChunk>,
    readonly models: string[],
  ) {
    super()
  }
  override async listModels(provider: string) {
    return this.models.map((id) => ({ provider, id, name: id }))
  }
  stream(options: GenerateOptions) {
    return this.run(options)
  }
}
async function collect(adapter: LlmAdapter, options = request) {
  const chunks = []
  for await (const chunk of adapter.stream(options)) chunks.push(chunk)
  return chunks
}
function setup() {
  const deepseek = vi.fn(async function* (): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const codex = vi.fn(async function* (_options: GenerateOptions): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const adapter = new GatewayModelAdapter(
    [
      {
        group: 'deepseek',
        provider: 'opl-gateway',
        adapter: new Adapter(deepseek, ['deepseek-flash']),
        available: async () => true,
      },
      {
        group: 'codex',
        provider: 'opl-gateway-openai',
        adapter: new Adapter(codex, ['deepseek-flash', 'gpt-6-sol']),
        available: async () => true,
      },
    ],
    vi.fn(),
  )
  return { adapter, deepseek, codex }
}
describe('explicit group routing', () => {
  it('keeps the two DeepSeek routes independently selectable', async () => {
    const { adapter, deepseek, codex } = setup()
    expect((await adapter.listModels('opl-gateway')).map((m) => [m.id, m.name])).toEqual([
      ['deepseek-flash', 'DeepSeek V4.1 Flash'],
      ['codex::deepseek-flash', 'DeepSeek V4.1 Flash · OpenAI 协议'],
      ['codex::gpt-6-sol', 'GPT-6 Sol'],
    ])
    await collect(adapter, { ...request, model: 'codex::deepseek-flash' })
    expect(deepseek).not.toHaveBeenCalled()
    expect(codex.mock.calls[0]?.[0]).toMatchObject({
      provider: 'opl-gateway-openai',
      model: 'deepseek-flash',
    })
  })
  it('uses Codex as the GPT primary route', async () => {
    const { adapter, codex } = setup()
    await collect(adapter, { ...request, model: 'codex::gpt-6-sol' })
    expect(codex).toHaveBeenCalledOnce()
  })
  it('publishes high as the Flash default for both protocol channels', async () => {
    const { adapter } = setup()
    vi.spyOn(Adapter.prototype, 'listModels').mockImplementation(async function (provider) {
      return this.models.map((id) => ({
        provider,
        id,
        name: id,
        reasoning: {
          defaultEffort: ReasoningEffortId('max'),
          efforts: ['low', 'high', 'max'].map((id) => ({ id: ReasoningEffortId(id), name: id })),
        },
      }))
    })
    vi.spyOn(Adapter.prototype, 'resolveModel').mockImplementation(async (provider, id) => ({
      provider,
      id,
      name: id,
      reasoning: {
        defaultEffort: ReasoningEffortId('max'),
        efforts: ['low', 'high', 'max'].map((id) => ({ id: ReasoningEffortId(id), name: id })),
      },
    }))
    const listed = await adapter.listModels('opl-gateway')
    for (const id of ['deepseek-flash', 'codex::deepseek-flash']) {
      expect(listed.find((m) => m.id === id)?.reasoning?.defaultEffort).toBe('high')
      expect((await adapter.resolveModel('opl-gateway', id)).reasoning?.defaultEffort).toBe('high')
    }
    vi.restoreAllMocks()
  })
  it('exposes native Harness reasoning choices through the DSH model catalog', async () => {
    const { adapter } = setup()
    const model = await adapter.resolveModel('opl-gateway', 'codex::gpt-6-sol')
    expect(model.reasoning?.efforts.map((item) => item.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    const listed = (await adapter.listModels('opl-gateway')).find(
      (item) => item.id === 'codex::gpt-6-sol',
    )
    expect(listed?.reasoning?.efforts.map((item) => item.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(model.reasoning?.defaultEffort).toBe('medium')
  })
  it.each([
    ['gpt-6-astra', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
    ['gpt-6.1-sol', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
    ['gpt-6-luna', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
    ['claude-opus-5-5', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
    ['claude-fable-5-2', ['low', 'medium', 'high', 'xhigh', 'max'], 'high'],
    ['grok-4.7', ['low', 'medium', 'high', 'xhigh'], 'high'],
  ] as const)('uses the official Harness efforts for %s', async (id, efforts, defaultEffort) => {
    const adapter = new GatewayModelAdapter(
      [
        {
          group: 'codex',
          provider: 'source',
          available: async () => true,
          adapter: new Adapter(
            async function* () {
              yield { type: 'finish', reason: { kind: 'stop' } }
            },
            [id],
          ),
        },
      ],
      vi.fn(),
    )
    const prepared = await adapter.prepareCall('opl-gateway', 'codex::' + id)
    expect(prepared.model.reasoning).toEqual({
      efforts: efforts.map((id) => ({ id, name: id })),
      defaultEffort,
    })
    expect(prepared.model.reasoning?.efforts.some((e) => ['default', 'ultra'].includes(e.id))).toBe(
      false,
    )
  })
  it('keeps unknown models under their own adapter capability', async () => {
    const adapter = new GatewayModelAdapter(
      [
        {
          group: 'codex',
          provider: 'source',
          available: async () => true,
          adapter: new Adapter(async function* () {}, ['future-model']),
        },
      ],
      vi.fn(),
    )
    expect(
      (await adapter.resolveModel('opl-gateway', 'codex::future-model')).reasoning,
    ).toBeUndefined()
  })
  it('does not send an unknown model to an arbitrary group', async () => {
    const { adapter, codex } = setup()
    await expect(collect(adapter, { ...request, model: 'unknown' })).rejects.toMatchObject({
      code: 'UNKNOWN_MODEL',
    })
    expect(codex).not.toHaveBeenCalled()
  })
  it('does not retry failures in another group', async () => {
    const { adapter, deepseek, codex } = setup()
    deepseek.mockImplementation(async function* () {
      throw new LlmError('down', 'SERVER')
    })
    await expect(collect(adapter)).rejects.toMatchObject({ code: 'SERVER' })
    expect(codex).not.toHaveBeenCalled()
  })
  it('filters missing credentials and refuses direct dispatch', async () => {
    const adapter = new GatewayModelAdapter(
      [
        {
          group: 'deepseek',
          provider: 'opl-gateway',
          adapter: new Adapter(
            async function* () {
              throw Error('must not call')
            },
            ['deepseek-flash'],
          ),
          available: async () => false,
        },
      ],
      vi.fn(),
    )
    expect(await adapter.listModels('opl-gateway')).toEqual([])
    await expect(collect(adapter)).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
  })

  it('provides a fallback gateway retry policy with STREAM_CLOSED when routes omit one', async () => {
    const { adapter, codex } = setup()
    const policy = adapter.providerRetryPolicy('opl-gateway')
    expect(policy.mode).toBe('normal')
    expect(policy.retryableCodes).toContain('STREAM_CLOSED')

    codex.mockImplementation(async function* () {
      throw new LlmError('stream closed early', 'STREAM_CLOSED')
    })
    await expect(collect(adapter, { ...request, model: 'codex::gpt-6-sol' })).rejects.toMatchObject(
      {
        code: 'STREAM_CLOSED',
      },
    )
  })
})

describe('canonical presentation and retired model filtering', () => {
  it('orders families, releases, series, and equivalent channel routes', () => {
    const ordered = [
      'deepseek-flash',
      'codex::deepseek-flash',
      'codex::GPT-6.2-sol',
      'codex::gpt-6.2-astra',
      'codex::gpt-6.2-terra',
      'codex::gpt-6.2-luna',
      'codex::gpt-6.1-sol',
      'codex::gpt-6-sol',
      'claude::claude-opus-5-5',
      'aws::claude-opus-5-5',
      'kiro::claude-opus-5-5',
      'claude::claude-opus-5-2',
      'claude::claude-sonnet-5-6',
      'claude::claude-fable-5-2',
      'gemini::gemini-4-neon',
      'gemini::gemini-4-carbon',
      'gemini::gemini-4-hydrogen',
      'gemini::gemini-4-argon',
      'gemini::gemini-3.8-flash',
      'gemini::gemini-3.1-pro',
      'grok::grok-4.7',
      'codex::MiniMax-M3',
      'codex::MiniMax-M3.1-Flash',
    ]
    expect([...ordered].reverse().sort(compareGatewayModels)).toEqual(ordered)
  })

  it('normalizes Gateway MiniMax names and preserves explicit model labels', () => {
    const ref = { provider: 'opl-gateway', model: 'codex::MiniMax-M3.1-Flash' }
    expect(displayModelName(ref, 'MiniMax-M3.1-Flash')).toBe('MiniMax M3.1 Flash')
    expect(displayModelName({ ...ref, model: 'codex::MiniMax-M3' })).toBe('MiniMax M3')
    expect(displayModelName(ref, '自选名称')).toBe('自选名称')
    const deepseek = { ...ref, model: 'codex::deepseek-flash' }
    expect(displayModelName(deepseek, 'DeepSeek-V4.1-Flash')).toBe(
      'DeepSeek V4.1 Flash · OpenAI 协议',
    )
    expect(displayModelName(deepseek, '自选名称')).toBe('自选名称')
  })
  it('normalizes bare catalog ids into canonical display names and preserves custom labels', async () => {
    const adapter = new GatewayModelAdapter(
      [
        {
          group: 'gemini',
          provider: 'opl-gateway-gemini',
          available: async () => true,
          adapter: new Adapter(async function* () {}, [
            'gemini-4-hydrogen',
            'gemini-4-neon',
            'gemini-4-carbon',
          ]),
        },
        {
          group: 'deepseek',
          provider: 'opl-gateway',
          available: async () => true,
          adapter: {
            ...new Adapter(async function* () {}, []),
            listModels: async (provider: string) => [
              { provider, id: 'deepseek-flash', name: '自选名称' },
              { provider, id: 'deepseek-v4-pro', name: 'Retired' },
            ],
          } as unknown as LlmAdapter,
        },
      ],
      vi.fn(),
    )
    const models = await adapter.listModels('opl-gateway')
    expect(models.map((item) => [item.id, item.name])).toEqual([
      ['deepseek-flash', '自选名称'],
      ['gemini::gemini-4-neon', 'Gemini 4 Neon'],
      ['gemini::gemini-4-carbon', 'Gemini 4 Carbon'],
      ['gemini::gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
    ])
  })
})
