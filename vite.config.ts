import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'route-rewrite',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === '/admin' || req.url === '/admin/') {
              req.url = '/admin.html';
            } else if (req.url?.startsWith('/story/') || req.url?.startsWith('/article/') || req.url?.startsWith('/book/')) {
              req.url = '/article.html';
            }
            next();
          });
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    build: {
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          admin: path.resolve(__dirname, 'admin.html'),
          article: path.resolve(__dirname, 'article.html'),
          author: path.resolve(__dirname, 'author.html'),
          contact: path.resolve(__dirname, 'contact.html'),
        },
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/firebase') || id.includes('firebase-config')) {
              return 'firebase-vendor';
            }
            if (id.includes('js/auth-') || id.includes('js/profile-dashboard')) {
              return 'auth-vendor';
            }
            if (id.includes('js/paywall-') || id.includes('src/install')) {
              return 'paywall-vendor';
            }
          }
        }
      },
    },
  };
});
