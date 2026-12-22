import type { Expr, FunctionExpr, IndexExpr, CallExpr, Stmt } from '../luau/ast.js';
import { callMethod, callUnknown, globals, isPlayerKey, INSTANCE_MEMBERS, VECTOR_MEMBERS } from './library.js';
import {
  Closure, Hostile, isWorth, mark, Marked, Native, NONE, Scope, Table, TypeOf, union, Unknown, words,
  type FileContext, type HostileKind, type Key, type Roots, type Value,
} from './values.js';
import { DEFAULT_NUMBER, Fault, Stop, World, type Effect } from './world.js';

type Signal = { kind: 'return'; values: Value[] } | { kind: 'break' } | { kind: 'continue' };

/** What an attacker tries where the server expects a number. The first one is what an honest player sends. */
export const NUMBERS = [1, -1000, NaN, Infinity, 1e9];
const LONG_TEXT = 200_000;
/** Always there while a player is in the game, so asking about them leads nowhere new. */
const ALWAYS_THERE = new Set(['Character', 'Humanoid', 'HumanoidRootPart', 'PrimaryPart', 'leaderstats', 'Parent', 'Backpack']);
const VECTORS = new Set([
  'Position', 'CFrame', 'LookVector', 'RightVector', 'UpVector', 'Velocity', 'AssemblyLinearVelocity', 'WorldPosition',
  'WorldCFrame', 'Origin', 'Unit', 'Size', 'MoveDirection', 'Rotation', 'Orientation', 'zero', 'one', 'identity',
]);
const PRIVILEGE = new Set([
  'admin', 'admins', 'moderator', 'moderators', 'mod', 'owner', 'staff', 'developer', 'developers', 'permission',
  'permissions', 'authorized', 'whitelisted', 'whitelist', 'privileged', 'tester', 'testers',
]);

export const PLAYER = /^_?(player|plr|sender|client|user)$/i;
/** Words in the name of a library that hides the RemoteEvents behind its own functions. */
export const NETWORK = new Set(['net', 'network', 'networking', 'remote', 'remotes', 'comm', 'packet', 'packets', 'bridge', 'channel']);

/** A remote handler found while the code was starting. */
export interface Registration {
  signal: Value;
  handler: Value;
  /** Set when the handler is a method: the table it belongs to. */
  self?: Value;
  file: string;
  line: number;
  start: number;
  kind: 'RemoteEvent' | 'RemoteFunction';
}

export class Interpreter {
  readonly world = new World();
  readonly player: Unknown;
  readonly registrations: Registration[] = [];
  readonly joined: Value[] = [];
  readonly closures = new Map<FunctionExpr, Closure>();
  readonly tables: Table[] = [];
  readonly globals: Map<string, Value>;
  /** Attacker values compared since the last reset: tells who controls a loop. */
  compared: Roots = NONE;
  loadModule: (path: Value, from: FileContext) => Value = () => null;

  constructor() {
    this.player = new Unknown('player', 'global');
    this.player.truth = true;
    this.player.children.set('UserId', 4242);
    this.player.children.set('Name', 'attacker');
    this.globals = globals(this);
  }

  // Values

  table(entries: [Key, Value][] = []): Table {
    const table = new Table(this.world.run);
    for (const [key, value] of entries) if (value !== null) table.map.set(key, value);
    if (this.world.phase === 'setup') this.tables.push(table);
    return table;
  }

  list(values: Value[]): Table {
    return this.table(values.map((value, i) => [i + 1, value]));
  }

  roots(value: Value): Roots {
    return value instanceof Marked || value instanceof Unknown || value instanceof Hostile ? value.roots : NONE;
  }

  about(value: Value): Roots {
    if (value instanceof Hostile) return value.roots;
    return value instanceof Unknown ? value.about : NONE;
  }

  /** The type of something the attacker sends is whatever suits them, unless the code already refused it. */
  settle(hostile: Hostile, kind: HostileKind): boolean {
    if (hostile.kind) return hostile.kind === kind;
    if (hostile.not.has(kind)) return false;
    this.world.set(hostile, 'kind', kind);
    this.world.set(hostile, 'present', kind !== 'nil');
    return true;
  }

  private refuse(value: Hostile | Unknown, kind: string): void {
    if (value.not.has(kind)) return;
    value.not.add(kind);
    this.world.remember(() => value.not.delete(kind));
  }

  hostileNumber(hostile: Hostile, also: number[] = []): Marked | null {
    if (hostile.kind === 'string') {
      // Text that is turned into a number: "nan" and "inf" are accepted by tonumber.
      if (hostile.number === null) {
        this.world.set(hostile, 'number', NUMBERS[this.world.pick(NUMBERS.length)]!);
        this.world.set(hostile, 'text', String(hostile.number).replace('Infinity', 'inf').toLowerCase());
      }
      return new Marked(hostile.number!, hostile.roots);
    }
    if (!this.settle(hostile, 'number')) return null;
    if (hostile.number === null) {
      const options = [...also, ...NUMBERS.filter((n) => !also.includes(n))];
      this.world.set(hostile, 'number', options[this.world.pick(options.length)]!);
    }
    return new Marked(hostile.number!, hostile.roots);
  }

  /** What a value is worth as a number, or null when it cannot be one. */
  number(value: Value): { n: number; roots: Roots } | null {
    if (typeof value === 'number') return { n: value, roots: NONE };
    if (value instanceof Marked) {
      const n = typeof value.value === 'string' && value.value.trim() ? Number(value.value) : value.value;
      return typeof n === 'number' ? { n, roots: value.roots } : null;
    }
    if (value instanceof Hostile) {
      const marked = this.hostileNumber(value);
      return marked && { n: marked.value as number, roots: marked.roots };
    }
    if (value instanceof Unknown) return { n: this.world.numberOf(value), roots: value.roots };
    if (typeof value === 'string' && value.trim() && !Number.isNaN(Number(value))) return { n: Number(value), roots: NONE };
    return null;
  }

