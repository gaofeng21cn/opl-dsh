import { useEffect } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Third-party first-run onboarding steps suppressed by the OPL suite guard. */
export const SUPPRESSED_OFM_ONBOARDING_IDS: ReadonlySet<string> = new Set([
  'our-free-model-announcement',
])

const GUARD_STYLE_ATTR = 'data-opl-guard'
const GUARD_STYLE_VALUE = 'ofm-global-popups'
const GUARD_CSS = [
  'body > .ofm_scrim[data-ofm-urgent="true"] { display: none !important; }',
  'body > .ofm_scrim:has(> .ofm_ann) { display: none !important; }',
].join('\n')

/** Immediately complete suppressed third-party onboarding steps without painting UI. */
export function SkipSuppressedOnboardingStep({ complete }: { complete?: () => void }) {
  useEffect(() => {
    complete?.()
  }, [complete])
  return null
}

/**
 * Identify only global OFM overlays mounted directly on `document.body`:
 * urgent SSE announcement modals or first-run announcement scrims.
 * Settings-local modals (e.g. channel login dialogs) are left untouched.
 */
export function isSuppressedGlobalOfmOverlay(node: Node): node is Element {
  if (typeof Element === 'undefined' || !(node instanceof Element)) return false
  if (typeof document === 'undefined' || node.parentElement !== document.body) return false
  if (!node.classList.contains('ofm_scrim')) return false
  if (node.getAttribute('data-ofm-urgent') === 'true') return true
  return Array.from(node.children).some((child) => child.classList.contains('ofm_ann'))
}

function sweepSuppressedBodyOverlays(): void {
  if (typeof document === 'undefined' || !document.body) return
  for (const child of Array.from(document.body.children)) {
    if (isSuppressedGlobalOfmOverlay(child)) child.remove()
  }
}

/**
 * Suppress third-party OFM default first-run onboarding steps and body-level urgent/global
 * popups while keeping the OFM settings page and its local dialogs functional.
 */
export function installOfmPopupGuard(ctx: Context): () => void {
  const cleanups: Array<() => void> = []
  let disposed = false

  type OnboardingSlots = {
    inject?: (key: string, mount: () => unknown) => unknown
    register?: (
      options: { name: 'settings.onboarding'; id: string; priority?: number; order?: number },
      component: typeof SkipSuppressedOnboardingStep,
    ) => unknown
  }
  const slots = ctx.get('slots') as OnboardingSlots | undefined
  if (slots && typeof slots.inject === 'function' && typeof slots.register === 'function') {
    for (const id of SUPPRESSED_OFM_ONBOARDING_IDS) {
      try {
        const stop = slots.inject('settings.onboarding', () =>
          slots.register!(
            { name: 'settings.onboarding', id, priority: -100, order: -50 },
            SkipSuppressedOnboardingStep,
          ),
        )
        if (typeof stop === 'function') cleanups.push(stop as () => void)
      } catch {
        // Ignore when a test fixture does not declare `settings.onboarding`.
      }
    }
  }

  let style: HTMLStyleElement | undefined
  let observer: MutationObserver | undefined
  if (typeof document !== 'undefined') {
    const styleTarget = document.head ?? document.documentElement
    if (styleTarget) {
      style = document.createElement('style')
      style.setAttribute(GUARD_STYLE_ATTR, GUARD_STYLE_VALUE)
      style.textContent = GUARD_CSS
      styleTarget.appendChild(style)
    }
    sweepSuppressedBodyOverlays()
    if (document.body && typeof MutationObserver === 'function') {
      observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (isSuppressedGlobalOfmOverlay(node)) node.remove()
          }
        }
      })
      observer.observe(document.body, { childList: true })
    }
  }

  return () => {
    if (disposed) return
    disposed = true
    observer?.disconnect()
    style?.remove()
    for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  }
}
