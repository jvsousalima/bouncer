import type { Expr } from '../luau/ast.js';
import type { Key, Roots, Unknown, Value } from './values.js';

/** An error raised by the Luau code. It ends the handler, unless a pcall is waiting for it. */
export class Fault extends Error {}

/** The run cannot go on: the server froze, the thread is waiting forever, or the code is too long to follow. */
export class Stop extends Error {
  constructor(readonly reason: 'freeze' | 'parked' | 'budget', readonly file = '', readonly line = 0, readonly roots: Roots = new Set()) {
    super(reason);
  }
}

export type Action =
  | 'damage' | 'destroy' | 'kick' | 'edit' | 'code' | 'url' | 'save' | 'broadcast' | 'grant' | 'store';

/** Something the handler did that is still there after it ends. */
export interface Effect {
  kind: 'write' | Action;
  /** The code that did it, such as "profile.Coins". */
  label: string;
  line: number;
  file: string;
  /** Money, points and everything else a player would like to have more of. */
  worth: boolean;
  before: number | null;
  after: number | null;
  /** Where the number was read from, to be able to start the game with another one. */
  field: string | null;
  /** The table or object that was changed, to tell it from another one changed by the same line. */
  owner: Value;
  /** It read the old value and changed it, instead of replacing it. */
  relative: boolean;
  /** What the attacker controls in the value, in the field name, and in the choice of object. */
  roots: Roots;
  keyRoots: Roots;
  about: Roots;
  clock: number;
  /** Done by a repeated message, not by the first one. */
  again: boolean;
}

/** A question whose answer is only known inside the running game. */
export interface Condition {
  text: string;
  /** What was compared with a fixed value, when that is what the question was. */
  compared: string | null;
  line: number;
  answer: boolean;
  /** Only asks whether something exists. */
  existence: boolean;
  /** Answered by a function whose code is not available. */
  guard: boolean;
  distance: boolean;
  about: Roots;
}

export const DEFAULT_NUMBER = 100;
const FIRST_SECOND = 1000;

/** Everything that changes while the code runs, and how to put it back. */
export class World {
  phase: 'setup' | 'attack' = 'setup';
  run = 0;
  steps = 0;
  stepLimit = 20_000;
  clock = FIRST_SECOND;
  yields = 0;
  /** The handler told a client about it, which is an answer even when nothing changes on the server. */
  answered = false;
  /** None of the listed cases was true, as in "neither gems nor coins". It only happens because nobody knows the answer. */
  unlisted = false;
  /** Where the code is, for functions that are not written in Luau. */
  line = 0;
  node: Expr | null = null;
  depth = 0;
  effects: Effect[] = [];
  conditions: Condition[] = [];
  /** Functions that received something from the attacker and whose code is not available. */
  blind = new Set<string>();
  deferred: (() => void)[] = [];
  /** Starting numbers that replace the default, by path. */
  overrides = new Map<string, number>();
  /** Called when the handler waits, which is when another message can come in. */
  onYield: (() => void) | null = null;

  /** The same message is arriving again: everything it decides was already decided. */
  repeating = false;

  private undo: (() => void)[] = [];
  private prefix: number[] = [];
  made: number[] = [];
  options: number[] = [];
  /** The line of code that asked for each choice. */
  sites: number[] = [];
  private last = 0;

  begin(prefix: number[]): void {
    this.phase = 'attack';
    this.run++;
    this.steps = 0;
    this.stepLimit = 60_000;
    this.clock = FIRST_SECOND;
    this.yields = 0;
    this.answered = false;
    this.unlisted = false;
    this.depth = 0;
    this.effects = [];
    this.conditions = [];
    this.blind = new Set();
    this.deferred = [];
    this.onYield = null;
    this.repeating = false;
    this.prefix = prefix;
    this.made = [];
    this.options = [];
    this.sites = [];
  }

  /** Puts the game back to how it was before the run. */
  rewind(): void {
    for (let i = this.undo.length - 1; i >= 0; i--) this.undo[i]!();
    this.undo = [];
    this.overrides.clear();
  }

  /** Chooses one of the possible answers. The first run takes the first one; later runs try the others. */
  pick(count: number): number {
    if (this.phase === 'setup' || this.repeating || count < 2) return 0;
    const choice = this.prefix[this.made.length] ?? 0;
    this.made.push(choice);
    this.options.push(count);
    this.sites.push(this.last);
    return choice;
  }

  remember(undo: () => void): void {
    if (this.phase === 'attack') this.undo.push(undo);
  }

  set<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
    const before = target[key];
    if (before === value) return;
    target[key] = value;
    this.remember(() => (target[key] = before));
  }

  /** Notes that a field was emptied by the code. */
  take(from: { taken: Set<Key> }, key: Key): void {
    if (from.taken.has(key)) return;
    from.taken.add(key);
    this.remember(() => from.taken.delete(key));
  }

  put(map: Map<Key, Value>, key: Key, value: Value, from?: { taken: Set<Key> }): void {
    if (value !== null && from?.taken.delete(key)) this.remember(() => from.taken.add(key));
    const had = map.has(key);
    const before = map.get(key) ?? null;
    if (value === null) map.delete(key);
    else map.set(key, value);
    this.remember(() => {
      if (had) map.set(key, before);
      else map.delete(key);
    });
  }

  numberOf(unknown: Unknown): number {
    if (unknown.number === null) this.set(unknown, 'number', this.overrides.get(unknown.path) ?? DEFAULT_NUMBER);
    return unknown.number!;
  }

  vet(roots: Roots, how: 'lookup' | 'check'): void {
    for (const root of roots) if (root.vetted !== 'check') this.set(root, 'vetted', how);
  }

  tick(line: number): void {
    this.last = line;
    if (++this.steps > this.stepLimit) throw new Stop('budget', '', line);
  }

  pause(seconds: number): void {
    this.yields++;
    this.clock += seconds;
    this.onYield?.();
  }
}