  /** Text of a value, or null when only the running game knows it. */
  text(value: Value): string | null {
    const raw = value instanceof Marked ? value.value : value;
    if (typeof raw === 'string') return raw;
    if (typeof raw === 'number') return String(raw);
    if (value instanceof Hostile || value instanceof Unknown) return value.text;
    return null;
  }

  isVector(value: Value): boolean {
    if (value instanceof Hostile) return value.kind === 'Vector3' || value.kind === 'CFrame';
    return value instanceof Unknown && value.number === null && (VECTORS.has(value.last) || value.path.startsWith('('));
  }

  body(hostile: Hostile): Unknown {
    if (!hostile.body) {
      const body = new Unknown(hostile.root.name, 'global');
      body.truth = true;
      if (hostile.kind === 'Instance') body.about = hostile.roots;
      else body.roots = hostile.roots;
      this.world.set(hostile, 'body', body);
    }
    return hostile.body!;
  }

  child(parent: Unknown, key: Key, path: string, origin: 'field' | 'index' | 'find'): Value {
    if (parent.taken.has(key)) return null;
    const known = parent.children.get(key);
    if (known !== undefined) return known instanceof Unknown && known.gone ? null : known;
    const child = new Unknown(path, origin, parent);
    child.roots = parent.roots;
    child.about = parent.about;
    if (parent.about.size > 0 && typeof key === 'string' && !VECTORS.has(key) && !VECTOR_MEMBERS.has(key) && !ALWAYS_THERE.has(key) && key !== 'Health') {
      // The attacker can point at any instance, but not change what the server sees in it.
      child.asks = { roots: parent.about, how: 'check' };
    }
    if (key === 'Parent') child.asks = parent.about.size ? { roots: parent.about, how: 'check' } : null;
    this.world.put(parent.children, key, child);
    return child;
  }

  // Questions

  private condition(unknown: Unknown, text: string, line: number, answer: boolean, existence: boolean, compared = false): void {
    this.world.conditions.push({
      text, line, answer, existence, compared: compared ? unknown.path : null, guard: unknown.origin === 'call',
      distance: unknown.roots.size === 0 && words(unknown.path).some((word) => ['magnitude', 'distance', 'dist', 'range'].includes(word)),
      about: union(unknown.about, unknown.asks?.roots ?? NONE),
    });
  }

  truthy(value: Value, node: Expr): boolean {
    if (value === null || value === false) return false;
    if (value instanceof Marked) return value.value !== false;
    if (value instanceof Hostile) {
      if (value.kind === 'nil') return false;
      if (value.kind === 'boolean') {
        if (value.boolean === null) this.world.set(value, 'boolean', this.world.pick(2) === 0);
        return value.boolean!;
      }
      if (value.present || value.kind) return true;
      if (this.world.pick(2) === 1) {
        this.world.set(value, 'kind', 'nil');
        return false;
      }
      this.world.set(value, 'present', true);
      return true;
    }
    if (!(value instanceof Unknown)) return true;
    if (value.truth !== null) return value.truth;
    if (value.number !== null) return true;
    if (value.origin === 'global' || (value.origin !== 'index' && ALWAYS_THERE.has(value.last))) return true;
    if (words(value.last).some((word) => PRIVILEGE.has(word))) {
      this.world.set(value, 'truth', false);
      return false;
    }
    const answer = this.world.pick(2) === 0;
    this.world.set(value, 'truth', answer);
    const existence = answer && value.origin !== 'call';
    if (this.world.phase === 'attack') this.condition(value, this.source(node), node.line, answer, existence);
    if (value.asks && (answer || value.asks.how === 'check')) this.world.vet(value.asks.roots, value.asks.how);
    return answer;
  }

  private files: FileContext[] = [];
  private isStudioOnly(statement: Stmt): boolean {
    const [asked] = statement.kind === 'if' ? statement.clauses.map((clause) => clause.condition) : statement.kind === 'expression' ? [statement.value] : [];
    return asked !== undefined && this.source(asked).includes('IsStudio');
  }

  /** The code of an expression, on one line. */
  source(node: Expr): string {
    const file = this.files.at(-1);
    return file ? file.source.slice(node.start, node.end).replace(/\s+/g, ' ') : '';
  }

  get file(): FileContext {
    return this.files.at(-1)!;
  }

  private isNil(value: Value): boolean {
    if (value === null) return true;
    if (value instanceof Hostile) {
      if (value.kind === 'nil') return true;
      if (value.kind || value.present) return false;
      const nil = this.world.pick(2) === 1;
      if (nil) this.world.set(value, 'kind', 'nil');
      else this.world.set(value, 'present', true);
      return nil;
    }
    return false;
  }

