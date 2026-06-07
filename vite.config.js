import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  base: './',
  server: {
    port: 5173,
  },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
  },
})
