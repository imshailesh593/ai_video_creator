import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // npm can install a second copy for @refinedev/react-router; two routers cannot share context.
  resolve: { dedupe: ['react-router', 'react', 'react-dom'] },
  server: {
    port: 3001,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:4000', rewrite: (p) => p.replace(/^\/api/, ''), xfwd: true } },
  },
});
