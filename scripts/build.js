import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.resolve(rootDir, 'src');
const webDir = path.resolve(rootDir, 'web');
const viteBin = path.resolve(webDir, 'node_modules', 'vite', 'bin', 'vite.js');

const apiOnly = process.argv.includes('--api-only');
const webOnly = process.argv.includes('--web-only');

function collectJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(fullPath);
    }
  }
  return results;
}

function buildBackend() {
  const files = [...collectJsFiles(srcDir), path.resolve(rootDir, 'knexfile.js')];
  console.log(`[build:api] Checking syntax across ${files.length} backend files...`);

  for (const file of files) {
    const res = spawnSync(process.execPath, ['--check', file], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    if (res.status !== 0) {
      console.error(`[build:api] Syntax check failed: ${path.relative(rootDir, file)}`);
      process.exit(res.status || 1);
    }
  }

  console.log('[build:api] Backend syntax check passed.');
}

function buildFrontend() {
  if (!fs.existsSync(viteBin)) {
    console.error('[build:web] Frontend dependencies not found. Run: npm run web:install');
    process.exit(1);
  }

  console.log('[build:web] Building Vite + React + Tailwind dashboard...');
  const res = spawnSync(process.execPath, [viteBin, 'build'], {
    cwd: webDir,
    env: process.env,
    stdio: 'inherit',
  });

  if (res.status !== 0) {
    process.exit(res.status || 1);
  }

  const distIndex = path.resolve(webDir, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    console.error('[build:web] Expected build artifact missing: web/dist/index.html');
    process.exit(1);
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
