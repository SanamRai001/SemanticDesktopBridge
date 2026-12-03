import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const rawControlPort = process.env.MAPLE_CONTROL_PORT;
const parsedControlPort = rawControlPort !== undefined ? Number.parseInt(rawControlPort, 10) : 47823;
const controlPort = Number.isInteger(parsedControlPort) && parsedControlPort >= 1 && parsedControlPort <= 65535
  ? parsedControlPort
  : 47823;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api/v1': {
        target: `http://127.0.0.1:${controlPort}`,
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
