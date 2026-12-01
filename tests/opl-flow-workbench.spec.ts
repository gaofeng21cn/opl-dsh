// @vitest-environment jsdom
import React, { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { createRoot, type Root } from 'react-dom/client'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement('button', props, children),
}))

import { probeOplFlowControlPlane, readOplFlowUiResource } from '../src/opl-flow/host/probe.ts'
import * as oplFlowClient from '../src/opl-flow/client/index.tsx'
import {
  OPL_FLOW_NAVIGATION_SCHEMA,
  OPL_FLOW_RESOURCE_URI,
  OplFlowPanel,
  dispatchOplFlowMcpToolCall,
  executeOplFlowHostNavigation,
  parseOplFlowHostNavigationIntent,
  sandboxOplFlowDocument,
} from '../src/opl-flow/client/OplFlowPanel.tsx'
import type { OplFlowCall } from '../src/opl-flow/client/types.ts'
import type {
  OplFlowDashboardEnvelope,
  OplFlowUiResourceEnvelope,
} from '../src/opl-flow/contracts/index.ts'

class StubSlots extends Service {
  readonly registered: Array<Record<string, unknown>> = []
  constructor(ctx: Context) {
    super(ctx, 'slots')
  }
  inject(_name: string, factory: () => unknown) {
    return factory()
  }
  register(spec: Record<string, unknown>, _component: unknown) {
    this.registered.push(spec)
    return () => {
      const idx = this.registered.indexOf(spec)
      if (idx >= 0) this.registered.splice(idx, 1)
    }
  }
}

class StubService extends Service {
  constructor(ctx: Context, serviceName: string, methods: object = {}) {
    super(ctx, serviceName)
    Object.assign(this, methods)
  }
}

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()?.()
  }
})