  private hostileEquals(hostile: Hostile, other: Value, node: Expr): boolean {
    const raw = other instanceof Marked ? other.value : other;
    if (typeof raw === 'string') {
      if (hostile.text !== null) return hostile.text === raw;
      if ((hostile.kind && hostile.kind !== 'string') || hostile.not.has(`=${raw}`) || hostile.not.has('string')) return false;
      if (this.world.pick(2) === 1) {
        this.refuse(hostile, `=${raw}`);
        return false;
      }
      this.settle(hostile, 'string');
      this.world.set(hostile, 'text', raw);
      return true;
    }
    if (typeof raw === 'number') {
      if (hostile.kind && hostile.kind !== 'number') return false;
      return this.hostileNumber(hostile, [raw])?.value === raw;
    }
    if (typeof raw === 'boolean') {
      if (!this.settle(hostile, 'boolean')) return false;
      if (hostile.boolean === null) this.world.set(hostile, 'boolean', this.world.pick(2) === 0);
      return hostile.boolean === raw;
    }
    if (other instanceof Unknown) {
      const equal = this.world.pick(2) === 1;
      // Matching something only the server knows is as good as a check.
      if (equal && other !== this.player) this.world.vet(hostile.roots, 'check');
      this.condition(other, this.source(node), node.line, equal, false);
      return equal;
    }
    return other instanceof Hostile ? this.world.pick(2) === 0 : false;
  }

  equals(a: Value, b: Value, node: Expr): boolean {
    if (a instanceof TypeOf || b instanceof TypeOf) {
      const [type, other] = a instanceof TypeOf ? [a.of, b] : [(b as TypeOf).of, a];
      return this.hasType(type, this.text(other) ?? '');
    }
    if (a === null || b === null) {
      const other = a === null ? b : a;
      return other instanceof Unknown ? !this.truthy(other, node) : this.isNil(other);
    }
    if (a instanceof Hostile && a === b) {
      const same = a.kind === null || a.kind === 'number' ? this.hostileNumber(a) : null;
      return same === null || !Number.isNaN(same.value);
    }
    if (a instanceof Hostile) return this.hostileEquals(a, b, node);
    if (b instanceof Hostile) return this.hostileEquals(b, a, node);
    if (a instanceof Unknown || b instanceof Unknown) {
      if (a === b) return true;
      const [unknown, other] = a instanceof Unknown ? [a, b] : [b as Unknown, a];
      const raw = other instanceof Marked ? other.value : other;
      if (typeof raw === 'number' && unknown.number !== null) return unknown.number === raw;
      if (typeof raw === 'boolean' && unknown.truth !== null) return unknown.truth === raw;
      if (typeof raw === 'string' && (unknown.text !== null || unknown.not.has(raw))) return unknown.text === raw;
      if (typeof raw === 'number' && !Number.isFinite(raw)) return false;
      const same = this.world.pick(2) === 1;
      if (typeof raw === 'string') {
        if (same) this.world.set(unknown, 'text', raw);
        else this.refuse(unknown, raw);
      }
      if (same && typeof raw === 'number') this.world.set(unknown, 'number', raw);
      if (typeof raw === 'boolean') this.world.set(unknown, 'truth', same ? raw : !raw);
      this.condition(unknown, this.source(node), node.line, same, false, typeof raw === 'string' || typeof raw === 'number');
      for (const side of [a, b]) {
        if (side instanceof Unknown && side.asks) this.world.vet(side.asks.roots, side.asks.how);
      }
      return same;
    }
    const left = a instanceof Marked ? a.value : a;
    const right = b instanceof Marked ? b.value : b;
    if (typeof left === 'number' || typeof right === 'number') this.compared = union(this.compared, this.roots(a), this.roots(b));
    return left === right;
  }

  private hasType(hostile: Hostile, name: string): boolean {
    if (hostile.kind) return hostile.kind === name || (name === 'userdata' && ['Instance', 'Vector3', 'CFrame'].includes(hostile.kind));
    if (hostile.not.has(name)) return false;
    if (this.world.pick(2) === 1) {
      this.refuse(hostile, name);
      return false;
    }
    const kinds: HostileKind[] = ['number', 'string', 'boolean', 'table', 'Instance', 'Vector3', 'CFrame', 'nil'];
    return this.settle(hostile, kinds.find((kind) => kind === name) ?? 'other');
  }

  private compare(op: string, a: Value, b: Value, node: Expr): boolean {
    const test = (x: number, y: number) => (op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y);
    const [textA, textB] = [this.text(a), this.text(b)];
    if (textA !== null && textB !== null && typeof this.raw(a) === 'string') return test(textA < textB ? -1 : textA > textB ? 1 : 0, 0);

    const open = (value: Value): value is Unknown => value instanceof Unknown && value.number === null;
    if (open(a) && open(b)) this.world.numberOf(b);
    if (open(a) || open(b)) {
      const isLeft = open(a);
      const unknown = (isLeft ? a : b) as Unknown;
      const known = this.number(isLeft ? b : a);
      if (!known) throw new Fault('attempt to compare a number with something else');
      const at = (n: number) => (isLeft ? test(n, known.n) : test(known.n, n));
      const options = [DEFAULT_NUMBER];
      // The attacker's own number does not change how much they have.
      if (known.roots.size === 0) {
        const other = [known.n - 1, known.n + 1].find((n) => at(n) !== at(DEFAULT_NUMBER));
        if (other !== undefined) options.push(other);
      }
      const choice = options[this.world.pick(options.length)]!;
      this.world.set(unknown, 'number', this.world.overrides.get(unknown.path) ?? choice);
      this.condition(unknown, this.source(node), node.line, at(unknown.number!), false);
      if (unknown.asks) this.world.vet(unknown.asks.roots, unknown.asks.how);
      this.compared = union(this.compared, known.roots, unknown.roots);
      return at(unknown.number!);
    }
    const [x, y] = [this.number(a), this.number(b)];
    if (!x || !y) throw new Fault('attempt to compare a number with something else');
    this.compared = union(this.compared, x.roots, y.roots);
    return test(x.n, y.n);
  }

