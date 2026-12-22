import { createHash } from 'node:crypto';
import type { HandlerReport } from '../engine/attack.js';
import { callOf } from '../engine/call.js';
import { applyFix, canFix } from '../engine/fix.js';
import type { Finding } from '../engine/judge.js';

export interface Hole {
  handler: HandlerReport | null;
  finding: Finding;
  /** The same hole keeps its key when the code around it moves. */
  key: string;
}

export function keyOf({ remote, rule, label, file }: Finding): string {
  return createHash('sha256').update(JSON.stringify([remote || file, rule, label])).digest('hex').slice(0, 16);
}

/** Names and text from the code go into comments. They should not become links, mentions or HTML. */
export const plain = (text: string): string => text.replace(/[\\`*_[\]<>|~#]/g, '\\$&').replaceAll('@', '@\u200b');

function fence(code: string, language: string): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map(([run]) => run.length));
  const marks = '`'.repeat(longest + 1);
  return `${marks}${language}\n${code}\n${marks}`;
}

export const mark = (key: string): string => `<!-- bouncer:${key} -->`;
export const marksIn = (text: string): string[] => [...text.matchAll(/<!-- bouncer:([0-9a-f]{16}) -->/g)].map(([, key]) => key!);

/** The lines to replace so that one click on GitHub adds the check, when they are all in the same group of the diff. */
export function suggestion({ handler, finding }: Hole, source: string, hunks: [number, number][]): { start: number; text: string } | null {
  if (!handler || !canFix(finding) || handler.door.file !== finding.file) return null;
  // The list of allowed names has to be written by someone who knows the game.
  if (finding.above !== '' && finding.rule !== 'farm') return null;
  const start = finding.above === '' ? handler.door.inside : handler.door.above;
  const inside = hunks.some(([from, to]) => from <= start && finding.line <= to);
  if (!inside || start > finding.line || finding.line - start > 20) return null;
  const after = applyFix(source, handler, finding);
  if (after === source) return null;
  const added = after.split('\n').length - source.split('\n').length;
  return { start, text: after.split('\n').slice(start - 1, finding.line + added).join('\n').replaceAll('\r', '') };
}

export function describe({ handler, finding, key }: Hole, replacement: string | null = null): string {
  const parts = [`**${plain(finding.title)}**`];
  if (handler) parts.push(fence(callOf(handler, finding.payload), 'lua'));
  parts.push(plain(finding.detail), plain(finding.fix));
  if (replacement !== null) parts.push(fence(replacement, 'suggestion'));
  else if (finding.code) parts.push(fence(finding.code, 'lua'));
  return `${parts.join('\n\n')}\n\n${mark(key)}`;
}

export const ways = (n: number): string => `${n} ${n === 1 ? 'way' : 'ways'} to get through`;
