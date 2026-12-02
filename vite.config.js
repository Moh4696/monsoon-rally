import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 9141, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
});