  raw(value: Value): Value {
    return value instanceof Marked ? value.value : value;
  }

  arithmetic(op: string, a: Value, b: Value): Value {
    if (this.isVector(a) || this.isVector(b)) {
      const result = new Unknown(`(${this.name(a)} ${op} ${this.name(b)})`, 'math');
      result.roots = union(this.roots(a), this.roots(b));
      result.about = union(this.about(a), this.about(b));
      return result;
    }
    const [x, y] = [this.number(a), this.number(b)];
    if (!x || !y) throw new Fault('attempt to perform arithmetic on something that is not a number');
    const [n, m] = [x.n, y.n];
    const value =
      op === '+' ? n + m : op === '-' ? n - m : op === '*' ? n * m : op === '/' ? n / m :
      op === '//' ? Math.floor(n / m) : op === '%' ? n - Math.floor(n / m) * m : n ** m;
    return mark(value, union(x.roots, y.roots));
  }

  name(value: Value): string {
    if (value instanceof Unknown) return value.path;
    if (value instanceof Hostile) return value.root.name;
    if (value instanceof Table) return value.name || 'table';
    return this.text(value) ?? '?';
  }

  // Reading and writing fields

  /** Using what a search returned only works when it found something: the name the attacker sent exists. */
  confirm(found: Value): void {
    if (found instanceof Unknown && found.asks?.how === 'lookup') this.world.vet(found.asks.roots, 'lookup');
  }

  remove(object: Unknown): void {
    this.world.set(object, 'gone', true);
  }

  index(object: Value, key: Value, node: Expr): Value {
    if (object instanceof Marked || typeof object === 'string') return null;
    if (object instanceof Hostile) return this.hostileIndex(object, key);
    if (object instanceof Table) return this.tableIndex(object, key, node);
    if (!(object instanceof Unknown)) {
      throw new Fault(`attempt to index ${object === null ? 'nil' : typeof object} with '${this.name(key)}'`);
    }
    this.confirm(object);
    if (key instanceof Hostile && key.text === null && key.number === null) {
      const id = `?${key.root.name}`;
      const found = this.child(object, id, `${object.path}[${key.root.name}]`, 'index');
      if (found instanceof Unknown && !found.asks) this.world.set(found, 'asks', { roots: key.roots, how: 'lookup' });
      return found;
    }
    const plain = key instanceof Hostile ? key.text ?? key.number : this.raw(key);
    if (plain === null) return null;
    const dynamic = typeof plain !== 'string';
    const path = dynamic ? `${object.path}[${this.name(plain)}]` : `${object.path}.${plain}`;
    const result = this.child(object, plain as Key, path, dynamic ? 'index' : 'field');
    if ((key instanceof Marked || key instanceof Hostile) && result instanceof Unknown && !result.asks) {
      this.world.set(result, 'asks', { roots: key.roots, how: 'lookup' });
    }
    return result;
  }

  /** A name that came from saved data, used to look for something in a table of the game: it is one of the names there. */
  private savedKey(key: Unknown, table: Table): Value {
    if (key.text !== null) return key.text;
    if (table.map.has(key) || table.born !== 0) return key;
    for (const name of table.map.keys()) {
      if (typeof name !== 'string' || key.not.has(name)) continue;
      if (this.world.pick(2) === 1) return key;
      this.world.set(key, 'text', name);
      return name;
    }
    return key;
  }

  private tableIndex(table: Table, key: Value, node: Expr): Value {
    let plain = this.raw(key);
    if (key instanceof Hostile) plain = this.hostileKey(key, table);
    if (key instanceof Unknown) plain = this.savedKey(key, table);
    if (plain === null) return null;
    const found = table.map.get(plain as Key);
    if (found !== undefined) {
      if (table.born === 0) this.world.vet(this.roots(key), 'lookup');
      return found;
    }
    const inherit = table.meta?.map.get('__index');
    if (inherit instanceof Table) return this.tableIndex(inherit, key, node);
    if (inherit instanceof Closure) return this.call(inherit, [table, key], node.line)[0] ?? null;
    if (table.taken.has(plain as Key)) return null;
    if (table.open || (table.born === 0 && isPlayerKey(this, plain) && this.world.pick(2) === 1)) {
      const child = new Unknown(`${table.name || 'data'}${typeof plain === 'string' ? `.${plain}` : `[${this.name(plain)}]`}`, 'field');
      this.world.put(table.map, plain as Key, child);
      return child;
    }
    return null;
  }

  /** The attacker reads the game's own files, so they know which keys exist. */
  private hostileKey(key: Hostile, table: Table): Value {
    if (key.text !== null) return key.text;
    const keys = [...table.map.keys()];
    const texts = keys.filter((k): k is string => typeof k === 'string');
    const usesNumbers = keys.some((k) => typeof k === 'number');
    if (key.kind === 'number' || (key.kind === null && usesNumbers && texts.length === 0)) {
      return this.raw(this.hostileNumber(key));
    }
    if (!this.settle(key, 'string') || texts.length === 0) return key.kind === 'string' ? key : null;
    const choice = this.world.pick(Math.min(texts.length, 5) + 1);
    if (choice < Math.min(texts.length, 5)) this.world.set(key, 'text', texts[choice]!);
    return key.text ?? key;
  }

