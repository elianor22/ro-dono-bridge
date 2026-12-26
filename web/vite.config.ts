import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Read from the repo root .env. Exact public names only: anything listed here ships to the browser.
const ENV_DIR = '..';
const PUBLIC_ENV = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ENV_DIR, PUBLIC_ENV);
  for (const name of PUBLIC_ENV) {
    if (!env[name]) {
      throw new Error(`${name} is missing in .env. Run "npm run setup" in the project root.`);
    }
  }

  return {
    envDir: ENV_DIR,
    envPrefix: PUBLIC_ENV,
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      // The Integration page offers the game scripts for copying.
      fs: { allow: ['.', '../roblox'] },
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
});
