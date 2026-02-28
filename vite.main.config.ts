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
        'better-sqlite3'
      ]
    }
  }
});
