import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, './src')
    }
  },
  build: {
    outDir: 'dist/preload',
    emptyOutDir: true,
    lib: {
      entry: {
        'preload-ui': resolve(__dirname, 'src/preload/preload-ui.ts'),
        'preload-tab': resolve(__dirname, 'src/preload/preload-tab.ts'),
        'preload-titlebar': resolve(__dirname, 'src/preload/preload-titlebar.ts'),
        'preload-extension-compat': resolve(__dirname, 'src/preload/preload-extension-compat.ts')
      },
      formats: ['cjs']
    },
    rollupOptions: {
      output: {
        entryFileNames: '[name].js'
      },
      external: ['electron', 'path', 'fs']
    }
  }
});
