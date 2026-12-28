import { execFileSync } from 'child_process'
import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// macOS dev runs DeepCrated Dev.app, a copy of Electron with its own bundle ID,
// because macOS routes cratecloud:// sign-in links by bundle ID and every stock
// Electron.app shares one. See scripts/dev-app.mjs. Set here rather than in the
// npm script so the VS Code debug launch gets it too.
function useDevApp(): void {
  if (process.platform !== 'darwin' || process.env.ELECTRON_EXEC_PATH) return
  process.env.ELECTRON_EXEC_PATH = execFileSync('node', [resolve('scripts/dev-app.mjs')], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  }).trim()
}

export default defineConfig(({ command }) => {
  // 'serve' is `electron-vite dev` only; build and preview are 'build'.
  if (command === 'serve') useDevApp()

  return {
    main: {
      build: {
        rollupOptions: {
          // boot.ts is the entry (still out/main/index.js, which package.json
          // points at). It shows the launch screen, then dynamically imports
          // index.ts — the app and the database — which becomes out/main/app.js.
          input: { index: resolve('src/main/boot.ts') },
          output: {
            // Rollup's default split is the one we need: what boot.ts imports
            // statically (launch screen, deep-link bridge) stays in index.js,
            // and index.ts with everything only it uses — db.ts included —
            // becomes the dynamically loaded chunk. Do not add manualChunks:
            // it pulls shared modules into that chunk and index.js would then
            // require the database up front. Named app.js, flat next to
            // index.js, because code in it resolves paths from __dirname
            // (../preload, ../renderer, the sidecar), which must stay out/main.
            chunkFileNames: (chunk) =>
              chunk.facadeModuleId?.replace(/\\/g, '/').endsWith('/src/main/index.ts')
                ? 'app.js'
                : '[name].js'
          }
        }
      }
    },
    preload: {
      build: {
        rollupOptions: {
          input: {
            index: resolve('src/preload/index.ts'),
            // The launch screen's own preload (src/main/launchScreen.ts).
            splash: resolve('src/preload/splash.ts')
          }
        }
      }
    },
    renderer: {
      resolve: {
        alias: {
          '@renderer': resolve('src/renderer/src')
        }
      },
      plugins: [react(), tailwindcss()]
    }
  }
})
