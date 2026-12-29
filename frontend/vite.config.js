import fs from 'fs'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const firebaseSwTemplatePath = path.resolve(__dirname, './src/sw/firebase-messaging-sw.js')

function renderFirebaseMessagingSw(mode) {
  const env = loadEnv(mode, __dirname, '')
  const template = fs.readFileSync(firebaseSwTemplatePath, 'utf8')
  const replacements = {
    __VITE_FIREBASE_API_KEY__: env.VITE_FIREBASE_API_KEY || '',
    __VITE_FIREBASE_AUTH_DOMAIN__: env.VITE_FIREBASE_AUTH_DOMAIN || '',
    __VITE_FIREBASE_DATABASE_URL__: env.VITE_FIREBASE_DATABASE_URL || '',
    __VITE_FIREBASE_PROJECT_ID__: env.VITE_FIREBASE_PROJECT_ID || '',
    __VITE_FIREBASE_STORAGE_BUCKET__: env.VITE_FIREBASE_STORAGE_BUCKET || '',
    __VITE_FIREBASE_MESSAGING_SENDER_ID__: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
    __VITE_FIREBASE_APP_ID__: env.VITE_FIREBASE_APP_ID || '',
    __VITE_FIREBASE_MEASUREMENT_ID__: env.VITE_FIREBASE_MEASUREMENT_ID || '',
  }

  return Object.entries(replacements).reduce(
    (output, [token, value]) => output.replaceAll(token, value),
    template,
  )
}

function firebaseMessagingSwPlugin() {
  let mode = 'development'

  return {
    name: 'firebase-messaging-sw',
    configResolved(config) {
      mode = config.mode
    },
    configureServer(server) {
      server.middlewares.use('/firebase-messaging-sw.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        res.end(renderFirebaseMessagingSw(mode))
      })
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'firebase-messaging-sw.js',
        source: renderFirebaseMessagingSw(mode),
      })
    },
  }
}

// Apps that are already open still request the previous build's hashed chunks,
// so builds keep them (emptyOutDir: false) and remove them a week after they
// were replaced.
const ASSET_KEEP_MS = 7 * 24 * 60 * 60 * 1000

function pruneOldAssetsPlugin() {
  let assetsDir = ''
  let listPath = ''

  return {
    name: 'prune-old-assets',
    apply: 'build',
    configResolved(config) {
      const outDir = path.resolve(config.root, config.build.outDir)
      assetsDir = path.join(outDir, config.build.assetsDir)
      listPath = path.join(outDir, 'last-build.json')
    },
    writeBundle(_options, bundle) {
      const current = new Set(Object.keys(bundle).map((file) => path.basename(file)))
      // Without a list from the last build, treat every file as just replaced.
      const previous = fs.existsSync(listPath)
        ? new Set(JSON.parse(fs.readFileSync(listPath, 'utf8')))
        : null
      const now = new Date()

      for (const name of fs.readdirSync(assetsDir)) {
        if (current.has(name)) continue
        const file = path.join(assetsDir, name)
        if (!previous || previous.has(name)) {
          fs.utimesSync(file, now, now)
        } else if (now - fs.statSync(file).mtimeMs > ASSET_KEEP_MS) {
          fs.rmSync(file, { recursive: true, force: true })
        }
      }
      fs.writeFileSync(listPath, JSON.stringify([...current]))
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), firebaseMessagingSwPlugin(), pruneOldAssetsPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@core': path.resolve(__dirname, './src/core'),
      '@shared': path.resolve(__dirname, './src/shared'),
      '@modules': path.resolve(__dirname, './src/modules'),
    },
  },
  build: {
    minify: 'esbuild',
    sourcemap: false,
    emptyOutDir: false,
    // These browsers all support ESM + optional chaining natively, so esbuild
    // stops emitting downlevel helpers for syntax the target already has.
    target: ['es2020', 'chrome87', 'safari14', 'firefox78', 'edge88'],
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Vite's dynamic-import preload helper is pulled in by almost every
          // chunk in the app. Left unassigned, Rollup folds it into whichever
          // vendor chunk it feels like — it was landing inside vendor-jspdf,
          // which made the ENTRY chunk statically import jsPDF + html2canvas +
          // pako (~575 KB) on every single page load, for a PDF export only two
          // admin screens use. Pin the helper to its own chunk so it can never
          // drag a heavy vendor into the critical path again.
          if (id.includes('vite/preload-helper')) return 'vendor-preload'

          if (!id.includes('node_modules')) return

          // React itself changes far less often than app code. Keeping it in
          // its own chunk means a normal deploy only invalidates the app
          // chunks, and returning users keep ~140 KB of React from cache.
          if (
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/react/') ||
            id.includes('node_modules/scheduler/')
          ) {
            return 'vendor-react'
          }
          if (id.includes('react-router')) return 'vendor-router'

          if (
            id.includes('@mui/material') ||
            id.includes('@mui/icons-material') ||
            id.includes('@emotion/react') ||
            id.includes('@emotion/styled')
          ) {
            return 'vendor-mui'
          }

          if (id.includes('framer-motion')) return 'vendor-motion'
          if (id.includes('firebase')) return 'vendor-firebase'
          if (id.includes('recharts') || id.includes('@reduxjs/toolkit') || id.includes('/d3-')) {
            return 'vendor-charts'
          }
          if (id.includes('jspdf') || id.includes('html2canvas')) return 'vendor-jspdf'
          if (id.includes('lottie-web') || id.includes('lottie-react')) return 'vendor-lottie'
          if (id.includes('@react-google-maps') || id.includes('react-google-maps')) return 'vendor-google-maps'
          if (id.includes('date-fns')) return 'vendor-date-fns'
          if (id.includes('lucide-react')) return 'vendor-lucide'
          if (id.includes('socket.io') || id.includes('engine.io')) return 'vendor-socket'
        },
      },
    },
  },
});
