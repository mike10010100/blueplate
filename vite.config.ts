import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: {
    dedupe: ['@atproto/oauth-client-browser'],
  },
  server: {
    host: true,
    port: 5173,
    allowedHosts: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three/')) return 'three';
          if (
            id.includes('@atproto/') ||
            id.includes('node_modules/jose/') ||
            id.includes('node_modules/multiformats/')
          ) {
            return 'atproto';
          }
          return undefined;
        },
      },
    },
  },
});
