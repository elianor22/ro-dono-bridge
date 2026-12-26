import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const webDir = path.resolve(rootDir, 'web');
const tsxCli = path.resolve(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const viteBin = path.resolve(webDir, 'node_modules', 'vite', 'bin', 'vite.js');

if (!fs.existsSync(viteBin)) {
  console.error('[dev] Frontend dependencies not found. Run: npm run web:install');
  process.exit(1);
}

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

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    const status = signal ? `signal ${signal}` : `code ${code ?? 0}`;
    console.error(`[dev] ${label} exited (${status}). Stopping remaining processes...`);
    stopAll(code && code !== 0 ? code : 1);
  });

  children.push(child);
  return child;
}

console.log('[dev] Starting backend (tsx watch) and frontend (vite dev)...');

startProcess('api', [tsxCli, 'watch', path.resolve(rootDir, 'src', 'index.ts')], rootDir);
startProcess('web', [viteBin], webDir);

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