  private hostileIndex(hostile: Hostile, key: Value): Value {
    const name = key instanceof Hostile ? key.text ?? '?' : this.raw(key);
    if (typeof name !== 'string' && typeof name !== 'number') return null;
    if (hostile.kind === null) {
      if (typeof name === 'string' && INSTANCE_MEMBERS.has(name) && !hostile.not.has('Instance')) this.settle(hostile, 'Instance');
      else if (typeof name === 'string' && VECTOR_MEMBERS.has(name) && !hostile.not.has('Vector3')) this.settle(hostile, 'Vector3');
      else if (hostile.not.has('table')) this.settle(hostile, 'Instance');
      else this.settle(hostile, this.world.pick(2) === 0 || hostile.not.has('Instance') ? 'table' : 'Instance');
    }
    if (hostile.kind === 'string') return null;
    if (hostile.kind === 'table') return this.field(hostile, name);
    if (hostile.kind === 'Instance' || hostile.kind === 'Vector3' || hostile.kind === 'CFrame') {
      return this.child(this.body(hostile), name, `${hostile.root.name}.${name}`, 'field');
    }
    throw new Fault(`attempt to index ${hostile.kind} with '${name}'`);
  }

  field(hostile: Hostile, name: string | number): Hostile {
    let field = hostile.fields.get(name);
    if (!field) {
      field = new Hostile({ name: `${hostile.root.name}${typeof name === 'number' ? `[${name}]` : `.${name}`}`, vetted: null });
      hostile.fields.set(name, field);
      this.world.remember(() => hostile.fields.delete(name));
    }
    return field;
  }

  effect(kind: Effect['kind'], label: string, line: number, more: Partial<Effect> = {}): void {
    if (this.world.phase !== 'attack') return;
    this.world.effects.push({
      kind, label, line, file: this.file?.path ?? '', worth: false, before: null, after: null, field: null, owner: null, relative: false,
      roots: NONE, keyRoots: NONE, about: NONE, clock: this.world.clock, again: this.world.repeating, ...more,
    });
  }

  /** Writes a field and takes note of it when it belongs to the game, not to the handler. */
  write(object: Value, key: Value, value: Value, label: string, line: number, relative = false): void {
    if (object === null) throw new Fault(`attempt to index nil with '${this.name(key)}'`);
    if (!(object instanceof Table || object instanceof Unknown || object instanceof Hostile)) throw new Fault('attempt to index this');
    if (object instanceof Hostile) {
      if (this.hostileIndex(object, key) instanceof Hostile) return;
      const target = this.body(object);
      const isRemoval = this.raw(key) === 'Parent' && value === null;
      this.effect(isRemoval ? 'destroy' : 'edit', label, line, { about: object.roots, roots: this.roots(value) });
      if (isRemoval) this.remove(target);
      return this.world.put(target.children, this.raw(key) as Key, value);
    }
    if (object instanceof Unknown) this.confirm(object);
    let plain: Value = this.raw(key);
    if (key instanceof Hostile && key.kind === null) this.settle(key, 'string');
    if (key instanceof Hostile) plain = key.kind === 'number' ? this.raw(this.hostileNumber(key)) : key.text ?? key;
    if (plain === null) throw new Fault('table index is nil');
    if (typeof plain === 'number' && Number.isNaN(plain)) throw new Fault('table index is NaN');

    const map = object instanceof Table ? object.map : object.children;
    const current = map.get(plain as Key) ?? null;
    const before = this.raw(current instanceof Unknown && current.number !== null ? current.number : current);
    const subject = plain === 'Value' ? `${this.name(object)} ${label}` : typeof plain === 'string' ? plain : this.name(object);
    const worth = isWorth(subject) || (plain === 'Value' && /leaderstats/i.test(this.name(object)));
    let stored = value;
    if (value instanceof Hostile && value.kind === null) {
      if (worth || typeof before === 'number') stored = this.hostileNumber(value);
      else this.world.set(value, 'present', true);
    } else if (value instanceof Hostile && value.kind === 'number') stored = this.hostileNumber(value);
    if (object instanceof Unknown && object.className === 'IntValue' && plain === 'Value') {
      const number = this.raw(stored);
      if (typeof number === 'number') stored = mark(Number.isFinite(number) ? Math.round(number) : 0, this.roots(value));
    }
    const after = this.raw(stored);
    const stays = object instanceof Table ? object.born < this.world.run : object.fresh !== this.world.run;
    if (stays) {
      const isRemoval = plain === 'Parent' && value === null;
      const about = object instanceof Unknown ? object.about : NONE;
      this.effect(isRemoval ? 'destroy' : about.size > 0 ? 'edit' : 'write', label, line, {
        worth,
        before: typeof before === 'number' ? before : typeof after === 'number' && object instanceof Unknown ? DEFAULT_NUMBER : null,
        after: typeof after === 'number' ? after : null,
        field: current instanceof Unknown ? current.path : object instanceof Unknown ? `${object.path}.${String(plain)}` : null,
        owner: object,
        relative,
        roots: this.roots(value),
        keyRoots: this.roots(key),
        about,
      });
    }
    this.world.put(map, plain as Key, stored, object as Table | Unknown);
    // What was in the saved data is not there anymore, so it is not made up again.
    if (plain === 'Parent' && value !== null && !stays) this.world.answered = true;
    if (value === null && plain !== 'Parent') this.world.take(object as Table | Unknown, plain as Key);
    if (plain === 'Parent' && value === null && object instanceof Unknown) this.remove(object);
    if (plain === 'Parent' && value instanceof Unknown && object instanceof Unknown) {
      const name = this.text(object.children.get('Name') ?? null) ?? object.last;
      this.world.put(value.children, name, object);
      if (value.path) this.world.set(object, 'path', `${value.path}.${name}`);
    }
    if (value instanceof Table && !value.name) value.name = this.name(plain);
  }

  // Expressions

