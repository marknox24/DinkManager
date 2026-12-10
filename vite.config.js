import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'
import { ALL_UPDATES_COUNT, releaseNotesFromCommits } from './src/utils/releaseNotes.js'

// Build stamp shown at the bottom of the organizer sidebar (see
// src/lib/appVersion.js). Date-based so an organizer can tell at a glance
// whether they're on today's deploy; Manila time regardless of where the
// build runs (Vercel builds in UTC).
const builtAt = new Date()
const parts = Object.fromEntries(
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .formatToParts(builtAt)
    .map((p) => [p.type, p.value]),
)
const APP_VERSION = `${parts.year}.${parts.month}.${parts.day}-${parts.hour}${parts.minute}`
let commit = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || ''
if (!commit) {
  try {
    commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    // No git in the build environment (e.g. a CLI upload): the date alone is the version.
  }
}

// Build-time copy of the public "Recent updates" list, read from the local
// git history. The live list comes from /api/recent-updates; this is what
// shows until that answers, or if it fails. Empty when the build has no git
// history, in which case the page simply waits for the API.
let releaseNotes = []
try {
  const log = execSync('git log -n 100 --format=%H%x1f%cI%x1f%B%x1e', {
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 8 * 1024 * 1024,
  }).toString()
  releaseNotes = releaseNotesFromCommits(
    log
      .split('\x1e')
      .map((entry) => entry.replace(/^\n/, '').split('\x1f'))
      .filter((parts) => parts.length === 3)
      .map(([sha, date, message]) => ({ sha, date, message })),
    ALL_UPDATES_COUNT,
  )
} catch {
  // No git history in this build environment.
}

// Writes dist/version.json, which open tabs poll to learn that a newer build
// is live, independently of the service worker's own update check.
function versionFile() {
  return {
    name: 'dm-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: APP_VERSION, commit, builtAt: builtAt.toISOString() }),
      })
    },
  }
}

// https://vite.dev/config/
// Local development only: Vite doesn't run the Vercel /api functions, so the
// umpire phone's two (notify + manifest) are served here from the same
// files. Production uses Vercel as usual.
const DEV_API = ['notify-umpire', 'umpire-manifest', 'tts']
function devApi() {
  return {
    name: 'dev-api',
    apply: 'serve',
    configureServer(server) {
      Object.assign(process.env, loadEnv('development', process.cwd(), ''))
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://localhost')
        const name = url.pathname.replace(/^\/api\//, '')
        if (!url.pathname.startsWith('/api/') || !DEV_API.includes(name)) return next()
        let raw = ''
        for await (const chunk of req) raw += chunk
        req.query = Object.fromEntries(url.searchParams)
        req.body = raw
        res.status = (code) => ((res.statusCode = code), res)
        res.json = (obj) => (res.setHeader('Content-Type', 'application/json'), res.end(JSON.stringify(obj)))
        res.send = (text) => res.end(text)
        try {
          const mod = await server.ssrLoadModule(`/api/${name}.js`)
          await mod.default(req, res)
        } catch (e) {
          res.statusCode = 500
          res.end(String(e?.message || e))
        }
      })
    },
  }
}

export default defineConfig({
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(APP_VERSION),
    'import.meta.env.VITE_APP_COMMIT': JSON.stringify(commit),
    'import.meta.env.VITE_APP_BUILT_AT': JSON.stringify(builtAt.toISOString()),
    'import.meta.env.VITE_RELEASE_NOTES': JSON.stringify(JSON.stringify(releaseNotes)),
  },
  plugins: [
    react(),
    devApi(),
    tailwindcss(),
    versionFile(),
    // injectManifest (not generateSW): src/sw.js is hand-written specifically
    // so the "never cache Supabase requests" rule is explicit, reviewable
    // code — see that file's own comment for why.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      injectRegister: false,
      manifest: false, // public/manifest.webmanifest is linked directly in index.html
      injectManifest: {
        // Excludes the offline-sync scratchpad/large media from precache —
        // only the app shell needs to be available before the first fetch.
        globPatterns: ['**/*.{js,css,html,svg}'],
        // These chunks are code-split (React.lazy) and only ever reached by
        // a small slice of visitors — admin pages, spreadsheet/PDF export,
        // the marketing landing page. Most visitors at an event are deep-
        // linked straight to a public event/preview/check-in page on mobile
        // data, so proactively downloading ~1MB+ of chunks they'll likely
        // never open, on every first visit, is pure waste. Excluding them
        // from the precache just means they're fetched normally the one
        // time someone actually navigates there.
        globIgnores: ['assets/excel-*.js', 'assets/pdf-*.js', 'assets/html2canvas-*.js', 'assets/Admin*-*.js', 'assets/LandingPage-*.js'],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  server: {
    port: process.env.PORT ? Number(process.env.PORT) : 5173,
  },
})
