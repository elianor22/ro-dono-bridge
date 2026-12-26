import 'dotenv/config';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PROVIDER_NAMES } from '../src/providers/index.js';
import { ensureWebDependencies } from './lib/webDependencies.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const webDir = path.resolve(rootDir, 'web');
const tsxCli = path.resolve(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const viteBin = path.resolve(webDir, 'node_modules', 'vite', 'bin', 'vite.js');

ensureWebDependencies();

const useTunnel = process.argv.includes('--tunnel');
const children: ChildProcess[] = [];
let shuttingDown = false;

function pipeWithPrefix(
  stream: NodeJS.ReadableStream,
  prefix: string,
  target: NodeJS.WritableStream
): void {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      target.write(`${prefix} ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buffer.length > 0) {
      target.write(`${prefix} ${buffer}\n`);
    }
  });
}

function stopAll(exitCode = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGTERM');
    }
  }

  setTimeout(() => {
    for (const child of children) {
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
    process.exit(exitCode);
  }, 1500).unref();
}

function startProcess(label: string, args: string[], cwd: string): ChildProcess {
  const child = spawn(process.execPath, args, {
    cwd,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  pipeWithPrefix(child.stdout, `[${label}]`, process.stdout);
  pipeWithPrefix(child.stderr, `[${label}]`, process.stderr);

  watchExit(label, child);
  return child;
}

/** Stops everything when one process ends, so nothing keeps running half-started. */
function watchExit(label: string, child: ChildProcess): void {
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    const status = signal ? `signal ${signal}` : `code ${code ?? 0}`;
    console.error(`[dev] ${label} exited (${status}). Stopping remaining processes...`);
    stopAll(code && code !== 0 ? code : 1);
  });

  children.push(child);
}

/** Opens a temporary public HTTPS address for the API, so donation platforms can reach it. */
function startTunnel(): void {
  // Terminals opened before cloudflared was installed do not have it on PATH yet.
  const installed = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
  const command = fs.existsSync(installed) ? installed : 'cloudflared';
  const target = `http://127.0.0.1:${process.env.PORT || 3000}`;
  const child = spawn(command, ['tunnel', '--no-autoupdate', '--url', target], {
    cwd: rootDir,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.on('error', () => {
    console.error('[tunnel] Could not start cloudflared. Is it installed?');
    stopAll(1);
  });
  watchExit('tunnel', child);

  let announced = false;
  createInterface({ input: child.stderr }).on('line', (line) => {
    const url = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
    if (url && !announced) {
      announced = true;
      console.log(`\n[tunnel] Public address (changes on every start): ${url}`);
      for (const name of PROVIDER_NAMES) {
        console.log(`[tunnel]   ${name.padEnd(9)} ${url}/api/webhook/${name}`);
      }
      console.log('[tunnel] Anyone with this address can reach the app. Press Ctrl+C to close it.\n');
    } else if (line.includes(' ERR ')) {
      console.error(`[tunnel] ${line}`);
    }
  });
}

function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: 'localhost' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

for (const port of [Number(process.env.PORT || 3000), 5173]) {
  if (await isPortInUse(port)) {
    console.error(`[dev] Port ${port} is already in use. Is the app running in another terminal?`);
    process.exit(1);
  }
}

console.log('[dev] Starting backend (tsx watch) and frontend (vite dev)...');

if (useTunnel) {
  // The tunnel is one proxy hop. Without this, every visitor shares one rate limit.
  process.env.TRUST_PROXY = '1';
  startTunnel();
}

startProcess('api', [tsxCli, 'watch', path.resolve(rootDir, 'src', 'index.ts')], rootDir);
startProcess('web', [viteBin], webDir);

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