  evaluate(node: Expr, scope: Scope): Value {
    switch (node.kind) {
      case 'call': return this.evaluateCall(node, scope)[0] ?? null;
      case 'vararg': return scope.varargs[0] ?? null;
      case 'nil': return null;
      case 'boolean': case 'number': case 'string': return node.value;
      case 'group': return this.evaluate(node.value, scope);
      case 'name': return this.read(node.name, scope);
      case 'index': return this.index(this.evaluate(node.object, scope), this.evaluate(node.key, scope), node);
      case 'function': {
        const closure = new Closure(node, scope);
        if (this.world.phase === 'setup') this.closures.set(node, closure);
        return closure;
      }
      case 'interpolated': {
        const values = node.parts.map((part) => (typeof part === 'string' ? part : this.evaluate(part, scope)));
        return this.join(values);
      }
      case 'unary': return this.unary(node.op, this.evaluate(node.value, scope), node);
      case 'binary': return this.binary(node, scope);
      case 'choice':
        for (const clause of node.clauses) {
          if (this.truthy(this.evaluate(clause.condition, scope), clause.condition)) return this.evaluate(clause.value, scope);
        }
        return this.evaluate(node.otherwise, scope);
      case 'table': {
        const table = this.table();
        let position = 1;
        node.items.forEach((item, i) => {
          if (item.key) {
            const key = this.raw(this.evaluate(item.key, scope));
            const value = this.evaluate(item.value, scope);
            if (key !== null && value !== null) table.map.set(key as Key, value);
            if (value instanceof Table && !value.name && typeof key === 'string') value.name = key;
          } else {
            const values = i === node.items.length - 1 ? this.many(item.value, scope) : [this.evaluate(item.value, scope)];
            for (const value of values) {
              if (value !== null) table.map.set(position, value);
              position++;
            }
          }
        });
        return table;
      }
    }
  }

  join(values: Value[]): Value {
    for (const value of values) {
      // Unwritten text is still whatever the attacker wants after it is joined with something else.
      if (value instanceof Hostile && value.text === null && (value.kind === null || value.kind === 'string')) {
        this.settle(value, 'string');
        this.world.set(value.root, 'text', true);
      }
    }
    const text = values.map((value) => this.text(value) ?? `<${this.name(value)}>`).join('');
    return mark(text, union(...values.map((value) => this.roots(value))));
  }

  private read(name: string, scope: Scope): Value {
    const cell = scope.find(name);
    if (cell) return cell.value;
    const known = this.globals.get(name);
    if (known !== undefined) return known;
    const unknown = new Unknown(name, 'global');
    this.globals.set(name, unknown);
    return unknown;
  }

  /** Every value of an expression: a call can give more than one. */
  many(node: Expr, scope: Scope): Value[] {
    if (node.kind === 'call') return this.evaluateCall(node, scope);
    if (node.kind === 'vararg') return scope.varargs;
    return [this.evaluate(node, scope)];
  }

  private all(nodes: Expr[], scope: Scope): Value[] {
    return nodes.flatMap((node, i) => (i === nodes.length - 1 ? this.many(node, scope) : [this.evaluate(node, scope)]));
  }

  private unary(op: string, value: Value, node: Expr): Value {
    if (op === 'not') return !this.truthy(value, node);
    if (op === '-') {
      if (this.isVector(value)) return this.arithmetic('*', value, -1);
      const number = this.number(value);
      if (!number) throw new Fault('attempt to perform arithmetic on something that is not a number');
      return mark(-number.n, number.roots);
    }
    return this.length(value);
  }

  length(value: Value): Value {
    if (value instanceof Table) return value.length();
    if (value instanceof Hostile) {
      if (value.kind === null) this.settle(value, value.not.has('string') ? 'table' : 'string');
      if (value.kind === 'table') return new Marked(1, value.roots);
      if (value.kind !== 'string') throw new Fault(`attempt to get length of a ${value.kind}`);
      if (value.text !== null) return value.text.length;
      if (value.size === null) this.world.set(value, 'size', [8, LONG_TEXT][this.world.pick(2)]!);
      return value.size;
    }
    if (value instanceof Unknown) return this.child(value, '#', `#${value.path}`, 'field');
    const text = this.text(value);
    if (text === null) throw new Fault('attempt to get length of something without one');
    return text.length;
  }

  private binary(node: Expr & { kind: 'binary' }, scope: Scope): Value {
    const left = this.evaluate(node.left, scope);
    if (node.op === 'and') return this.truthy(left, node.left) ? this.evaluate(node.right, scope) : left;
    if (node.op === 'or') return this.truthy(left, node.left) ? left : this.evaluate(node.right, scope);
    const right = this.evaluate(node.right, scope);
    if (node.op === '==') return this.equals(left, right, node);
    if (node.op === '~=') return !this.equals(left, right, node);
    if (node.op === '..') return this.join([left, right]);
    if (['<', '<=', '>', '>='].includes(node.op)) return this.compare(node.op, left, right, node);
    return this.arithmetic(node.op, left, right);
  }

  // Calls

  private evaluateCall(node: CallExpr, scope: Scope): Value[] {
    this.world.tick(node.line);
    const target = this.evaluate(node.callee, scope);
    const args = this.all(node.args, scope);
    this.world.line = node.line;
    this.world.node = node.args[0] ?? node;
    if (this.world.phase === 'setup') this.noticeHandlers(node, target, args);
    if (node.method === null) return this.call(target, args, node.line, this.source(node.callee));
    if (target instanceof Table || target === null) {
      const method = this.index(target, node.method, node);
      return this.call(method, [target, ...args], node.line, this.source(node.callee) + `:${node.method}`);
    }
    return callMethod(this, target, node.method, args, node, this.source(node.callee));
  }

