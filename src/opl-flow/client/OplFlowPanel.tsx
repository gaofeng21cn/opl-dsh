import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  OplFlowActionResult,
  OplFlowApproveRequest,
  OplFlowDashboardEnvelope,
  OplFlowHostNavigationIntent,
  OplFlowSendRequest,
  OplFlowServiceRequest,
  OplFlowTickRequest,
  OplFlowUiResource,
} from '../contracts/index.ts'
import type { OplFlowCall } from './types.ts'
import styles from './OplFlowPanel.module.css'

export const OPL_FLOW_RESOURCE_URI = 'ui://opl-flow/decision-dashboard.html'
export const OPL_FLOW_NAVIGATION_SCHEMA = 'opl_flow_host_navigation_intent.v1'
const MCP_APP_PROTOCOL_VERSION = '2026-01-26'

export interface OplFlowPanelProps {
  call: OplFlowCall
  locale: 'zh' | 'en'
  openSession: (sessionId: string) => void
  startSession: () => void
}

interface LoadedHostState {
  resource: OplFlowUiResource
  initialDashboard: OplFlowDashboardEnvelope
  generation: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function allowedCspDomains(value: unknown): string {
  return (Array.isArray(value) ? value : [])
    .flatMap((item) => {
      if (typeof item !== 'string') return []
      try {
        const url = new URL(item)
        if (
          url.protocol !== 'https:' ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          url.pathname !== '/'
        ) {
          return []
        }
        if (typeof location !== 'undefined' && url.origin === location.origin) return []
        return [url.origin]
      } catch {
        return []
      }
    })
    .join(' ')
}

export function sandboxOplFlowDocument(
  resource: Pick<OplFlowUiResource, 'text' | '_meta'>,
): string {
  const csp = resource._meta?.ui?.csp ?? {}
  const assets = allowedCspDomains(csp.resourceDomains)
  const connections = allowedCspDomains(csp.connectDomains)
  const frames = allowedCspDomains(csp.frameDomains)
  const policy = `default-src 'none'; script-src 'unsafe-inline' ${assets}; style-src 'unsafe-inline' ${assets}; img-src data: blob: ${assets}; media-src data: blob:; font-src data: ${assets}; connect-src ${connections || "'none'"}; frame-src blob: ${frames}; base-uri 'none'; form-action 'none'; object-src 'none'`
  return `<meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', '&quot;')}">${resource.text}`
}

export function summarizeOplFlowDashboard(payload: OplFlowDashboardEnvelope): string {
  if (!payload || payload.state === 'unavailable') {
    return payload?.reason || 'OPL Flow 决策看板当前不可用。'
  }
  const data = payload.data
  const counts = data?.counts
  const svc = data?.service
  const engineState = svc?.running
    ? '后台事件引擎运行中'
    : svc?.installed
      ? '后台事件引擎已安装未启动'
      : '后台事件引擎未启动'
  const instanceLabel = data?.instance_name ? `（${data.instance_name}）` : ''
  const runningSessions = counts?.running_sessions ?? counts?.active_sessions ?? 0
  return `OPL Flow 决策看板${instanceLabel}：${engineState}；需你拍板 ${counts?.needs_action ?? 0}，待批归档 ${counts?.safe_to_archive ?? 0}，进行中 ${counts?.active_objectives ?? 0}，运行中对话 ${runningSessions}（总 ${counts?.active_sessions ?? 0}），外部阻塞 ${counts?.blocked ?? 0}，待排期 ${counts?.backlog ?? 0}，待处理事件 ${counts?.pending_events ?? 0}。`
}

export function formatDashboardToolResult(
  payload: OplFlowDashboardEnvelope,
  focus: Record<string, unknown> = { host_carrier: 'dsh' },
) {
  return {
    content: [{ type: 'text' as const, text: summarizeOplFlowDashboard(payload) }],
    structuredContent: {
      data: payload,
      focus: { ...focus, host_carrier: 'dsh' },
      presentation: { mode: 'mcp-app', resource_uri: OPL_FLOW_RESOURCE_URI },
    },
  }
}

export function parseOplFlowHostNavigationIntent(raw: unknown): OplFlowHostNavigationIntent | null {
  const rec = asRecord(raw)
  if (!rec || rec.schema !== OPL_FLOW_NAVIGATION_SCHEMA) return null
  const mode = rec.jump_mode
  if (mode !== 'native_switch' && mode !== 'launch_new' && mode !== 'external_focus_only') {
    return null
  }
  const strOrNull = (val: unknown) => (typeof val === 'string' && val.trim() ? val.trim() : null)
  return {
    schema: OPL_FLOW_NAVIGATION_SCHEMA,
    jump_mode: mode,
    execution_carrier: strOrNull(rec.execution_carrier),
    bead_id: strOrNull(rec.bead_id),
    session_ref: strOrNull(rec.session_ref),
    session_id: strOrNull(rec.session_id),
    thread_id: strOrNull(rec.thread_id),
    workspace_path: strOrNull(rec.workspace_path),
  }
}

export function executeOplFlowHostNavigation(
  intent: OplFlowHostNavigationIntent,
  actions: { openSession: (sessionId: string) => void; startSession: () => void },
): boolean {
  if (intent.jump_mode === 'native_switch') {
    const targetSession = intent.session_id || intent.thread_id
    if (!targetSession) return false
    actions.openSession(targetSession)
    return true
  }
  if (intent.jump_mode === 'launch_new') {
    actions.startSession()
    return true
  }
  return false
}

export async function dispatchOplFlowMcpToolCall(
  name: string,
  rawArgs: Record<string, unknown> | undefined,
  call: OplFlowCall,
) {
  const args = asRecord(rawArgs) ?? {}
  try {
    if (name === 'open_opl_flow_dashboard') {
      const payload = await call('dashboard')
      return formatDashboardToolResult(payload, args)
    }
    let res: OplFlowActionResult
    if (name === 'opl_flow_send') {
      res = await call('send', args as unknown as OplFlowSendRequest)
    } else if (name === 'opl_flow_approve_archive') {
      res = await call('approve', args as unknown as OplFlowApproveRequest)
    } else if (name === 'opl_flow_router_tick') {
      res = await call('tick', args as unknown as OplFlowTickRequest)
    } else if (name === 'opl_flow_router_service') {
      res = await call('service', args as unknown as OplFlowServiceRequest)
    } else {
      return {
        isError: true,
        structuredContent: {
          error: { code: 'unknown_tool', message: `Unsupported OPL Flow MCP tool: ${name}` },
        },
        content: [{ type: 'text' as const, text: `Unsupported OPL Flow MCP tool: ${name}` }],
      }
    }
    if (res.ok === false) {
      const msg = res.error?.message || res.message || `Action ${name} failed`
      return {
        isError: true,
        structuredContent: res,
        content: [{ type: 'text' as const, text: msg }],
      }
    }
    const innerResult = asRecord(res.result)
    const text = String(innerResult?.message || res.message || '操作已完成。')
    return {
      content: [{ type: 'text' as const, text }],
      structuredContent: res,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      isError: true,
      structuredContent: { error: { code: 'opl_flow_tool_failed', message } },
      content: [{ type: 'text' as const, text: message }],
    }
  }
}

function resolveTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'light'
  const scheme = getComputedStyle(document.documentElement).colorScheme
  if (scheme.includes('dark') && !scheme.includes('light')) return 'dark'
  if (
    document.documentElement.dataset.theme === 'dark' ||
    document.body.hasAttribute('data-ds-dark-theme')
  ) {
    return 'dark'
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function collectHostStyles(): { variables: Record<string, string | undefined> } {
  if (typeof document === 'undefined') return { variables: {} }
  const rootStyle = getComputedStyle(document.documentElement)
  const body = getComputedStyle(document.body)
  const token = (name: string) =>
    body.getPropertyValue(name).trim() || rootStyle.getPropertyValue(name).trim() || undefined
  const contentFontSize =
    token('--opl-content-font-size') ||
    token('--dsh-content-font-size') ||
    token('--dsw-font-s-14-font-size')
  return {
    variables: {
      '--font-sans': body.fontFamily,
      '--font-mono': token('--ds-font-family-code') || 'monospace',
      '--color-background-primary': token('--dsw-alias-bg-base'),
      '--color-background-secondary': token('--dsw-alias-bg-layer-1'),
      '--color-background-tertiary': token('--dsw-alias-bg-module-platform'),
      '--color-text-primary': token('--dsw-alias-label-primary'),
      '--color-text-secondary': token('--dsw-alias-label-secondary'),
      '--color-text-inverse': token('--dsw-alias-label-primary-foreground'),
      '--color-text-info': token('--dsw-alias-state-business-primary'),
      '--color-accent-primary': token('--dsw-alias-state-business-primary'),
      '--color-text-danger': token('--dsw-alias-state-error-primary'),
      '--color-text-warning': token('--dsw-alias-state-warn-label'),
      '--color-text-success': token('--dsw-alias-state-success-primary'),
      '--color-border-primary': token('--dsw-alias-border-l2'),
      '--color-ring-primary': token('--dsw-alias-state-business-primary'),
      '--border-radius-sm': token('--dsw-radius-sm'),
      '--border-radius-md': token('--dsw-radius-md'),
      '--border-radius-lg': token('--dsw-radius-lg'),
      '--font-text-md-size': contentFontSize,
      '--opl-content-font-size': contentFontSize,
      '--font-text-md-line-height': token('--dsw-font-s-14-line-height'),
    },
  }
}

function intentKey(intent: OplFlowHostNavigationIntent): string {
  return [
    intent.jump_mode,
    intent.session_id ?? '',
    intent.thread_id ?? '',
    intent.workspace_path ?? '',
    intent.bead_id ?? '',
  ].join('|')
}

export function OplFlowPanel({
  call,
  locale,
  openSession,
  startSession,
}: OplFlowPanelProps): ReactNode {
  const zh = locale === 'zh'
  const localeTag = zh ? 'zh-CN' : 'en'
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const lastNavRef = useRef<{ key: string; at: number } | null>(null)

  const [loaded, setLoaded] = useState<LoadedHostState | null>(null)
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadCount, setReloadCount] = useState(0)

  const actionsRef = useRef({ call, openSession, startSession, localeTag })
  actionsRef.current = { call, openSession, startSession, localeTag }

  const handleHostNavigation = useCallback((raw: unknown) => {
    const intent = parseOplFlowHostNavigationIntent(raw)
    if (!intent) return
    const key = intentKey(intent)
    const now = Date.now()
    if (lastNavRef.current && lastNavRef.current.key === key && now - lastNavRef.current.at < 400) {
      return
    }
    lastNavRef.current = { key, at: now }
    executeOplFlowHostNavigation(intent, {
      openSession: actionsRef.current.openSession,
      startSession: actionsRef.current.startSession,
    })
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setReady(false)
    setError(null)
    void Promise.all([call('uiResource'), call('dashboard')])
      .then(([resourceEnvelope, initialDashboard]) => {
        if (!active) return
        if (
          !resourceEnvelope?.ok ||
          resourceEnvelope.state !== 'ready' ||
          !resourceEnvelope.data?.text
        ) {
          throw new Error(
            resourceEnvelope?.reason ||
              (zh
                ? '无法加载 OPL Flow 规范决策看板资源，请确认本地 opl-flow 包完整。'
                : 'Unable to load canonical OPL Flow MCP App resource.'),
          )
        }
        setLoaded((prev) => ({
          resource: resourceEnvelope.data!,
          initialDashboard,
          generation: (prev?.generation ?? 0) + 1,
        }))
      })
      .catch((reason) => {
        if (!active) return
        setLoaded(null)
        setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [call, reloadCount, zh])

  useEffect(() => {
    const iframe = frameRef.current
    if (!loaded || !iframe) return
    let disposed = false

    const postToFrame = (message: Record<string, unknown>) => {
      if (disposed || !iframe.contentWindow) return
      iframe.contentWindow.postMessage(message, '*')
    }

    const buildHostContext = () => ({
      theme: resolveTheme(),
      styles: collectHostStyles(),
      locale: actionsRef.current.localeTag,
      displayMode: 'inline',
      availableDisplayModes: ['inline'],
      containerDimensions: {
        width: iframe.clientWidth || 960,
        maxHeight: iframe.clientHeight || 900,
      },
    })

    const onMessage = (event: MessageEvent) => {
      if (disposed || !iframe.contentWindow || event.source !== iframe.contentWindow) return
      const msg = asRecord(event.data)
      if (!msg) return

      if (msg.type === 'opl_flow.host_navigate') {
        handleHostNavigation(msg)
        return
      }
      if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return

      const method = msg.method
      const id = msg.id
      const params = asRecord(msg.params) ?? {}

      if (method === 'ui/initialize' && id !== undefined) {
        const requestedVersion =
          typeof params.protocolVersion === 'string' && params.protocolVersion.trim()
            ? params.protocolVersion.trim()
            : MCP_APP_PROTOCOL_VERSION
        postToFrame({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: requestedVersion,
            hostInfo: { name: 'OPL DSH', version: '1.0.0' },
            hostCapabilities: {
              serverTools: {},
              updateModelContext: { text: {}, structuredContent: {} },
            },
            hostContext: buildHostContext(),
          },
        })
        return
      }

      if (method === 'ui/notifications/initialized') {
        setReady(true)
        postToFrame({
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-input',
          params: { arguments: { host_carrier: 'dsh' } },
        })
        postToFrame({
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-result',
          params: formatDashboardToolResult(loaded.initialDashboard),
        })
        return
      }

      if (method === 'ping' && id !== undefined) {
        postToFrame({ jsonrpc: '2.0', id, result: {} })
        return
      }

      if (method === 'ui/request-display-mode' && id !== undefined) {
        postToFrame({ jsonrpc: '2.0', id, result: { mode: 'inline' } })
        return
      }

      if (method === 'ui/update-model-context' && id !== undefined) {
        const structured = asRecord(params.structuredContent)
        if (structured?.host_navigation_intent) {
          handleHostNavigation(structured.host_navigation_intent)
        }
        postToFrame({ jsonrpc: '2.0', id, result: {} })
        return
      }

      if (method === 'tools/call' && id !== undefined) {
        const toolName = typeof params.name === 'string' ? params.name : ''
        const toolArgs = asRecord(params.arguments) ?? {}
        void dispatchOplFlowMcpToolCall(toolName, toolArgs, actionsRef.current.call).then(
          (result) => {
            postToFrame({ jsonrpc: '2.0', id, result })
          },
        )
      }
    }

    window.addEventListener('message', onMessage)

    const pushHostContext = () => {
      postToFrame({
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: buildHostContext(),
      })
    }

    const darkMedia = window.matchMedia?.('(prefers-color-scheme: dark)')
    darkMedia?.addEventListener?.('change', pushHostContext)

    const appearanceObserver =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(pushHostContext) : null
    if (appearanceObserver) {
      const attrs = {
        attributes: true,
        attributeFilter: [
          'style',
          'class',
          'data-theme',
          'data-font-size',
          'data-ds-theme-source',
          'data-ds-dark-theme',
        ],
      }
      appearanceObserver.observe(document.documentElement, attrs)
      appearanceObserver.observe(document.body, attrs)
    }

    iframe.srcdoc = sandboxOplFlowDocument(loaded.resource)

    return () => {
      disposed = true
      window.removeEventListener('message', onMessage)
      darkMedia?.removeEventListener?.('change', pushHostContext)
      appearanceObserver?.disconnect()
    }
  }, [loaded, handleHostNavigation])

  useEffect(() => {
    const iframe = frameRef.current
    if (!loaded || !iframe?.contentWindow) return
    iframe.contentWindow.postMessage(
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: { locale: localeTag },
      },
      '*',
    )
  }, [loaded, localeTag])

  return (
    <section
      className={styles.hostShell}
      data-testid="opl-flow-dsh-panel"
      aria-label={zh ? 'OPL Flow 总控工作台' : 'OPL Flow Control Tower'}
    >
      {error ? (
        <div className={styles.hostState} role="alert" data-testid="opl-flow-dsh-error">
          <span>{error}</span>
          <Button
            variant="outline"
            type="button"
            onClick={() => setReloadCount((count) => count + 1)}
          >
            {zh ? '重新加载' : 'Reload'}
          </Button>
        </div>
      ) : null}
      {!error && (loading || !ready) ? (
        <p className={styles.hostLoading} role="status" data-testid="opl-flow-dsh-loading">
          {zh
            ? '正在加载 OPL Flow 规范决策看板…'
            : 'Loading canonical OPL Flow decision dashboard…'}
        </p>
      ) : null}
      {loaded ? (
        <iframe
          ref={frameRef}
          className={styles.hostFrame}
          data-testid="opl-flow-mcp-app-frame"
          title={zh ? 'OPL Flow 决策看板' : 'OPL Flow Decision Dashboard'}
          sandbox="allow-scripts allow-downloads"
          referrerPolicy="no-referrer"
        />
      ) : null}
    </section>
  )
}
