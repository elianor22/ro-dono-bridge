// One command from a fresh clone to a running app: installs, sets up and builds only what is missing.
// Plain JavaScript without packages, because it runs before "npm install". Hosting platforms that
// have their own build step should use "npm start" instead.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(rootDir);

const [major] = process.versions.node.split('.').map(Number);
if (major < 22) {
  console.error(`Node.js 22 or newer is needed, this is ${process.version}. Get it at https://nodejs.org`);
  process.exit(1);
}

/** Commands are constants; a shell is needed to run npm on Windows. */
function run(command, hint = 'Fix the problem above, then start again.') {
  console.log(`\n> ${command}`);
  const res = spawnSync(command, { shell: true, stdio: 'inherit' });
  if (res.status !== 0) {
    console.error(`\n"${command}" failed. ${hint}`);
    process.exit(res.status || 1);
  }
}

function modifiedAt(target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) {
    return 0;
  }
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  return Math.max(stat.mtimeMs, ...fs.readdirSync(target).map((name) => modifiedAt(path.join(target, name))));
}

/** Installs when packages are missing, or when an update changed the lock file. */
function installIfNeeded(dir, command) {
  const marker = path.join(dir, 'node_modules', '.package-lock.json');
  if (modifiedAt(marker) < modifiedAt(path.join(dir, 'package-lock.json'))) {
    run(command);
    fs.utimesSync(marker, new Date(), new Date());
  }
}

installIfNeeded('.', 'npm ci --include=dev');
installIfNeeded('web', 'npm --prefix web ci --include=dev');
// Hosts such as a VPS may provide the settings as real environment variables.
if (!fs.existsSync('.env') && !process.env.DATABASE_URL) {
  // It may stop after writing .env, and only running it again finishes the rest.
  run('npm run setup', 'Fix the problem above, run "npm run setup" again, then start.');
}
const sources = ['src', 'roblox', 'web/src', 'web/index.html', 'package-lock.json', 'web/package-lock.json'];
const builtAt = Math.min(modifiedAt('dist/index.js'), modifiedAt('web/dist/index.html'));
if (builtAt < Math.max(...sources.map(modifiedAt))) {
  run('npm run build');
}

console.log('\nStarting. Press Ctrl+C to stop.');
// In this same process, so that stopping it stops the server. The app starts when it is argv[1].
process.argv[1] = path.join(rootDir, 'dist', 'index.js');
await import('../dist/index.js');