  private noticeHandlers(node: CallExpr, target: Value, args: Value[]): void {
    const handler = args.find((arg) => arg instanceof Closure);
    const named = args.find((arg) => typeof arg === 'string');
    const isWrapper = named !== undefined && handler instanceof Closure && PLAYER.test(handler.fn.params[0] ?? '') &&
      words(this.source(node.callee)).some((word) => NETWORK.has(word));
    const signal = [target, ...args].find((value) => value instanceof Unknown && value.last === 'OnServerEvent') ??
      this.eventName(node) ?? (isWrapper ? named : undefined);
    if (signal && handler) {
      this.registrations.push({ signal, handler, file: this.file.path, line: node.line, start: node.start, kind: 'RemoteEvent' });
    }
    if (handler && [target, ...args].some((value) => value instanceof Unknown && value.last === 'PlayerAdded')) this.joined.push(handler);
  }

  /** The remote's name in the code, for remotes that were replaced by something else, such as a stand-in for tests. */
  private eventName(node: CallExpr): string | undefined {
    const event = [node.callee, ...node.args].find((part) => part.kind === 'index' && part.key.kind === 'string' && part.key.value === 'OnServerEvent');
    return event && this.source((event as IndexExpr).object).replace(/^.*[.:]/, '');
  }

  call(fn: Value, args: Value[], line: number, label = ''): Value[] {
    if (fn instanceof Closure) return this.invoke(fn, args, line);
    if (fn instanceof Native) return fn.run(args, line);
    if (fn instanceof Unknown) return [callUnknown(this, fn, args, line, label || fn.path)];
    const meta = fn instanceof Table ? fn.meta?.map.get('__call') : undefined;
    if (meta) return this.call(meta, [fn, ...args], line, label);
    throw new Fault(`attempt to call ${fn === null ? 'nil' : 'something that is not a function'}`);
  }

  invoke(closure: Closure, args: Value[], line: number): Value[] {
    const { fn } = closure;
    if (this.world.depth > 60) throw new Fault('stack overflow');
    const scope = new Scope(closure.scope, closure.scope.file, fn.variadic ? args.slice(fn.params.length) : []);
    fn.params.forEach((name, i) => scope.vars.set(name, { value: args[i] ?? null }));
    this.world.tick(line);
    this.world.depth++;
    this.files.push(closure.scope.file);
    try {
      const signal = this.block(fn.body, scope);
      return signal?.kind === 'return' ? signal.values : [];
    } finally {
      this.files.pop();
      this.world.depth--;
    }
  }

  // Statements

  /** Runs code that has to survive errors: what matters is getting to the handlers. Only code that refuses to run outside Studio stops there. */
  /** The last code to run gave up because this is not Studio. */
  refusedLive = false;

  patiently(body: Stmt[], scope: Scope): Value {
    this.files.push(scope.file);
    let result: Value = null;
    this.refusedLive = false;
    for (const statement of body) {
      this.world.steps = 0;
      try {
        const signal = this.execute(statement, scope);
        if (signal?.kind === 'return') result = signal.values[0] ?? null;
        this.refusedLive = signal?.kind === 'return' && this.isStudioOnly(statement);
        if (this.refusedLive) break;
      } catch (error) {
        if (!(error instanceof Fault || error instanceof Stop)) throw error;
        this.refusedLive = this.isStudioOnly(statement);
        if (this.refusedLive) break;
        if (statement.kind === 'local') {
          for (const name of statement.names) if (!scope.vars.has(name)) scope.vars.set(name, { value: new Unknown(name, 'global') });
        }
      }
    }
    this.files.pop();
    return result;
  }

  block(body: Stmt[], scope: Scope): Signal | undefined {
    for (const statement of body) {
      const signal = this.execute(statement, scope);
      if (signal) return signal;
    }
    return undefined;
  }

  private assign(target: Expr, value: Value, scope: Scope, relative = false): void {
    if (target.kind === 'name') {
      const cell = scope.find(target.name);
      if (value instanceof Table && !value.name) value.name = target.name;
      if (cell) this.world.set(cell, 'value', value);
      else this.globals.set(target.name, value);
      return;
    }
    const { object: objectNode, key: keyNode } = target as IndexExpr;
    const object = this.evaluate(objectNode, scope);
    const key = this.evaluate(keyNode, scope);
    if (this.world.phase === 'setup' && value instanceof Closure && key === 'OnServerInvoke') {
      this.registrations.push({
        signal: object, handler: value, file: this.file.path, line: target.line, start: target.start, kind: 'RemoteFunction',
      });
    }
    this.write(object, key, value, this.source(target), target.line, relative);
  }

