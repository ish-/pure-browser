import { defineConfig } from 'vite';
import solidPlugin from 'vite-plugin-solid';
import { resolve } from 'path';

export default defineConfig(({ mode }) => ({
  plugins: [
    solidPlugin(),
    // In dev mode, relax the CSP meta tag so Vite HMR (which needs eval) works.
    // The strict production CSP in index.html is left untouched for builds.
    ...(mode === 'development'
      ? [{
          name: 'csp-dev',
          transformIndexHtml(html: string) {
            return html.replace(
              /<meta http-equiv="Content-Security-Policy"[^>]*>/,
              `<meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline' 'unsafe-eval'; connect-src 'self' ws://localhost:* http://localhost:*; img-src 'self' data:" />`
            );
          }
        }]
      : []),
  ],
  base: './', // CRITICAL for electron renderer
  resolve: {
    alias: {
      '@': resolve(__dirname, './src')
    }
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  }
}));
