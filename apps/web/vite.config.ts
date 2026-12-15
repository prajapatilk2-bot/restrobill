import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@restrobill/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  build: {
    rollupOptions: {
      input: {
        admin:  path.resolve(__dirname, 'index.html'),
        pos:    path.resolve(__dirname, 'pos.html'),
        waiter: path.resolve(__dirname, 'waiter.html'),
        kitchen: path.resolve(__dirname, 'kitchen.html'),
        print:  path.resolve(__dirname, 'print.html'),
      },
    },
    outDir: 'dist',
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/ws':  { target: 'ws://localhost:3000', ws: true },
    },
  },
});
