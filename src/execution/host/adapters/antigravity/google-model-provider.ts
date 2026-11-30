import {
  LlmAdapter,
  ReasoningEffortId,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { groupGoogleAccountCatalog } from '../../../../shared/google-account-models.ts'
import { LlmError } from '../../../../shared/llm-error.ts'
import { displayModelName, displayModelSource } from '../../../../shared/models.ts'
import type { AntigravityAccountStatus } from '../../../contracts/antigravity-account.ts'

/** Project the signed-in CLI's model IDs into the official Session selector. */
export class AntigravityGoogleModels extends LlmAdapter {
  constructor(private readonly account: () => AntigravityAccountStatus) {
    super()
  }
  override providerInfo(provider: string) {
    return { id: provider, name: displayModelSource({ provider, model: '' }) }
  }
  override async listModels(provider: string) {
    return this.projectModels(provider, this.account())
  }
  private projectModels(provider: string, state: AntigravityAccountStatus) {
    return state.status === 'ready'
      ? groupGoogleAccountCatalog(state.models, state.labels).map((entry) => ({
          provider,
          id: entry.id,
          name: entry.name,
          ...(entry.isFamily
            ? {
                reasoning: {
                  efforts: entry.efforts.map(({ id, label }) => ({
                    id: ReasoningEffortId(id),
                    name: label,
                  })),
                  defaultEffort: ReasoningEffortId(entry.defaultEffort),
                },
              }
            : {}),
        }))
      : []
  }
  override async resolveModel(provider: string, model: string) {
    const state = this.account()
    const selected = this.projectModels(provider, state).find((item) => item.id === model)
    if (selected) return selected
    if (state.status === 'ready' && state.models.includes(model))
      return {
        provider,
        id: model,
        name: state.labels?.[model] || displayModelName({ provider, model }),
      }
    throw new LlmError(
      'Antigravity 当前账号未提供所选模型，请在模型供应商中刷新账号状态。',
      'UNKNOWN_MODEL',
    )
  }
  override async prepareCall(provider: string, model: string) {
    return {
      model: await this.resolveModel(provider, model),
      stream: (options: GenerateOptions) => this.stream(options),
    }
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    throw new LlmError(
      '请使用 Antigravity CLI 组合运行 Google 账号模型。',
      'ANTIGRAVITY_COMBINATION_REQUIRED',
    )
  }
}
