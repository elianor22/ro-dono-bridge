import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureWebDependencies } from './lib/webDependencies.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.resolve(rootDir, 'dist');
const tscBin = path.resolve(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
const webDir = path.resolve(rootDir, 'web');
const viteBin = path.resolve(webDir, 'node_modules', 'vite', 'bin', 'vite.js');

const apiOnly = process.argv.includes('--api-only');
const webOnly = process.argv.includes('--web-only');

function runNode(args: string[], cwd: string): void {
  const res = spawnSync(process.execPath, args, { cwd, env: process.env, stdio: 'inherit' });
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
}

function buildBackend(): void {
  console.log('[build:api] Type-checking and compiling src/ to dist/...');
  // Start clean so migrations or seeds removed from src/ cannot linger in dist/.
  fs.rmSync(distDir, { recursive: true, force: true });
  runNode([tscBin, '-p', 'tsconfig.build.json'], rootDir);
  console.log('[build:api] Backend built to dist.');
}

function buildFrontend(): void {
  ensureWebDependencies();

  console.log('[build:web] Building Vite + React + Tailwind dashboard...');
  runNode([tscBin, '-p', webDir], rootDir);
  runNode([viteBin, 'build'], webDir);

  const distIndex = path.resolve(webDir, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    console.error('[build:web] Expected build artifact missing: web/dist/index.html');
    process.exit(1);
  }

  if (process.env.VERCEL) {
    // Vercel serves files only from public/. index.html stays out, so that Express sends it with
    // its security headers.
    const publicDir = path.resolve(rootDir, 'public');
    fs.cpSync(path.resolve(webDir, 'dist', 'assets'), path.resolve(publicDir, 'assets'), {
      recursive: true,
    });
  }

  console.log('[build:web] Frontend built to web/dist.');
}

if (!webOnly) {
  buildBackend();
}

if (!apiOnly) {
  buildFrontend();
}

console.log('[build] Done.');
