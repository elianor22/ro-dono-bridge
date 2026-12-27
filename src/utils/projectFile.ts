import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Finds a file that ships with the app, such as `web/dist/index.html`, by looking in every folder
 * above this one. How deep this module sits differs between src/, dist/ and Vercel's own layout.
 */
export function findProjectFile(relativePath: string): string | null {
  for (let dir = moduleDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, relativePath);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (dir === path.dirname(dir)) {
      return null;
    }
  }
}
