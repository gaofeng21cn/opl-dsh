import type { Context } from '@deepseek-ai/cordis'
import {
  IconCodeOutlineRegular,
  IconDatabaseOutlineRegular,
  IconGlobeOutlineRegular,
  IconLayersOutlineRegular,
  IconSparkleRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'

/** Distinct official-library artwork for the suite's settings navigation. */
const SECTION_ICONS = {
  models: IconLayersOutlineRegular,
  'opl-gateway': IconGlobeOutlineRegular,
  'opl-execution': IconCodeOutlineRegular,
  'opl-codex': IconUsersOutlineRegular,
  'our-free-model': IconSparkleRegular,
  bili: IconDatabaseOutlineRegular,
} as const

/** Register navigation icons through the official settings slot, with automatic disposal. */
export function installSettingsIcons(ctx: Context): void {
  ctx.slots.inject('settings.section.icon', () => {
    const disposers = Object.entries(SECTION_ICONS).map(([id, Icon]) =>
      ctx.slots.register({ name: 'settings.section.icon', id, priority: 10 }, ({ size }) => (
        <Icon size={size} />
      )),
    )
    return () => {
      for (const dispose of disposers) dispose()
    }
  })
}
