import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, './src')
    }
  },
  build: {
    outDir: 'dist/main',
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, 'src/main/main.ts'),
      formats: ['cjs']
    },
    rollupOptions: {
      external: [
        'electron',
        'path',
        'fs',
        'url',
        'child_process',
        'crypto',
        'os',
        'better-sqlite3',
        // Resolved from node_modules at runtime: both locate their own
        // session preload scripts via require.resolve.
        'electron-chrome-extensions',
        'electron-chrome-web-store',
        /^node:/
      ]
    }
  }
});
