import { defineConfig } from 'vite';

const HELPER = `http://127.0.0.1:${process.env.MIND_PREVIS_PORT || 5830}`;

export default defineConfig({
  root: '.',
  base: './',
  build: { outDir: 'web-dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    host: '127.0.0.1',
    port: 5831,
    strictPort: true,
    proxy: { '/api': HELPER, '/files': HELPER, '/examples': HELPER },
  },
});
