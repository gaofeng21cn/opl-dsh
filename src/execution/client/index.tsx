import type { ReactNode } from 'react'
import { installEffortDirectories } from './official-effort-directory.ts'
import {
  AntigravityAccountCard,
  antigravityAccountZh,
  antigravityAccountEn,
} from './AntigravityAccountCard.tsx'
import {
  minimaxAccountZh,
  minimaxAccountEn,
  MINIMAX_ACCOUNT_NAMESPACE,
  type MiniMaxAccountLocaleKey,
} from './minimax-account-locales.ts'
import { MiniMaxAccountGate, type MiniMaxIntegrationSettings } from './MiniMaxIntegration.tsx'
import { QueueStatus } from './QueueStatus.tsx'
import { installHarnessContextMeter } from './HarnessContextMeter.tsx'
import {
  PermissionMemoryPreference,
  SUITE_FEATURE_NAMESPACE,
  type PermissionMemorySettings,
} from '../../shared/client/FeaturePreferences.tsx'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  SETTINGS_NAVIGATION_NS,
  SETTINGS_ORDER,
  settingsNavigationEn,
  settingsNavigationZh,
} from '../../shared/client/settings-navigation.ts'
import { installGoogleAccountChoices } from './google-account-choices.ts'
import type { Context } from '@deepseek-ai/cordis'
import { watchStopEditSession } from './stop-edit-session-watch.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { PendingCombination } from './pending-combination.ts'
import {
  CombinationSelect,
  OfficialCombinationOption,
  OfficialCombinationPane,
} from './CombinationSelect.tsx'
import { ExecutionSettings } from './ExecutionSettings.tsx'
import {
  EXECUTION_SETTINGS_NAMESPACE,
  executionSettingsEn,
  executionSettingsZh,
} from './execution-settings-locales.ts'
import { HarnessToolRow } from './HarnessToolRow.tsx'
import { LiveTranscriptRow } from './LiveTranscriptRow.tsx'
import { liveTranscriptDefinition, LIVE_TRANSCRIPT_KIND } from './live-transcript.ts'
import { DeliverAssetsRow } from './DeliverAssetsRow.tsx'
import { deliverAssetsDefinition, DELIVER_ASSETS_KIND } from './deliver-assets.ts'
import { MessageEditControl } from './MessageEditControl.tsx'
import { MessageEditSession, type EditSelection } from './message-edit-session.ts'
import { installMessageEditUserRows } from './MessageEditUserRow.tsx'
import {
  installMessageEditViews,
  installMessageEditNavigation,
  messageEditDefinition,
} from './message-edit-view.ts'
import { allowProjectlessSessions, markProjectlessSession } from './fresh-session.ts'
import {
  installProjectlessOfficialComposer,
  installProjectlessWorkspaceChoice,
  PROJECTLESS_COMPOSER_NAMESPACE,
  projectlessComposerZh,
  projectlessComposerEn,
  installProjectlessUngroupedPlus,
} from './ProjectlessOfficialComposer.tsx'
import { HARNESS_TRANSCRIPT_TOOL } from '../contracts/tool-display.ts'
import { remoteCall } from '../../shared/client/remote-call.ts'
import { createExecutionLabelStore } from './execution-label-store.ts'
import { OfficialModelLabel } from './ModelHarnessLabel.tsx'

export interface ClientConfig {
  renderCollaboration?: () => ReactNode
  openExecutionSettings?: () => void
}

export const inject = [
  'slots',
  'locale',
  'sessions',
  'uiConversation',
  'uiWorkspace',
  'remote.oplExecution',
  'remote.session',
]

/** Runtime view used to bridge the model-menu extension slots across DSH versions. */
type DynamicSlotApi = {
  entries: (key: string) => ReadonlyArray<{
    children?: Readonly<Record<string, unknown>>
    options?: Readonly<{ priority?: number; id?: string; key?: string }>
  }>
  inject: (key: string, callback: () => unknown) => () => void
  register: (options: Record<string, unknown>, component: unknown) => () => void
}

