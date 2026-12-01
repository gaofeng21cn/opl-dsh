import { fileURLToPath } from 'node:url'
import { commandLaunch } from '../../harness-registry.ts'

function settingsArgument(command: string, file: string, inline: string): string {
  return process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
    ? fileURLToPath(new URL(`./${file}`, import.meta.url))
    : inline
}

/** Use the official personal-account provider for this invocation only. */
export function googleAccountLaunch(
  command: string,
  prefix: readonly string[] | undefined,
  args: readonly string[],
) {
  const settings = settingsArgument(command, 'google-settings.json', '{"modelProvider":""}')
  return commandLaunch(command, [...(prefix ?? []), '--settings', settings, ...args])
}

/** Use the user's official Antigravity profile with a one-shot Gateway override. */
export function gatewaySettingsArgument(command: string): string {
  return settingsArgument(command, 'gateway-settings.json', '{"modelProvider":"gemini"}')
}
