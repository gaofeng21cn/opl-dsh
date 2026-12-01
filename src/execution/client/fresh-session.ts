/** Keep an empty edit branch out of the official Workspace's reusable-new-session flow. */
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { StopEditState } from '../contracts/stop-edit.ts'

const PROJECTLESS_SESSION_STORAGE = 'opl.projectless-session-ids'
const projectlessSessionIds = new Set<string>()

try {
  const stored = JSON.parse(globalThis.localStorage?.getItem(PROJECTLESS_SESSION_STORAGE) ?? '[]')
  if (Array.isArray(stored)) {
    for (const id of stored) if (typeof id === 'string') projectlessSessionIds.add(id)
  }
} catch {
  // A blocked or malformed browser store only loses the convenience marker.
}

/** Remember a Session created without a Workspace across a Desktop reload. */
export function markProjectlessSession(sessionId: string): void {
  projectlessSessionIds.add(sessionId)
  try {
    globalThis.localStorage?.setItem(
      PROJECTLESS_SESSION_STORAGE,
      JSON.stringify([...projectlessSessionIds]),
    )
  } catch {
    // The live in-memory marker still covers the creation navigation.
  }
}

/** @returns whether this Session was created through the projectless flow. */
export function isProjectlessSession(sessionId: string): boolean {
  return projectlessSessionIds.has(sessionId)
}

type WorkspaceId = Parameters<UiWorkspace['connectWorkspace']>[0]
type SessionId = Awaited<ReturnType<UiWorkspace['connectWorkspace']>>

/** Create a fresh official Session without a reusable-identity persistence probe. */
export async function createProjectlessSession(
  sessions: Pick<ISessions, 'create'>,
  reserve: () => Promise<{ cwd: string }>,
): Promise<SessionId> {
  const { cwd } = await reserve()
  const sessionId = await sessions.create({ cwd })
  markProjectlessSession(sessionId)
  return sessionId
}

/**
 * Guard the public blank-Session resolver without changing direct Session navigation.
 * @param workspace - official Workspace navigation service.
 * @param sessions - official Session creation service.
 * @param read - read the candidate's durable edit source through the OPL Remote.
 * @returns disposer restoring the owned resolver and rejecting pending resolution.
 */
export function protectEditBranchesFromNewSession(
  workspace: Pick<UiWorkspace, 'connectWorkspace'>,
  sessions: Pick<ISessions, 'create'>,
  read: (sessionId: string) => Promise<StopEditState>,
): () => void {
  const original = workspace.connectWorkspace
  const pending = new Map<WorkspaceId, Promise<SessionId>>()
  let disposed = false
  const checkLifetime = () => {
    if (disposed) throw new Error('New Session resolution is no longer available')
  }
  const resolve = async (workspaceId: WorkspaceId): Promise<SessionId> => {
    checkLifetime()
    const candidate = await original.call(workspace, workspaceId)
    checkLifetime()
    const state = await read(candidate)
    checkLifetime()
    if (state.sessionId !== candidate) throw new Error('New Session candidate changed')
    if (state.editSourceSessionId === undefined) return candidate
    // Explicitly omit the candidate identity: create a separate Session and keep its draft intact.
    const fresh = await sessions.create({ workspaceId })
    checkLifetime()
    return fresh
  }
  const guarded = (workspaceId: WorkspaceId): Promise<SessionId> => {
    const existing = pending.get(workspaceId)
    if (existing) return existing
    const attempt = resolve(workspaceId).finally(() => pending.delete(workspaceId))
    pending.set(workspaceId, attempt)
    return attempt
  }
  workspace.connectWorkspace = guarded
  return () => {
    disposed = true
    if (workspace.connectWorkspace === guarded) workspace.connectWorkspace = original
  }
}

/**
 * Provide explicit projectless navigation through the ungrouped Workspace key.
 *
 * Untargeted New Session and the empty Workspace key create an unattached Session
 * through the existing Host owner.
 * @param workspace - official navigation service.
 * @param createProjectless - create and catalogue an unattached ordinary Session.
 * @returns disposer restoring the original start action.
 */
export function allowProjectlessSessions(
  workspace: Pick<UiWorkspace, 'startSession' | 'openSession'> &
    Partial<Pick<UiWorkspace, 'openWorkspace'>>,
  createProjectless: () => Promise<SessionId>,
  beginNavigation: () => AbortSignal = () => new AbortController().signal,
  retain: (id: SessionId) => { release: () => void } = () => ({ release() {} }),
): (() => void) & { openProjectless: (beforeOpen?: (id: SessionId) => void) => Promise<void> } {
  const original = workspace.startSession
  const originalOpen = workspace.openWorkspace
  let disposed = false
  let pending:
    | {
        signal: AbortSignal
        promise: Promise<void>
        beforeOpen: ((id: SessionId) => void) | undefined
      }
    | undefined
  const openProjectless = (beforeOpen?: (id: SessionId) => void): Promise<void> => {
    if (pending && !pending.signal.aborted) {
      pending.beforeOpen = beforeOpen
      return pending.promise
    }
    const signal = beginNavigation()
    const attempt = { signal, promise: Promise.resolve(), beforeOpen }
    pending = attempt
    attempt.promise = createProjectless()
      .then((sessionId) => {
        if (disposed || signal.aborted) return
        const reference = retain(sessionId)
        try {
          attempt.beforeOpen?.(sessionId)
          if (!disposed && !signal.aborted) workspace.openSession(sessionId)
        } finally {
          // The official navigation call installs its main reference
          // synchronously, but the conversation input binding is published on
          // the following client turn. Keep the creation reference alive for
          // that turn; releasing it here can leave the composer in the
          // official "choose a workspace" state even though the new Session
          // is already visible in the sidebar.
          setTimeout(() => reference.release(), 0)
        }
      })
      .finally(() => {
        if (pending === attempt) pending = undefined
      })
    return attempt.promise
  }
  const start: UiWorkspace['startSession'] = (workspaceId, options) => {
    const projectless =
      (workspaceId === '' || workspaceId === undefined) &&
      options?.prompt === undefined &&
      options?.agentPreset === undefined
    if (!projectless) {
      original.call(workspace, workspaceId, options)
      return
    }
    void openProjectless().catch((error) => {
      if (!disposed) console.warn('projectless Session creation failed:', error)
    })
  }
  const open: UiWorkspace['openWorkspace'] = (id, beforeOpen, options) => {
    if (id === '' && options?.agentPreset === undefined) return openProjectless(beforeOpen)
    return originalOpen!.call(workspace, id, beforeOpen, options)
  }
  workspace.startSession = start
  if (originalOpen) workspace.openWorkspace = open
  return Object.assign(
    () => {
      disposed = true
      if (workspace.startSession === start) workspace.startSession = original
      if (originalOpen && workspace.openWorkspace === open) workspace.openWorkspace = originalOpen
    },
    { openProjectless },
  )
}