/** Pick an unoccupied priority for a single-occupant slot so optional peers never clash at priority 0. */
export function availableSinglePriority(
  slots: Pick<DynamicSlotApi, 'entries'>,
  name: string,
  preferred: number,
): number {
  const occupied = new Set(slots.entries(name).map((entry) => entry.options?.priority ?? 0))
  let candidate = preferred
  while (occupied.has(candidate)) candidate -= 1
  return candidate
}

/**
 * The alpha model selector owns these child slots. Older DSH releases do not
 * declare them, so the OPL replacement remains active there.
 */
export function hasOfficialModelMenuExtensions(slots: DynamicSlotApi): boolean {
  return slots
    .entries('conversation.input.model')
    .some(
      (entry) =>
        entry.children?.['conversation.input.model.options'] !== undefined &&
        entry.children?.['conversation.input.model.pane'] !== undefined,
    )
}

/**
 * The official durable model selection of one Session.
 *
 * The Host folds `model/selection` and `request/header` events into this
 * projection and pushes every finished value over the Session control stream,
 * so reading it here — rather than polling the OPL RPC — is what keeps the
 * composer current when an external writer changes the model. A Session
 * without a live binding has no face yet; the projection arrives with it.
 */
function modelSelectionFace(ctx: Context, sessionId: string) {
  const binding = ctx.sessions.binding(sessionId as SessionId)
  if (!binding) return undefined
  return binding.session.projections.faceOf('modelSelection') as {
    getSnapshot: () => ModelSelectionProjection | undefined
    subscribe: (listener: () => void) => () => void
  }
}
/**
 * 订阅官方会话控制流，作为入口刷新信号。
 *
 * 控制流是官方公开的每会话推送面：会话新建、消息提交与回退都会推进它。订阅它而不是
 * 定时轮询，既能在新会话首轮之后更新按钮，也不会在用户什么都没做时空转。
 */
