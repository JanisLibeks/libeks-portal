import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { chunkSizeWarningLimit: 650 },
  server: {
    proxy: { '/api': 'http://localhost:8099' },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
