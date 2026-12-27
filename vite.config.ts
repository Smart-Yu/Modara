import { defineConfig } from 'vitest/config'

export default defineConfig({
  clearScreen: false,
  optimizeDeps: { entries: ['index.html'] },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/.tools/**', '**/artifacts/**', '**/.build/**'] },
  },
  esbuild: { jsx: 'automatic' },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
  build: {
    target: 'es2021',
    rollupOptions: {
      output: { manualChunks: { three: ['three'], react: ['react', 'react-dom'] } },
    },
    chunkSizeWarningLimit: 750,
  },
})
