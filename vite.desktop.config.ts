import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(__dirname, 'desktop'),
  base: '/desktop/',
  plugins: [react()],
  resolve: {
    alias: {
      '@desktop': path.resolve(__dirname, 'desktop/src'),
    },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/ws': { target: 'ws://127.0.0.1:3001', ws: true },
      '/shell': { target: 'ws://127.0.0.1:3001', ws: true },
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-desktop'),
    emptyOutDir: true,
    sourcemap: false,
  },
});
