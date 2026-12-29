// ── Claiming the sign-in link schemes ─────────────────────────────────────
// Which app the OS opens for a cratecloud:// link is a machine-wide setting,
// and the last app to claim it wins. Claimed at startup (index.ts), and again
// right before sign-in opens the browser (auth.ts), so the build that started
// a sign-in is the one that gets the answer.

import { app } from 'electron'
import { resolve } from 'path'

export function claimScheme(scheme: string): boolean {
  // Packaged builds, and DeepCrated Dev.app (scripts/dev-app.mjs), whose
  // loader stands in for Electron's default app.
  if (!process.defaultApp) return app.setAsDefaultProtocolClient(scheme)

  // From here on this is a stock Electron binary running the project folder.
  // macOS would record only its bundle ID, com.github.Electron, which every
  // Electron project on the machine shares: the link could then open any of
  // them, as a blank window. Better not to claim it at all.
  if (process.platform === 'darwin') return false

  // Windows and Linux do take a binary and a script to hand the link to.
  if (process.argv.length < 2) return false
  return app.setAsDefaultProtocolClient(scheme, process.execPath, [resolve(process.argv[1])])
}
