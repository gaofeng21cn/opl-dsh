import { useEffect, useState } from 'react'
import {
  IconCheckOutlineRegular,
  IconChevronRightOutlineRegular,
  MenuGroup,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopSessionDiscoveryResult, DesktopSessionSummary } from '../contracts/views.ts'
import type { ExecutionCall as Call } from '../../shared/client/remote-call.ts'
import css from './CombinationSelect.module.css'

function formatSessionTimestamp(value: string | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  const pad = (num: number) => String(num).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Lightweight on-demand picker inside the engine pane to hand off an idle desktop session (WP3). */
export function DesktopSessionResumeGroup({
  sessionId,
  harnessRef,
  harnessName,
  call,
  disabled,
  onBound,
}: {
  sessionId: string
  harnessRef: string
  harnessName: string
  call: Call
  disabled: boolean
  onBound?: () => void
}) {
  const supportedHarness = harnessRef === 'codex' || harnessRef === 'claude'
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [bindingId, setBindingId] = useState<string>()
  const [result, setResult] = useState<DesktopSessionDiscoveryResult>()
  const [error, setError] = useState('')
  const [boundNotice, setBoundNotice] = useState('')
  const [boundSummary, setBoundSummary] = useState<{ sessionId: string; title: string }>()

  useEffect(() => {
    setExpanded(false)
    setLoading(false)
    setBindingId(undefined)
    setResult(undefined)
    setError('')
    setBoundNotice('')
    setBoundSummary(undefined)
  }, [sessionId, harnessRef])

  if (!supportedHarness) return null

  const loadSessions = async () => {
    if (disabled || loading || bindingId !== undefined) return
    setExpanded(true)
    setLoading(true)
    setError('')
    try {
      const next = await call('desktop-sessions', { harnessId: harnessRef, sessionId })
      setResult(next)
      if (next.boundSessionId) {
        const matched = next.sessions.find((item) => item.sessionId === next.boundSessionId)
        setBoundSummary({
          sessionId: next.boundSessionId,
          title: matched?.title ?? next.boundSessionId,
        })
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法读取本机桌面会话')
    } finally {
      setLoading(false)
    }
  }

  const bindSession = async (item: DesktopSessionSummary) => {
    if (disabled || loading || bindingId !== undefined || item.active || result?.canBind === false)
      return
    setBindingId(item.sessionId)
    setError('')
    setBoundNotice('')
    try {
      const bound = await call('bind-desktop-session', {
        sessionId,
        harnessId: harnessRef,
        externalSessionId: item.sessionId,
        title: item.title,
      })
      setBoundSummary({ sessionId: bound.externalSessionId, title: bound.title })
      setResult((previous) =>
        previous ? { ...previous, boundSessionId: bound.externalSessionId } : previous,
      )
      setBoundNotice('已接续，下条消息将继续原上下文')
      onBound?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '接续桌面会话失败')
    } finally {
      setBindingId(undefined)
    }
  }

  return (
    <MenuGroup label="接续桌面会话">
      <div className={css.desktopSessionsBox} data-opl-desktop-sessions-group={harnessRef}>
        {!expanded ? (
          <button
            type="button"
            className={css.cell}
            data-opl-load-desktop-sessions={harnessRef}
            disabled={disabled}
            onClick={() => void loadSessions()}
          >
            <span className={css.cellLabel}>
              {boundSummary ? `已接续：${boundSummary.title}` : `查看本机 ${harnessName} 桌面会话…`}
            </span>
            <span className={css.cellValue}>
              {boundSummary ? boundSummary.sessionId.slice(0, 8) : ''}
            </span>
            <IconChevronRightOutlineRegular className={css.cellChevron} />
          </button>
        ) : (
          <>
            <div className={css.desktopSessionsHeader}>
              <span className={css.paneModelSubtitle}>本机 {harnessName} 桌面会话</span>
              <div className={css.desktopSessionsActions}>
                <button
                  type="button"
                  className={css.rowDefaultAction}
                  data-opl-refresh-desktop-sessions={harnessRef}
                  disabled={disabled || loading || bindingId !== undefined}
                  onClick={() => void loadSessions()}
                >
                  {loading ? '读取中…' : '刷新'}
                </button>
                <button
                  type="button"
                  className={css.rowDefaultAction}
                  disabled={loading || bindingId !== undefined}
                  onClick={() => setExpanded(false)}
                >
                  收起
                </button>
              </div>
            </div>
            {error && (
              <div className={css.error} role="alert" data-opl-desktop-sessions-error={harnessRef}>
                {error}
              </div>
            )}
            {boundNotice && (
              <div
                className={css.hint}
                role="status"
                data-opl-desktop-sessions-bound-notice={harnessRef}
              >
                {boundNotice}
              </div>
            )}
            {result?.canBind === false && result.cannotBindReason && (
              <div className={css.hint} data-opl-desktop-sessions-blocked={harnessRef}>
                {result.cannotBindReason}
              </div>
            )}
            {loading && !result && (
              <div className={css.empty} role="status">
                正在读取桌面会话…
              </div>
            )}
            {result && !result.supported && (
              <div className={css.empty}>{result.unsupportedReason ?? '暂不支持发现桌面会话'}</div>
            )}
            {result && result.supported && result.sessions.length === 0 && (
              <div className={css.empty} data-opl-desktop-sessions-empty={harnessRef}>
                当前项目目录下暂无可接续的桌面会话
              </div>
            )}
            {result && result.supported && result.sessions.length > 0 && (
              <div className={css.desktopSessionsList}>
                {result.sessions.map((item) => {
                  const isBound = result.boundSessionId === item.sessionId
                  const isBlocked = item.active === true || result.canBind === false
                  const formattedTime = formatSessionTimestamp(item.updatedAt)
                  return (
                    <button
                      key={item.sessionId}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isBound}
                      className={`${css.option} ${isBound ? css.selected : ''}`}
                      data-opl-desktop-session-item={item.sessionId}
                      disabled={disabled || bindingId !== undefined || isBlocked}
                      onClick={() => void bindSession(item)}
                    >
                      <span className={css.optionCopy}>
                        <span className={css.optionRow}>
                          <span className={css.modelName}>{item.title}</span>
                          {item.active && <span className={css.badge}>另一端活跃中</span>}
                          {isBound && (
                            <span
                              className={css.badge}
                              data-opl-bound-desktop-session={item.sessionId}
                            >
                              已接续
                            </span>
                          )}
                        </span>
                        <span className={css.desktopSessionMeta}>
                          {item.sessionId.slice(0, 8)}
                          {formattedTime ? ` · ${formattedTime}` : ''}
                        </span>
                      </span>
                      <span className={css.check}>
                        {bindingId === item.sessionId ? (
                          <StateDot state="ongoing" />
                        ) : isBound ? (
                          <IconCheckOutlineRegular />
                        ) : null}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
    </MenuGroup>
  )
}
