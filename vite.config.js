import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

const api = process.env.API_URL || 'http://localhost:3000';

export default defineConfig({
  root: 'web',
  plugins: [preact()],
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: api },
      // Keep the Host header so the server's origin check matches the browser's Origin.
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true, changeOrigin: false },
    },
  },
});
