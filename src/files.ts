import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { SourceFile } from './engine/attack.js';
import { isSource } from './engine/call.js';

/** Every Luau file in a folder, leaving out packages written by other people. */
export function readFiles(root: string): SourceFile[] {
  if (statSync(root).isFile()) return [{ path: root.replaceAll('\\', '/'), source: readFileSync(root, 'utf8') }];
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter(isSource)
    .map((path) => ({ path, source: readFileSync(join(root, path), 'utf8') }));
}
