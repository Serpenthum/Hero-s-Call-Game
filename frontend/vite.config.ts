import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// A short fingerprint of every hero picture (src/heroArt.ts puts it on the picture's address), so a changed
// picture gets a new address and browsers fetch it at once instead of keeping the old one for a day
function heroArtFingerprints(): Record<string, string> {
  const dir = join(__dirname, 'hero-images')
  const out: Record<string, string> = {}
  for (const file of readdirSync(dir)) {
    if (!file.toLowerCase().endsWith('.webp')) continue
    const name = file.slice(0, -'.webp'.length).toLowerCase().replace(/[^a-z0-9]/g, '')
    out[name] = createHash('sha1').update(readFileSync(join(dir, file))).digest('hex').slice(0, 10)
  }
  return out
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: { __HERO_ART__: JSON.stringify(heroArtFingerprints()) },
  server: {
    port: 5173,
    host: true,
    // The dev screens (/#screens/survival) read the server's hero list; only that one backend file is served
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), '../backend/heros.json'] }
  },
  // Strip console.log/debug from production bundles; errors and warnings are kept
  esbuild: {
    pure: mode === 'production' ? ['console.log', 'console.debug'] : []
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets'
  },
  publicDir: 'public'
}))
