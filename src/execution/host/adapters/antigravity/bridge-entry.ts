/** Standalone process entry for the official Antigravity ACP transport. */
import { runAntigravityBridge } from './bridge.ts'

try {
  await runAntigravityBridge()
} finally {
  // Stdio can keep the process alive even after the bridge removes its listeners.
  process.stdin.destroy()
}