function sessionChanges(ctx: Context, sessionId: string, listener: () => void): () => void {
  const binding = ctx.sessions.binding(sessionId as SessionId)
  if (!binding) return () => {}
  const off = watchStopEditSession(binding.session, listener, binding.eventSource)
  const offModel = modelSelectionFace(ctx, sessionId)?.subscribe(listener)
  return () => {
    off()
    offModel?.()
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'settings.minimaxAccount': MiniMaxAccountLocaleKey
  }
}
export function apply(ctx: Context, config: ClientConfig = {}): void {
  ctx.effect(() =>
    ctx.locale.register(SETTINGS_NAVIGATION_NS, {
      zh: settingsNavigationZh,
      en: settingsNavigationEn,
    }),
  )
  ctx.effect(() =>
    ctx.locale.register(MINIMAX_ACCOUNT_NAMESPACE, { zh: minimaxAccountZh, en: minimaxAccountEn }),
  )
  ctx.effect(() =>
    ctx.locale.register(PROJECTLESS_COMPOSER_NAMESPACE, {
      zh: projectlessComposerZh,
      en: projectlessComposerEn,
    }),
  )
  ctx.effect(() =>
    ctx.locale.register(EXECUTION_SETTINGS_NAMESPACE, {
      zh: executionSettingsZh,
      en: executionSettingsEn,
    }),
  )
  const composerText = ctx.locale.bind(PROJECTLESS_COMPOSER_NAMESPACE)
  const pendingCombination = new PendingCombination()
  const executionRemote = remoteCall(ctx.remote.oplExecution)
  const changes = new EventTarget()
  const labelStore = createExecutionLabelStore({
    call: executionRemote,
    selectionSource: (id) => modelSelectionFace(ctx, id),
    changes,
  })
  ctx.effect(() => () => labelStore.dispose())
  const call: typeof executionRemote = async (method, ...args) => {
    const result = await executionRemote(method, ...args)
    if (
      (method === 'select-combination' || method === 'select-model-harness') &&
      args[0] &&
      'sessionId' in args[0]
    ) {
      const targetSessionId = String(args[0].sessionId)
      changes.dispatchEvent(new Event(targetSessionId))
      labelStore.invalidate(targetSessionId, {
        catalogChanged: method === 'select-model-harness',
      })
    } else if (
      method === 'save-catalog' ||
      method === 'remove-combination' ||
      method === 'harness-update' ||
      method === 'engine-updates-install'
    ) {
      labelStore.invalidate(undefined, { catalogChanged: true })
    }
    return result
  }
  ctx.inject(['modelDirectories'], (scope) => {
    const owner = scope.get('modelDirectories') as unknown as Parameters<
      typeof installEffortDirectories
    >[0]
    if (owner && typeof owner.directoryFor === 'function') {
      scope.effect(() => {
        const restoreEfforts = installEffortDirectories(owner, call, changes, pendingCombination)
        const restoreGoogleChoices = installGoogleAccountChoices(owner)
        return () => {
          restoreGoogleChoices()
          restoreEfforts()
        }
      })
    }
  })
  ctx.inject(['configForms'], (settings) => {
    const executionForm = settings.configForms.get<
      PermissionMemorySettings & MiniMaxIntegrationSettings
    >('opl-suite')
    const minimaxT = ctx.locale.bind(MINIMAX_ACCOUNT_NAMESPACE)
    ctx.slots.inject('settings.models.footer', () =>
      ctx.slots.register({ name: 'settings.models.footer', id: 'opl-minimax-account' }, () => (
        <MiniMaxAccountGate form={executionForm} call={call} t={minimaxT} />
      )),
    )
    settings.slots.inject('settings.general.item', () =>
      settings.slots.register(
        {
          name: 'settings.general.item',
          id: 'opl-remember-permission-preset',
          order: 36,
          locale: SUITE_FEATURE_NAMESPACE,
          inject: () => ({ form: executionForm }),
        },
        PermissionMemoryPreference,
      ),
    )
    const executionT = ctx.locale.bind(EXECUTION_SETTINGS_NAMESPACE)
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'opl-execution',
          order: SETTINGS_ORDER['opl-execution'],
          label: () => ctx.locale.bind(SETTINGS_NAVIGATION_NS)('opl-execution'),
          inject: () => ({
            call,
            minimax: { form: executionForm, t: minimaxT },
            t: executionT,
            ...(config.renderCollaboration ? { collaboration: config.renderCollaboration() } : {}),
          }),
        },
        ExecutionSettings,
      ),
    )
  })
  const workspace = ctx.uiWorkspace
  const sessions = ctx.sessions
  ctx.effect(() =>
    allowProjectlessSessions(workspace, async () => {
      // Reserve the projectless path in the OPL Host, then let the official
      // Session Controller create/adopt the exact identity and publish it to
      // the navigator before the Workspace service retains it.
      const result = await call('projectless-session')
      const sessionId = await sessions.create({
        sessionId: result.sessionId as SessionId,
        cwd: result.cwd,
      })
      markProjectlessSession(sessionId)
      return sessionId
    }),
  )
  ctx.effect(() => installMessageEditViews(ctx.uiConversation.views))
  ctx.effect(() => installMessageEditNavigation(ctx))
  ctx.effect(() => ctx.uiConversation.events.register(messageEditDefinition))
  const editors = new Map<
    string,
    { selection: () => EditSelection | undefined; accepted: () => void }
  >()
  const messageEdits = new Map<string, MessageEditSession>()
  const messageEditFor = (sessionId: string) => {
    const current = messageEdits.get(sessionId)
    if (current) return current
    const created = new MessageEditSession(sessionId, call)
    messageEdits.set(sessionId, created)
    editors.set(sessionId, {
      selection: () => created.getSnapshot().selection,
      accepted: () => created.accepted(),
    })
    return created
  }
  const remote = ctx.remote.session
  ctx.effect(() => {
    let owner: object | null = remote
    while (owner && !Object.getOwnPropertyDescriptor(owner, 'prompt'))
      owner = Object.getPrototypeOf(owner) as object | null
    if (!owner) throw Error('Official Session prompt Remote is unavailable')
    const previous = Object.getOwnPropertyDescriptor(owner, 'prompt')!
    const wrapped = function (this: typeof remote) {
      const original = previous.get
        ? (previous.get.call(this) as typeof remote.prompt)
        : (previous.value as typeof remote.prompt)
      const route: typeof remote.prompt = async (prompt, signal) => {
        const editor = editors.get(prompt.sessionId)
        const target = editor?.selection()
        if (!target)
          return pendingCombination.send(prompt.sessionId, signal, () => original(prompt, signal))
        if (signal?.aborted) return original(prompt, signal)
        const result = await ctx.remote.oplExecution['message-edit-send']({
          prompt,
          targetSeq: target.seq,
          head: target.head,
        })
        if (result.ok && editors.get(prompt.sessionId) === editor) editor!.accepted()
        return result
      }
      return route
    }
    Object.defineProperty(owner, 'prompt', {
      configurable: true,
      enumerable: previous.enumerable ?? false,
      get: wrapped,
    })
    return () => {
      if (Object.getOwnPropertyDescriptor(owner!, 'prompt')?.get === wrapped)
        Object.defineProperty(owner!, 'prompt', previous)
    }
  })
  const sessionChangesFor = (sessionId: string, listener: () => void) =>
    sessionChanges(ctx, sessionId, listener)
  ctx.effect(() => ctx.uiConversation.events.register(liveTranscriptDefinition))
  ctx.effect(() => ctx.uiConversation.events.register(deliverAssetsDefinition))
  ctx.effect(() =>
    ctx.locale.register('settings.antigravityAccount', {
      zh: antigravityAccountZh,
      en: antigravityAccountEn,
    }),
  )
  const accountT = ctx.locale.bind('settings.antigravityAccount')
  const readAccount = () => call('antigravity-account-status')
  const openAccount = () => call('antigravity-account-login')
  const cancelAccount = () => call('antigravity-account-cancel')
  ctx.slots.inject('settings.models.footer', () =>
    ctx.slots.register({ name: 'settings.models.footer', id: 'opl-antigravity-account' }, () => (
      <AntigravityAccountCard
        read={readAccount}
        login={openAccount}
        cancel={cancelAccount}
        t={accountT}
      />
    )),
  )
  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      { name: 'conversation.chat.node', key: LIVE_TRANSCRIPT_KIND, locale: 'chat' },
      LiveTranscriptRow,
    ),
  )
  ctx.effect(() => installMessageEditUserRows(ctx.slots, messageEditFor))
  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      { name: 'conversation.chat.node', key: DELIVER_ASSETS_KIND, locale: 'chat' },
      DeliverAssetsRow,
    ),
  )
  ctx.slots.inject('tool.call.toolview', () =>
    ctx.slots.register(
      { name: 'tool.call.toolview', key: HARNESS_TRANSCRIPT_TOOL },
      HarnessToolRow,
    ),
  )
  const dynamicSlots = ctx.slots as unknown as DynamicSlotApi
  // The alpha model selector owns the trigger and its official child panes.
  // Keep the legacy replacement only while those declarations are absent.
  ctx.slots.inject('conversation.input.model', () => {
    if (hasOfficialModelMenuExtensions(dynamicSlots)) return () => {}
    return dynamicSlots.register(
      {
        name: 'conversation.input.model',
        priority: -10,
        inject: (sessionId: string) => ({
          call,
          sessionId,
          pendingCombination,
          loadingLabel: composerText('loadingModels'),
          available: ctx.sessions.subagentAddress(sessionId as SessionId) === undefined,
          selectionSource: (id: string) => modelSelectionFace(ctx, id),
        }),
      },
      CombinationSelect,
    )
  })
  // These keys are dynamically bridged so the same source remains loadable by
  // the previous DSH package, which has no corresponding declarations.
  dynamicSlots.inject('conversation.input.model.label', () =>
    dynamicSlots.register(
      {
        name: 'conversation.input.model.label',
        priority: availableSinglePriority(dynamicSlots, 'conversation.input.model.label', -10),
        inject: (sessionId: string) => ({
          sessionId,
          store: labelStore,
          resolveText: (text: unknown) =>
            typeof (ctx.locale as { resolveText?: (value: unknown) => string }).resolveText ===
            'function'
              ? (ctx.locale as { resolveText: (value: unknown) => string }).resolveText(text)
              : typeof text === 'string'
                ? text
                : '',
          notInstalledLabel: (ctx.locale.getSnapshot?.()?.active ?? 'zh')
            .toLowerCase()
            .startsWith('zh')
            ? '未安装'
            : 'Not installed',
        }),
      },
      OfficialModelLabel,
    ),
  )
  dynamicSlots.inject('conversation.input.model.options', () =>
    dynamicSlots.register(
      {
        name: 'conversation.input.model.options',
        id: 'opl-combination',
        order: 100,
        inject: (sessionId: string) => ({
          call,
          sessionId,
          available: ctx.sessions.subagentAddress(sessionId as SessionId) === undefined,
          selectionSource: (id: string) => modelSelectionFace(ctx, id),
        }),
      },
      OfficialCombinationOption,
    ),
  )
  dynamicSlots.inject('conversation.input.model.pane', () =>
    dynamicSlots.register(
      {
        name: 'conversation.input.model.pane',
        key: 'opl-combinations',
        inject: (sessionId: string) => ({
          pendingCombination,
          call,
          sessionId,
          loadingLabel: composerText('loadingModels'),
          selectionSource: (id: string) => modelSelectionFace(ctx, id),
          ...(config.openExecutionSettings ? { openSettings: config.openExecutionSettings } : {}),
        }),
      },
      OfficialCombinationPane,
    ),
  )
  ctx.slots.inject('conversation.input.right', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.right',
        id: 'opl-queue-status',
        inject: (sessionId) => ({ sessionId, call }),
      },
      QueueStatus,
    ),
  )
  // 官方 conversation.input.activity 为单实例插槽（供语音输入等独占工具栏活动使用）；
  // 消息编辑取消与错误提示挂到列表插槽 conversation.input.right，避免冲突并保留官方语音输入。
  ctx.slots.inject('conversation.input.right', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.right',
        id: 'opl-message-edit',
        order: 20,
        inject: (sessionId) => ({
          session: messageEditFor(sessionId),
          sessionId,
          call,
          subscribeSession: sessionChangesFor,
        }),
      },
      MessageEditControl,
    ),
  )
  const slots = ctx.slots
  ctx.slots.inject('conversation.hero.workspace', () =>
    installProjectlessWorkspaceChoice(
      () => slots.entries('conversation.hero.workspace'),
      (listener) => slots.subscribe('conversation.hero.workspace', listener),
      () => workspace.startSession('' as Parameters<typeof workspace.startSession>[0]),
      () => composerText('projectless'),
    ),
  )
  ctx.slots.inject('sidebar.workspaces', () =>
    installProjectlessUngroupedPlus(
      () => slots.entries('sidebar.workspaces'),
      (listener) => slots.subscribe('sidebar.workspaces', listener),
    ),
  )
  ctx.effect(() => {
    const stopComposer = installProjectlessOfficialComposer(
      () => slots.entries('conversation.composer.bar'),
      (listener) => slots.subscribe('conversation.composer.bar', listener),
      () => composerText('restoring'),
    )
    const stopMeter = installHarnessContextMeter({
      entries: () => slots.entries('conversation.composer.bar'),
      subscribe: (listener) => slots.subscribe('conversation.composer.bar', listener),
      contextUsage: (sessionId) => call('context-usage', { sessionId }),
      sessionChanges: sessionChangesFor,
    })
    return () => {
      stopMeter()
      stopComposer()
    }
  })
}
