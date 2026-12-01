import { expect, it, vi } from 'vitest'
import {
  allowProjectlessSessions,
  createProjectlessSession,
  isProjectlessSession,
  protectEditBranchesFromNewSession,
} from '../../src/execution/client/fresh-session.ts'
import type { StopEditState } from '../../src/execution/contracts/stop-edit.ts'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'

const workspaceId = 'workspace-1' as Parameters<
  Parameters<typeof protectEditBranchesFromNewSession>[0]['connectWorkspace']
>[0]
const sessionId = (value: string) =>
  value as Awaited<
    ReturnType<Parameters<typeof protectEditBranchesFromNewSession>[0]['connectWorkspace']>
  >

it('uses the official fresh-create path and marks the identity returned by the controller', async () => {
  const create = vi.fn(async (request: { cwd?: string; sessionId?: string }) => {
    if (request.sessionId !== undefined)
      throw Error('reusable identity requires a cold persistence read')
    return sessionId('official-minted-projectless')
  })
  const reserve = vi.fn(async () => ({ cwd: 'C:/isolated/tasks/reserved', sessionId: 'reserved' }))
  const id = await createProjectlessSession({ create }, reserve)
  expect(create).toHaveBeenCalledExactlyOnceWith({ cwd: 'C:/isolated/tasks/reserved' })
  expect(id).toBe('official-minted-projectless')
  expect(isProjectlessSession(id)).toBe(true)
  expect(isProjectlessSession('reserved')).toBe(false)
})

function state(editSourceSessionId?: string): StopEditState {
  return {
    version: 1,
    sessionId: 'blank',
    supported: true,
    busy: false,
    pending: false,
    boundaries: [],
    filesRestored: false,
    ...(editSourceSessionId === undefined ? {} : { editSourceSessionId }),
  }
}

function fixture(read = vi.fn(async () => state())) {
  const original = vi.fn(async () => sessionId('blank'))
  const workspace = { connectWorkspace: original }
  const sessions = { create: vi.fn(async () => sessionId('fresh')) }
  const dispose = protectEditBranchesFromNewSession(workspace, sessions, read)
  return { workspace, sessions, read, original, dispose }
}

it('an empty edit branch starts a separate Session without adopting the branch identity', async () => {
  const f = fixture(vi.fn(async () => state('source')))
  expect(await f.workspace.connectWorkspace(workspaceId)).toBe('fresh')
  expect(f.read).toHaveBeenCalledExactlyOnceWith('blank')
  expect(f.sessions.create).toHaveBeenCalledExactlyOnceWith({ workspaceId })
  f.dispose()
})

it('an ordinary blank Session retains official reuse', async () => {
  const f = fixture()
  expect(await f.workspace.connectWorkspace(workspaceId)).toBe('blank')
  expect(f.sessions.create).not.toHaveBeenCalled()
  f.dispose()
})

it('parallel new-session clicks share one resolution and one fresh creation', async () => {
  const f = fixture(vi.fn(async () => state('source')))
  const first = f.workspace.connectWorkspace(workspaceId)
  const second = f.workspace.connectWorkspace(workspaceId)
  expect(second).toBe(first)
  expect(await first).toBe('fresh')
  expect(f.original).toHaveBeenCalledTimes(1)
  expect(f.sessions.create).toHaveBeenCalledTimes(1)
  f.dispose()
})

it('a failed edit-source read does not navigate to the candidate and a later click can retry', async () => {
  const read = vi.fn(async () => state('source'))
  read.mockRejectedValueOnce(new Error('transport failed'))
  const f = fixture(read)
  await expect(f.workspace.connectWorkspace(workspaceId)).rejects.toThrow('transport failed')
  expect(f.sessions.create).not.toHaveBeenCalled()
  expect(await f.workspace.connectWorkspace(workspaceId)).toBe('fresh')
  f.dispose()
})

it('a result for a different candidate cannot authorize its reuse', async () => {
  const f = fixture(vi.fn(async () => ({ ...state(), sessionId: 'other' })))
  await expect(f.workspace.connectWorkspace(workspaceId)).rejects.toThrow('candidate changed')
  expect(f.sessions.create).not.toHaveBeenCalled()
  f.dispose()
})

