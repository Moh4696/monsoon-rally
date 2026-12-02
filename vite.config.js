import { defineConfig } from 'vite';

export default defineConfig({
  // HMR off: the screenshot tools load a fresh page anyway, and a reload in the
  // middle of a shot silently resets the debug state
  server: { port: 9141, strictPort: true, host: '127.0.0.1', hmr: false },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
});
