import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

// Dev only: Vite serves the SPA over HTTPS and forwards /api (HTTP + WebSocket) and /uploads
// to the backend, so the browser sees a single origin and no CORS is needed.
// In prod the backend serves the built files itself (see src/backend/server.ts).
export default defineConfig(({ command }) => {
  if (command !== 'serve') return {}; // `vite build` needs neither certs nor proxy

  const certsDir = process.env.CERTS_DIR || '/certs';
  const backend  = process.env.BACKEND_URL || 'https://localhost:3000';
  const toBackend = { target: backend, changeOrigin: true, secure: false }; // secure:false = self-signed cert

  return {
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      allowedHosts: true, // reachable via the machine's hostname/IP, not only localhost
      https: {
        key:  fs.readFileSync(path.join(certsDir, 'server.key')),
        cert: fs.readFileSync(path.join(certsDir, 'server.crt')),
      },
      proxy: {
        '/api':     { ...toBackend, ws: true },
        '/uploads': toBackend,
      },
    },
  };
});