it('disposal during the read restores the resolver and prevents fresh creation', async () => {
  let release!: (value: StopEditState) => void
  const pending = new Promise<StopEditState>((resolve) => {
    release = resolve
  })
  const f = fixture(vi.fn(() => pending))
  const result = f.workspace.connectWorkspace(workspaceId)
  await vi.waitFor(() => expect(f.read).toHaveBeenCalled())
  f.dispose()
  release(state('source'))
  await expect(result).rejects.toThrow('no longer available')
  expect(f.sessions.create).not.toHaveBeenCalled()
  expect(f.workspace.connectWorkspace).toBe(f.original)
})

it('a failed fresh creation preserves failure instead of opening the old branch', async () => {
  const f = fixture(vi.fn(async () => state('source')))
  f.sessions.create.mockRejectedValueOnce(new Error('creation refused'))
  await expect(f.workspace.connectWorkspace(workspaceId)).rejects.toThrow('creation refused')
  f.dispose()
})

it('disposal does not overwrite a later service resolver', () => {
  const f = fixture()
  const later = vi.fn(async () => sessionId('later'))
  f.workspace.connectWorkspace = later
  f.dispose()
  expect(f.workspace.connectWorkspace).toBe(later)
})

it.each([undefined, { clearPreviousDraft: false }, { clearPreviousDraft: true }])(
  'creates a projectless session for untargeted navigation with options %j',
  async (options) => {
    const original = vi.fn()
    const openSession = vi.fn()
    const workspace = { startSession: original, openSession } as Pick<
      UiWorkspace,
      'startSession' | 'openSession'
    >
    const createProjectless = vi.fn(async () => sessionId('projectless'))
    const dispose = allowProjectlessSessions(workspace, createProjectless)
    workspace.startSession(undefined, options)
    await vi.waitFor(() => expect(openSession).toHaveBeenCalledExactlyOnceWith('projectless'))
    expect(original).not.toHaveBeenCalled()
    expect(createProjectless).toHaveBeenCalledExactlyOnceWith()
    dispose()
  },
)

it('keeps projectless navigation and leaves explicit targets on the official path', async () => {
  const original = vi.fn()
  const workspace = { startSession: original, openSession: vi.fn() }
  const create = vi.fn(async () => sessionId('new-unattached'))
  const stop = allowProjectlessSessions(workspace, create)
  workspace.startSession()
  await vi.waitFor(() => expect(workspace.openSession).toHaveBeenCalledWith('new-unattached'))
  workspace.startSession('real-workspace')
  workspace.startSession(undefined, { prompt: 'prepared draft' })
  workspace.startSession(undefined, { agentPreset: 'planned-agent' })
  expect(original.mock.calls).toEqual([
    ['real-workspace', undefined],
    [undefined, { prompt: 'prepared draft' }],
    [undefined, { agentPreset: 'planned-agent' }],
  ])
  expect(create).toHaveBeenCalledTimes(1)
  stop()
})

it('creates projectless sessions for the explicit empty workspace key', async () => {
  const original = vi.fn()
  const openSession = vi.fn()
  const workspace = { startSession: original, openSession } as Pick<
    UiWorkspace,
    'startSession' | 'openSession'
  >
  const createProjectless = vi.fn(async () => sessionId('projectless-empty-key'))
  const dispose = allowProjectlessSessions(workspace, createProjectless)
  workspace.startSession('' as Parameters<UiWorkspace['startSession']>[0])
  await vi.waitFor(() =>
    expect(openSession).toHaveBeenCalledExactlyOnceWith('projectless-empty-key'),
  )
  expect(original).not.toHaveBeenCalled()
  dispose()
})

it('keeps the ungrouped plus action projectless when it clears the previous draft', async () => {
  const original = vi.fn()
  const openSession = vi.fn()
  const workspace = { startSession: original, openSession } as Pick<
    UiWorkspace,
    'startSession' | 'openSession'
  >
  const createProjectless = vi.fn(async () => sessionId('ungrouped-plus'))
  const dispose = allowProjectlessSessions(workspace, createProjectless)
  workspace.startSession('' as Parameters<UiWorkspace['startSession']>[0], {
    clearPreviousDraft: true,
  })
  await vi.waitFor(() => expect(openSession).toHaveBeenCalledExactlyOnceWith('ungrouped-plus'))
  expect(createProjectless).toHaveBeenCalledTimes(1)
  expect(original).not.toHaveBeenCalled()
  dispose()
})

