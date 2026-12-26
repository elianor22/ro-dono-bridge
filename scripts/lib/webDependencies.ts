import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Installs the dashboard's packages when they are missing, so nobody has to remember a second install. */
export function ensureWebDependencies(): void {
  if (fs.existsSync(path.resolve(rootDir, 'web', 'node_modules', 'vite', 'bin', 'vite.js'))) {
    return;
  }
  console.log('Installing dashboard dependencies...');
  // A shell is needed to run npm on Windows; the command is constant.
  const res = spawnSync('npm --prefix web ci --include=dev', {
    cwd: rootDir,
    shell: true,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (res.status !== 0) {
    console.error('Could not install dashboard dependencies. Try: npm run web:install');
    process.exit(1);
  }
}
