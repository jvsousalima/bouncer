import type { FunctionExpr } from '../luau/ast.js';

/** One thing the attacker sends: an argument of the remote, or a field inside a table argument. */
export interface Root {
  /** How the handler calls it, such as "quantity" or "payload.Amount". */
  name: string;
  /**
   * How the server confirmed it before using it: found in a server table ("lookup"),
   * or accepted by a function whose code is not available ("check").
   */
  vetted: 'lookup' | 'check' | null;
  /** They wrote the text themselves: it did not have to match anything. */
  text?: boolean;
}

export type Roots = ReadonlySet<Root>;
export const NONE: Roots = new Set();

export function union(...sets: Roots[]): Roots {
  const filled = sets.filter((set) => set.size > 0);
  if (filled.length < 2) return filled[0] ?? NONE;
  return new Set(filled.flatMap((set) => [...set]));
}

export type Primitive = null | boolean | number | string;
export type Value = Primitive | Marked | Table | Closure | Native | Unknown | Hostile | TypeOf;
export type Key = Exclude<Value, null | Marked>;

/** A number, text or boolean the attacker had a say in. */
export class Marked {
  constructor(readonly value: number | string | boolean, readonly roots: Roots) {}
}

export function mark(value: Primitive, roots: Roots): Value {
  return value === null || roots.size === 0 ? value : new Marked(value, roots);
}

export class Table {
  /** Fields that the code emptied. */
  readonly taken = new Set<Key>();
  readonly map = new Map<Key, Value>();
  meta: Table | null = null;
  name = '';
  /** Some of its fields come from code that did not run, so a missing one is not nil. */
  open = false;
  /** Run that created it. Tables from setup (0) outlive the handler, so writing to them is an effect. */
  constructor(readonly born: number) {}

  length(): number {
    let size = this.map.size;
    if (this.map.has(size) && !this.map.has(size + 1)) return size;
    size = 0;
    while (this.map.has(size + 1)) size++;
    return size;
  }
}

export class Scope {
  readonly vars = new Map<string, { value: Value }>();
  constructor(readonly parent: Scope | null, readonly file: FileContext, public varargs: Value[] = []) {}

  find(name: string): { value: Value } | undefined {
    for (let scope: Scope | null = this; scope; scope = scope.parent) {
      const cell = scope.vars.get(name);
      if (cell) return cell;
    }
    return undefined;
  }
}

export interface FileContext {
  path: string;
  source: string;
  /** Names of tables that some code in the file writes to. */
  written: Set<string>;
}

export class Closure {
  constructor(readonly fn: FunctionExpr, readonly scope: Scope) {}
}

export class Native {
  constructor(readonly name: string, readonly run: (args: Value[], line: number) => Value[]) {}
}

/** Result of type() or typeof() on something the attacker sent: they choose the answer. */
export class TypeOf {
  constructor(readonly of: Hostile) {}
}

export type Origin = 'global' | 'field' | 'index' | 'find' | 'call' | 'math';

/**
 * Something that exists only in the running game: an instance, saved data, a module that is not
 * available. It gets a number or a yes/no only when the code needs one.
 */
export class Unknown {
  /** Fields that the code emptied. */
  readonly taken = new Set<Key>();
  readonly children = new Map<Key, Value>();
  number: number | null = null;
  truth: boolean | null = null;
  /** What it says, once some code compared it with a text. */
  text: string | null = null;
  readonly not = new Set<string>();
  /** It was destroyed, so nobody finds it again. */
  gone = false;
  /** The attacker decides its content, such as a position they sent. */
  roots: Roots = NONE;
  /** It belongs to something the attacker pointed at, but its content comes from the server. */
  about: Roots = NONE;
  /** Run that created the instance: changes to a new one are not effects. */
  fresh = -1;
  className: string | null = null;
  /** What the attacker sent to the code that produced it. A yes/no on it confirms those values. */
  asks: { roots: Roots; how: 'lookup' | 'check' } | null = null;
  constructor(
    public path: string,
    readonly origin: Origin,
    readonly parent: Unknown | null = null,
  ) {}

  private named: [path: string, last: string] = ['', ''];

  /** The last name in the path: "Coins" in "data.Coins", "GetAsync" in "store:GetAsync(key)". */
  get last(): string {
    if (this.named[0] !== this.path) {
      const path = this.path.length > 400 ? this.path.slice(-400) : this.path;
      this.named = [this.path, /([\w@]+)(?:\(.*\))?$/.exec(path)?.[1] ?? path];
    }
    return this.named[1];
  }
}

export type HostileKind = 'number' | 'string' | 'boolean' | 'table' | 'Instance' | 'Vector3' | 'CFrame' | 'nil' | 'other';

/** An argument the attacker sends. Its type and content are picked at the moment the code looks at it. */
export class Hostile {
  kind: HostileKind | null = null;
  readonly not = new Set<string>();
  number: number | null = null;
  boolean: boolean | null = null;
  text: string | null = null;
  size: number | null = null;
  className: string | null = null;
  /** The code refused a missing value, so something has to be sent. */
  present = false;
  readonly fields = new Map<string | number, Hostile>();
  /** What the server sees when it reads an instance or a vector. */
  body: Unknown | null = null;
  readonly roots: Roots;
  constructor(readonly root: Root) {
    this.roots = new Set([root]);
  }
}

const WORTH = new Set([
  'coin', 'coins', 'cash', 'money', 'gold', 'gem', 'gems', 'diamond', 'diamonds', 'credit', 'credits', 'token',
  'tokens', 'buck', 'bucks', 'balance', 'currency', 'point', 'points', 'xp', 'exp', 'experience', 'level', 'levels',
  'rebirth', 'rebirths', 'win', 'wins', 'kill', 'kills', 'score', 'robux', 'shard', 'shards', 'crystal', 'crystals',
  'soul', 'souls', 'yen', 'star', 'stars', 'ticket', 'tickets', 'wallet', 'spins', 'essence', 'reputation',
  'moedas', 'dinheiro', 'ouro', 'gemas', 'pontos', 'nivel', 'vitorias',
]);

/** "PlayerCoins", "player_coins" and "playerCoins" are the words "player" and "coins". */
const split = new Map<string, string[]>();

export function words(name: string): string[] {
  const known = split.get(name);
  if (known) return known;
  const parts = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (split.size > 20_000) split.clear();
  split.set(name, parts);
  return parts;
}

export const isWorth = (name: string): boolean => words(name).some((word) => WORTH.has(word));
