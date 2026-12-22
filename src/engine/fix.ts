import type { HandlerReport } from './attack.js';
import type { Finding } from './judge.js';

export const canFix = (finding: Finding): boolean => finding.code !== null && finding.above !== null;

/** Adds the suggested check as the first thing the handler does. */
export function applyFix(source: string, { door }: HandlerReport, { code, above }: Finding): string {
  const lines = source.split('\n');
  const indent = (line: number) => /^\s*/.exec(lines[line - 1] ?? '')![0];
  const inner = indent(door.inside);
  // On one line, as in Connect(function(player) give(player) end), there is no line to put it on.
  if (door.inside === door.above) return source;
  const missing = (above ?? '').split('\n').filter((line) => {
    const name = /^local (\w+)/.exec(line)?.[1];
    return name && !new RegExp(`^local ${name}\\b`, 'm').test(source);
  });
  lines.splice(door.inside - 1, 0, ...code!.split('\n').map((line) => inner + line));
  if (missing.length > 0) lines.splice(door.above - 1, 0, ...missing.map((line) => indent(door.above) + line), '');
  return lines.join('\n');
}