describe('OPL Flow conditional DSH canonical MCP App host', () => {
  it('probeOplFlowControlPlane supports canonical path field and readOplFlowUiResource injects package version', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'opl-flow-dsh-probe-'))
    cleanups.push(() => rmSync(tmp, { recursive: true, force: true }))

    expect((await probeOplFlowControlPlane({ homeDir: tmp })).available).toBe(false)

    const configDir = join(tmp, '.config', 'opl-flow')
    const ledgerDir = join(tmp, 'opl-instance-demo')
    const pkgRoot = join(tmp, 'workspace', 'opl-flow')
    const scriptsDir = join(pkgRoot, 'scripts')
    const dashboardDir = join(pkgRoot, 'decision-dashboard')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(ledgerDir, { recursive: true })
    mkdirSync(scriptsDir, { recursive: true })
    mkdirSync(dashboardDir, { recursive: true })

    writeFileSync(join(configDir, 'instance.json'), '{not-json')
    expect((await probeOplFlowControlPlane({ homeDir: tmp })).available).toBe(false)

    writeFileSync(
      join(configDir, 'instance.json'),
      JSON.stringify({ schema: 'opl_flow_instance_pointer.v1', path: ledgerDir }),
    )
    expect((await probeOplFlowControlPlane({ homeDir: tmp })).available).toBe(false)

    const scriptPath = join(scriptsDir, 'opl_app_contribution.py')
    writeFileSync(scriptPath, '#!/usr/bin/env python3\n')
    writeFileSync(
      join(pkgRoot, 'opl-package.json'),
      JSON.stringify({ identity: { id: 'opl-flow', version: '0.2.5' } }),
    )
    writeFileSync(
      join(dashboardDir, 'index.html'),
      '<!doctype html><html><body><script>const V="__OPL_FLOW_INSTALLED_VERSION__";</script></body></html>',
    )

    const ready = await probeOplFlowControlPlane({ homeDir: tmp })
    expect(ready).toMatchObject({
      available: true,
      instanceName: 'opl-instance-demo',
      scriptPath,
    })

    const uiRes = await readOplFlowUiResource({ homeDir: tmp })
    expect(uiRes.ok).toBe(true)
    expect(uiRes.state).toBe('ready')
    expect(uiRes.data?.uri).toBe(OPL_FLOW_RESOURCE_URI)
    expect(uiRes.data?.mimeType).toBe('text/html;profile=mcp-app')
    expect(uiRes.data?.version).toBe('0.2.5')
    expect(uiRes.data?.text).toContain('"0.2.5"')
    expect(uiRes.data?.text).not.toContain('"__OPL_FLOW_INSTALLED_VERSION__"')
  })

  it('registers zero sidebar/main slots when unavailable and mounts order-34 slots when available', async () => {
    for (const available of [false, true]) {
      const ctx = new Context()
      cleanups.push(() => ctx.fiber.dispose())
      let slots!: StubSlots
      await ctx.plugin({
        name: 'fixture',
        apply(provider: Context) {
          slots = new StubSlots(provider)
          new StubService(provider, 'locale', {
            register: () => () => {},
            bind: () => (key: string) => (key === 'panel' ? 'OPL Flow 总控' : key),
            getSnapshot: () => 'zh-CN',
          })
          new StubService(provider, 'uiWorkspace', {
            openSession: vi.fn(),
            startSession: vi.fn(),
          })
        },
      })

      const call = vi.fn(async (method: string) => {
        if (method === 'availability') return { available }
        throw new Error(`unexpected call ${method}`)
      }) as unknown as OplFlowCall

      await ctx.plugin(oplFlowClient, { call })
      if (!available) {
        expect(slots.registered).toHaveLength(0)
      } else {
        const nav = slots.registered.find(
          (item) => item.name === 'sidebar.panellist' && item.id === 'opl-flow',
        )
        const main = slots.registered.find(
          (item) => item.name === 'main' && item.key === 'opl-flow',
        )
        expect(nav).toMatchObject({ id: 'opl-flow', order: 34 })
        expect((nav?.label as () => string)()).toBe('OPL Flow 总控')
        expect(main).toBeDefined()
        await ctx.fiber.dispose()
        expect(slots.registered).toHaveLength(0)
      }
    }
  })

  it('OplFlowPanel mounts canonical MCP App iframe, completes JSON-RPC handshake, routes tools, and handles host navigation intents', async () => {
    const dashboard: OplFlowDashboardEnvelope = {
      ok: true,
      state: 'ready',
      data: {
        schema: 'opl-flow.decision.v1',
        instance_name: 'demo-host',
        service: { installed: true, running: true, bridge: 'auto' },
        counts: {
          needs_action: 1,
          safe_to_archive: 1,
          active_objectives: 0,
          active_sessions: 1,
          running_sessions: 1,
          blocked: 0,
          backlog: 0,
          pending_events: 0,
        },
        inbox: {
          needs_action: [
            {
              bead_id: 'opl-10',
              title: 'DSH native objective',
              execution_carrier: 'dsh',
              session_id: 'sess-dsh-10',
              jump_mode: 'native_switch',
            },
          ],
          safe_to_archive: [],
          active_objectives: [],
          blocked: [],
          backlog: [],
          pending_events: [],
        },
      },
    }
    const uiResource: OplFlowUiResourceEnvelope = {
      ok: true,
      state: 'ready',
      data: {
        uri: OPL_FLOW_RESOURCE_URI,
        mimeType: 'text/html;profile=mcp-app',
        version: '0.1.98',
        text: '<!doctype html><html><body><div id="app">Canonical Dashboard</div></body></html>',
        _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } } },
      },
    }

    const calls: Array<{ method: string; args: unknown[] }> = []
    const call = vi.fn(async (method: string, ...args: unknown[]) => {
      calls.push({ method, args })
      if (method === 'uiResource') return uiResource
      if (method === 'dashboard') return dashboard
      if (method === 'send' || method === 'approve' || method === 'tick' || method === 'service') {
        return { ok: true, result: { message: `${method} ok` } }
      }
      throw new Error(`unexpected method ${method}`)
    }) as unknown as OplFlowCall

    const openSession = vi.fn()
    const startSession = vi.fn()

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    cleanups.push(async () => {
      await act(async () => root.unmount())
      container.remove()
    })

    await act(async () => {
      root.render(
        React.createElement(OplFlowPanel, {
          call,
          locale: 'zh',
          openSession,
          startSession,
        }),
      )
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    const iframe = container.querySelector(
      '[data-testid="opl-flow-mcp-app-frame"]',
    ) as HTMLIFrameElement | null
    expect(iframe).toBeTruthy()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts allow-downloads')
    expect(iframe?.srcdoc).toContain("default-src 'none'")

    // Intercept postMessage sent back to iframe.
    const sentToIframe: unknown[] = []
    const frameWindow = iframe!.contentWindow!
    vi.spyOn(frameWindow, 'postMessage').mockImplementation((msg: unknown) => {
      sentToIframe.push(msg)
    })

    const sendFromFrame = async (
      data: Record<string, unknown>,
      source: MessageEventSource | null = frameWindow,
    ) => {
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { data, source }))
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    }

    // 1. Handshake ui/initialize -> ui/notifications/initialized -> receives tool-input & tool-result.
    await sendFromFrame({
      jsonrpc: '2.0',
      id: 1,
      method: 'ui/initialize',
      params: {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'opl-flow-decision-dashboard', version: '0.1.98' },
        appCapabilities: {},
      },
    })
    expect(sentToIframe[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'OPL DSH' },
      },
    })

    await sendFromFrame({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} })
    expect(
      sentToIframe.some(
        (m) =>
          (m as { method?: string; params?: { arguments?: { host_carrier?: string } } }).method ===
            'ui/notifications/tool-input' &&
          (m as { params?: { arguments?: { host_carrier?: string } } }).params?.arguments
            ?.host_carrier === 'dsh',
      ),
    ).toBe(true)
    expect(
      sentToIframe.some(
        (m) => (m as { method?: string }).method === 'ui/notifications/tool-result',
      ),
    ).toBe(true)

    // 2. tools/call routes to OplFlowService RPC.
    await sendFromFrame({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'opl_flow_send',
        arguments: { message: 'Ship Wave 2', executor: 'dsh', now: true },
      },
    })
    expect(calls.some((c) => c.method === 'send')).toBe(true)
    expect(sentToIframe.some((m) => (m as { id?: number }).id === 2)).toBe(true)

    // 3. Untrusted source navigation is ignored.
    await sendFromFrame(
      {
        type: 'opl_flow.host_navigate',
        schema: OPL_FLOW_NAVIGATION_SCHEMA,
        jump_mode: 'native_switch',
        session_id: 'spoofed-session',
      },
      null,
    )
    expect(openSession).not.toHaveBeenCalled()

    // 4. Trusted iframe native_switch deduplicates postMessage + updateModelContext pair.
    const nativeIntent = {
      schema: OPL_FLOW_NAVIGATION_SCHEMA,
      jump_mode: 'native_switch',
      execution_carrier: 'dsh',
      bead_id: 'opl-10',
      session_id: 'sess-dsh-10',
    }
    await sendFromFrame({ type: 'opl_flow.host_navigate', ...nativeIntent })
    await sendFromFrame({
      jsonrpc: '2.0',
      id: 3,
      method: 'ui/update-model-context',
      params: { structuredContent: { host_navigation_intent: nativeIntent } },
    })
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(openSession).toHaveBeenCalledWith('sess-dsh-10')

    // 5. launch_new invokes startSession; external_focus_only does not jump.
    await sendFromFrame({
      type: 'opl_flow.host_navigate',
      schema: OPL_FLOW_NAVIGATION_SCHEMA,
      jump_mode: 'launch_new',
      workspace_path: '/tmp/ws-new',
    })
    expect(startSession).toHaveBeenCalledTimes(1)

    await sendFromFrame({
      type: 'opl_flow.host_navigate',
      schema: OPL_FLOW_NAVIGATION_SCHEMA,
      jump_mode: 'external_focus_only',
      session_id: 'codex-thread-99',
    })
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(startSession).toHaveBeenCalledTimes(1)
  })

  it('dispatchOplFlowMcpToolCall and helpers validate schemas and propagate errors cleanly', async () => {
    expect(sandboxOplFlowDocument({ text: '<html></html>' })).toContain("connect-src 'none'")
    expect(
      parseOplFlowHostNavigationIntent({ schema: 'bad', jump_mode: 'native_switch' }),
    ).toBeNull()
    expect(
      executeOplFlowHostNavigation(
        { schema: OPL_FLOW_NAVIGATION_SCHEMA, jump_mode: 'external_focus_only', session_id: 'x' },
        { openSession: vi.fn(), startSession: vi.fn() },
      ),
    ).toBe(false)

    const call = vi.fn(async (method: string) => {
      if (method === 'approve')
        return { ok: false, message: 'Archive approval requires explicit confirmation' }
      return { ok: true, result: { message: 'ok' } }
    }) as unknown as OplFlowCall
    const denied = await dispatchOplFlowMcpToolCall(
      'opl_flow_approve_archive',
      { bead_id: 'opl-1', confirmed: false },
      call,
    )
    expect(denied.isError).toBe(true)
    expect(denied.content[0]?.text).toContain('explicit confirmation')
  })
})
