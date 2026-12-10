import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { contentSecurityPolicy } from './src/shared/csp.mjs'

// The built page carries the same policy the main process sends as a header,
// so the two cannot disagree. The dev server's page carries none: the header
// is the dev policy, and the strict one would block Vite's own inline script.
const CSP_SLOT = '<!-- content-security-policy: written by vite.config.js from src/shared/csp.mjs -->'
const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

const cspMeta = {
  name: 'snail-wrangler-csp',
  transformIndexHtml: (html, ctx) => html.replace(
    CSP_SLOT,
    ctx.server ? '' : `<meta http-equiv="Content-Security-Policy" content="${attr(contentSecurityPolicy())}" />`
  ),
}

export default defineConfig({
  root: 'src/renderer',
  plugins: [react(), cspMeta],
  base: './',
  server: {
    // `npm start` waits on exactly this port. Without strictPort, Vite moves
    // to 5174 when 5173 is taken while the Electron half keeps waiting on
    // 5173 — or connects to whatever else is listening there.
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
  },
})
