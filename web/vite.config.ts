import { defineConfig } from 'vite';

// Served from GitHub Pages under /blackout-heist/, so every asset path is relative.
export default defineConfig({
  base: './',
  server: {
    fs: { allow: ['..'] },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4096,
  },
  worker: { format: 'es' },
});
