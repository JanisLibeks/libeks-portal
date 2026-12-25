import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // three.js is one lazy chunk (~600 kB, ~150 kB gzip), loaded only by the Plāns 3D view
  build: { chunkSizeWarningLimit: 650 },
  server: {
    // Local dev: backend runs with DEV_IDENTITY_EMAIL (no Cloudflare Access), see README.md
    proxy: { '/api': 'http://localhost:8099' },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