  execute(node: Stmt, scope: Scope): Signal | undefined {
    this.world.tick(node.line);
    switch (node.kind) {
      case 'local': {
        const values = this.all(node.values, scope);
        node.names.forEach((name, i) => {
          let value = values[i] ?? null;
          const source = node.values[i];
          if (value instanceof Table && !value.name) value.name = name;
          // An empty table that nothing fills is filled by code that is not here.
          if (source?.kind === 'table' && source.items.length === 0 && this.world.phase === 'setup' && !scope.file.written.has(name)) {
            value = new Unknown(name, 'global');
          }
          scope.vars.set(name, { value });
        });
        return;
      }
      case 'function-local': {
        const cell = { value: null as Value };
        scope.vars.set(node.name, cell);
        cell.value = this.evaluate(node.value, scope);
        return;
      }
      case 'assign': {
        const values = this.all(node.values, scope);
        node.targets.forEach((target, i) => this.assign(target, values[i] ?? null, scope));
        return;
      }
      case 'compound': {
        const current = this.evaluate(node.target, scope);
        const value = this.evaluate(node.value, scope);
        const result = node.op === '..' ? this.join([current, value]) : this.arithmetic(node.op, current, value);
        this.assign(node.target, result, scope, true);
        return;
      }
      case 'expression':
        this.many(node.value, scope);
        return;
      case 'do': return this.block(node.body, new Scope(scope, scope.file, scope.varargs));
      case 'if': {
        const from = this.world.conditions.length;
        for (const clause of node.clauses) {
          if (this.truthy(this.evaluate(clause.condition, scope), clause.condition)) {
            return this.block(clause.body, new Scope(scope, scope.file, scope.varargs));
          }
        }
        if (node.otherwise) return this.block(node.otherwise, new Scope(scope, scope.file, scope.varargs));
        if (node.clauses.length > 1) {
          const asked = this.world.conditions.slice(from).flatMap(({ compared }) => compared ?? []);
          if (new Set(asked).size < asked.length) this.world.unlisted = true;
        }
        return undefined;
      }
      case 'return': return { kind: 'return', values: this.all(node.values, scope) };
      case 'break': case 'continue': return { kind: node.kind };
      case 'while': case 'repeat': return this.loop(node, scope);
      case 'range': return this.range(node, scope);
      case 'each': return this.each(node, scope);
    }
  }

  private inLoop(body: Stmt[], scope: Scope): Signal | undefined | 'stop' {
    const signal = this.block(body, scope);
    if (signal?.kind === 'break') return 'stop';
    return signal?.kind === 'return' ? signal : undefined;
  }

  private loop(node: Stmt & { kind: 'while' | 'repeat' }, scope: Scope): Signal | undefined {
    const { yields } = this.world;
    for (let turn = 0; ; turn++) {
      this.compared = NONE;
      const inner = new Scope(scope, scope.file, scope.varargs);
      if (node.kind === 'while' && !this.truthy(this.evaluate(node.condition, scope), node.condition)) return;
      const signal = this.inLoop(node.body, inner);
      if (signal === 'stop') return;
      if (signal) return signal;
      if (node.kind === 'repeat' && this.truthy(this.evaluate(node.condition, inner), node.condition)) return;
      const waits = this.world.yields > yields;
      if (this.world.phase === 'setup' && turn > 2) {
        if (waits) throw new Stop('parked', this.file.path, node.line);
        return;
      }
      if (waits && turn > 20) return;
      if (turn > 3000) throw this.compared.size > 0 ? new Stop('freeze', this.file.path, node.line, this.compared) : new Stop('budget', this.file.path, node.line);
    }
  }

  private range(node: Stmt & { kind: 'range' }, scope: Scope): Signal | undefined {
    const [from, to, step] = [node.from, node.to, node.step].map((part) => (part ? this.number(this.evaluate(part, scope)) : { n: 1, roots: NONE }));
    if (!from || !to || !step) throw new Fault("'for' limit must be a number");
    const turns = Math.floor((to.n - from.n) / step.n) + 1;
    const roots = union(from.roots, to.roots, step.roots);
    const { yields } = this.world;
    for (let turn = 0; turn < turns; turn++) {
      const inner = new Scope(scope, scope.file, scope.varargs);
      inner.vars.set(node.name, { value: from.n + turn * step.n });
      const signal = this.inLoop(node.body, inner);
      if (signal === 'stop') return;
      if (signal) return signal;
      const waits = this.world.yields > yields;
      if (!waits && turns >= 1e8 && turn > 2) {
        throw new Stop(roots.size > 0 ? 'freeze' : 'budget', this.file.path, node.line, roots);
      }
      if (turn > (waits || this.world.phase === 'setup' ? 20 : 500)) return;
    }
    return;
  }

  private each(node: Stmt & { kind: 'each' }, scope: Scope): Signal | undefined {
    const values = this.all(node.values, scope);
    let source = values[0] ?? null;
    if (source instanceof Native && source.name === 'next') source = values[1] ?? null;
    const run = (items: Value[]) => {
      const inner = new Scope(scope, scope.file, scope.varargs);
      node.names.forEach((name, i) => inner.vars.set(name, { value: items[i] ?? null }));
      return this.inLoop(node.body, inner);
    };
    if (source === null) throw new Fault('attempt to iterate over a nil value');
    if (source instanceof Table) {
      for (const [key, value] of [...source.map].slice(0, 200)) {
        const signal = run([key, value]);
        if (signal === 'stop') return;
        if (signal) return signal;
      }
      return;
    }
    if (source instanceof Closure || source instanceof Native) {
      for (let turn = 0; turn < 50; turn++) {
        const items = this.call(source, [values[1] ?? null, values[2] ?? null], node.line);
        if ((items[0] ?? null) === null) return;
        const signal = run(items);
        if (signal === 'stop') return;
        if (signal) return signal;
      }
      return;
    }
    let items: Value[];
    if (source instanceof Hostile) {
      if (!this.settle(source, 'table')) throw new Fault(`attempt to iterate over a ${source.kind} value`);
      items = [this.field(source, '?key'), this.field(source, '?value')];
    } else if (source instanceof Unknown) {
      const key = this.child(source, '?key', `${source.path}.key`, 'index');
      items = [key, this.child(source, '?each', `${source.path}[${node.names[0]}]`, 'index')];
    } else throw new Fault('attempt to iterate over this');
    const signal = run(items);
    return signal === 'stop' ? undefined : signal;
  }
}