it('leaves workspace-targeted new sessions on the official path', () => {
  const original = vi.fn()
  const workspace = { startSession: original, openSession: vi.fn() } as Pick<
    UiWorkspace,
    'startSession' | 'openSession'
  >
  const createProjectless = vi.fn()
  const dispose = allowProjectlessSessions(workspace, createProjectless)
  const workspaceId = 'workspace-1' as Parameters<UiWorkspace['startSession']>[0]
  workspace.startSession(workspaceId)
  expect(original).toHaveBeenCalledExactlyOnceWith(workspaceId, undefined)
  expect(createProjectless).not.toHaveBeenCalled()
  dispose()
})

it('cancels prior workspace navigation and does not let a stale projectless result replace a later choice', async () => {
  let navigation = new AbortController()
  const previous = navigation.signal
  const begin = () => {
    navigation.abort()
    navigation = new AbortController()
    return navigation.signal
  }
  const result = Promise.withResolvers<ReturnType<typeof sessionId>>()
  const create = vi.fn(() => result.promise)
  const workspace = {
    startSession: vi.fn(() => {
      begin()
    }),
    openSession: vi.fn(),
  }
  const dispose = allowProjectlessSessions(workspace, create, begin)
  workspace.startSession('' as never)
  expect(previous.aborted).toBe(true)
  workspace.startSession('' as never)
  expect(create).toHaveBeenCalledTimes(1)
  workspace.startSession(workspaceId as never)
  result.resolve(sessionId('late-projectless'))
  await result.promise
  await Promise.resolve()
  expect(workspace.openSession).not.toHaveBeenCalled()
  dispose()
})

it('routes the official workspace picker through projectless creation and preserves its before-open callback', async () => {
  const originalOpen = vi.fn(async () => {})
  const openSession = vi.fn()
  const workspace = { startSession: vi.fn(), openSession, openWorkspace: originalOpen }
  const beforeOpen = vi.fn()
  const dispose = allowProjectlessSessions(workspace, async () => sessionId('projectless-picker'))
  await workspace.openWorkspace('' as never, beforeOpen)
  expect(beforeOpen).toHaveBeenCalledExactlyOnceWith('projectless-picker')
  expect(openSession).toHaveBeenCalledExactlyOnceWith('projectless-picker')
  expect(beforeOpen.mock.invocationCallOrder[0]).toBeLessThan(
    openSession.mock.invocationCallOrder[0]!,
  )
  await workspace.openWorkspace(workspaceId, beforeOpen)
  expect(originalOpen).toHaveBeenCalledExactlyOnceWith(workspaceId, beforeOpen, undefined)
  dispose()
  expect(workspace.openWorkspace).toBe(originalOpen)
})

it('adopts the latest picker draft when a sidebar action already started projectless creation', async () => {
  const reservation = Promise.withResolvers<ReturnType<typeof sessionId>>()
  const create = vi.fn(() => reservation.promise)
  const workspace = { startSession: vi.fn(), openSession: vi.fn() }
  const dispose = allowProjectlessSessions(workspace, create)
  const firstDraft = vi.fn()
  const latestDraft = vi.fn()

  workspace.startSession('' as never)
  void dispose.openProjectless(firstDraft)
  const pickerNavigation = dispose.openProjectless(latestDraft)
  reservation.resolve(sessionId('shared-projectless'))
  await pickerNavigation

  expect(create).toHaveBeenCalledTimes(1)
  expect(firstDraft).not.toHaveBeenCalled()
  expect(latestDraft).toHaveBeenCalledExactlyOnceWith('shared-projectless')
  expect(workspace.openSession).toHaveBeenCalledExactlyOnceWith('shared-projectless')
  expect(latestDraft.mock.invocationCallOrder[0]).toBeLessThan(
    workspace.openSession.mock.invocationCallOrder[0]!,
  )
  dispose()
})

it('holds the conversation binding through draft adoption and releases it after navigation', async () => {
  const calls: string[] = []
  const workspace = { startSession: vi.fn(), openSession: vi.fn(() => calls.push('open')) }
  const dispose = allowProjectlessSessions(
    workspace,
    async () => sessionId('bound'),
    () => new AbortController().signal,
    () => {
      calls.push('retain')
      return {
        release: () => {
          calls.push('release')
        },
      }
    },
  )
  await dispose.openProjectless(() => {
    calls.push('adopt')
  })
  expect(calls).toEqual(['retain', 'adopt', 'open'])
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(calls).toEqual(['retain', 'adopt', 'open', 'release'])
  calls.length = 0
  await expect(
    dispose.openProjectless(() => {
      throw Error('adoption failed')
    }),
  ).rejects.toThrow('adoption failed')
  expect(calls).toEqual(['retain'])
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(calls).toEqual(['retain', 'release'])
  dispose()
})
