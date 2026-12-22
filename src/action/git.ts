import { execFileSync } from 'node:child_process';
import type { SourceFile } from '../engine/attack.js';
import { isSource } from '../engine/call.js';

const LIMIT = 256 * 1024 * 1024;

export class Repository {
  constructor(readonly folder: string) {}

  private git(args: string[], input?: string): Buffer {
    // The folder belongs to another user when the job runs in a container.
    return execFileSync('git', ['-c', `safe.directory=${this.folder.replaceAll('\\', '/')}`, ...args], { cwd: this.folder, input, maxBuffer: LIMIT, stdio: ['pipe', 'pipe', 'pipe'] });
  }

  /** The commit where both sides were still the same, or null when the history is not here. */
  mergeBase(a: string, b: string): string | null {
    try {
      return this.git(['merge-base', a, b]).toString().trim();
    } catch {
      return null;
    }
  }

  /** The Luau files as they are in a commit, whatever is in the working folder. */
  filesAt(commit: string, folder: string): SourceFile[] {
    const root = folder.replaceAll('\\', '/').replace(/^\.?\/+|^\.$|\/+$/g, '');
    const paths = this.git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit, ...(root ? ['--', root] : [])])
      .toString().split('\0').filter((path) => isSource(path) && !path.includes('\n'));
    if (paths.length === 0) return [];
    const output = this.git(['cat-file', '--batch'], paths.map((path) => `${commit}:${path}\n`).join(''));
    const files: SourceFile[] = [];
    let at = 0;
    for (const path of paths) {
      const end = output.indexOf(10, at);
      const header = output.toString('utf8', at, end);
      at = end + 1;
      const size = /^\S+ blob (\d+)$/.exec(header)?.[1];
      // A submodule has no content to read.
      if (size === undefined) continue;
      files.push({ path, source: output.toString('utf8', at, at + Number(size)) });
      at += Number(size) + 1;
    }
    return files;
  }

  /** The lines that GitHub shows in the pull request, in groups. It only takes comments on those. */
  shown(from: string, to: string): Map<string, [number, number][]> {
    const diff = this.git(['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '-U3', from, to]).toString();
    const shown = new Map<string, [number, number][]>();
    let hunks: [number, number][] = [];
    // How many lines of each side are left in this group: inside one, "+++ b/" is code.
    let [removed, added] = [0, 0];
    for (const line of diff.split('\n')) {
      if (removed > 0 || added > 0) {
        if (line[0] !== '+' && line[0] !== '\\') removed--;
        if (line[0] !== '-' && line[0] !== '\\') added--;
        continue;
      }
      const path = /^\+\+\+ b\/(.*?)\t?$/.exec(line)?.[1];
      if (path !== undefined) shown.set(path, (hunks = []));
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!hunk) continue;
      [removed, added] = [Number(hunk[1] ?? 1), Number(hunk[3] ?? 1)];
      if (added > 0) hunks.push([Number(hunk[2]), Number(hunk[2]) + added - 1]);
    }
    return shown;
  }
}
