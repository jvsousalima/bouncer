import type { CallExpr } from '../luau/ast.js';
import type { Interpreter } from './interpreter.js';
import {
  Closure, Hostile, isWorth, mark, Marked, Native, NONE, Table, TypeOf, union, Unknown, words, type Key, type Roots, type Value,
} from './values.js';
import { Fault, Stop, type Action } from './world.js';

export const INSTANCE_MEMBERS = new Set([
  'Parent', 'Name', 'ClassName', 'Position', 'CFrame', 'Character', 'Humanoid', 'HumanoidRootPart', 'Health', 'MaxHealth',
  'UserId', 'Team', 'Size', 'Anchored', 'CanCollide', 'Transparency', 'PrimaryPart', 'WorldPosition', 'Backpack',
  'leaderstats', 'Head', 'DisplayName', 'Handle', 'AssemblyLinearVelocity', 'WalkSpeed',
]);
export const VECTOR_MEMBERS = new Set(['X', 'Y', 'Z', 'Magnitude', 'Unit', 'LookVector']);
export const TEXT_METHODS = new Set([
  'len', 'sub', 'lower', 'upper', 'rep', 'format', 'find', 'match', 'gmatch', 'gsub', 'split', 'byte', 'reverse',
]);
const INSTANCE_METHODS = new Set([
  'FindFirstChild', 'WaitForChild', 'FindFirstChildOfClass', 'FindFirstChildWhichIsA', 'FindFirstAncestor',
  'FindFirstAncestorOfClass', 'FindFirstAncestorWhichIsA', 'IsA', 'IsDescendantOf', 'IsAncestorOf', 'GetAttribute',
  'SetAttribute', 'GetAttributes', 'HasTag', 'AddTag', 'RemoveTag', 'GetChildren', 'GetDescendants', 'Destroy', 'Remove',
  'ClearAllChildren', 'Clone', 'TakeDamage', 'PivotTo', 'GetPivot', 'Kick', 'MoveTo', 'GetFullName', 'SetPrimaryPartCFrame',
  'BreakJoints', 'ApplyImpulse', 'SetNetworkOwner', 'UnequipTools', 'EquipTool', 'LoadCharacter', 'GetPropertyChangedSignal',
]);
const VECTOR_TYPES = new Set([
  'Vector3', 'Vector2', 'CFrame', 'UDim2', 'UDim', 'Color3', 'Ray', 'Region3', 'NumberRange', 'TweenInfo', 'ColorSequence',
  'NumberSequence', 'Rect', 'BrickColor', 'vector',
]);
const GRANTS = new Set(['add', 'give', 'grant', 'award', 'increment', 'inc', 'reward', 'set', 'change', 'adjust', 'update', 'modify', 'deposit']);
const STORAGE = new Set(['inventory', 'items', 'pets', 'weapons', 'skins', 'badges', 'owned', 'unlocked', 'unlocks', 'tools', 'cosmetics']);
/** 4242 is the UserId of the attacker in the simulated game. */
const USER_ID = 4242;


export const isPlayerKey = (vm: Interpreter, key: Value): boolean =>
  key === vm.player || key === USER_ID || (typeof key === 'string' && key.includes(String(USER_ID)));

const ids = new WeakMap<object, number>();
let lastId = 0;
function idOf(value: Value): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (value instanceof Marked) return `~${String(value.value)}`;
  if (!ids.has(value)) ids.set(value, ++lastId);
  return `#${ids.get(value)}`;
}

/** The attacker's values inside the arguments of a call, including the ones inside new tables. */
function reach(vm: Interpreter, values: Value[], depth = 0): Roots {
  return union(...values.map((value) => {
    if (value instanceof Table && depth < 3) return reach(vm, [...value.map.values()], depth + 1);
    return union(vm.roots(value), vm.about(value));
  }));
}

/** Text the attacker wrote freely, without having to match anything the server knows. */
export function freeText(vm: Interpreter, values: Value[], depth = 0): Roots {
  return union(...values.map((value) => {
    if (value instanceof Table && depth < 3) return freeText(vm, [...value.map.values()], depth + 1);
    if (value instanceof Hostile) return value.kind === 'string' && value.text === null && value.number === null ? value.roots : NONE;
    if (value instanceof Marked && typeof value.value === 'string') return new Set([...value.roots].filter((root) => root.text));
    return NONE;
  }));
}

function numberEffect(vm: Interpreter, kind: Action, label: string, line: number, values: Value[], about: Roots): void {
  for (const value of values) {
    if (value instanceof Hostile && (value.kind === null || value.kind === 'number')) vm.hostileNumber(value);
    const amount = value instanceof Hostile ? { n: value.number, roots: value.roots } : value instanceof Marked ? { n: value.value, roots: value.roots } : { n: value, roots: NONE };
    if (typeof amount?.n === 'number') vm.effect(kind, label, line, { after: amount.n, roots: amount.roots, about, worth: true });
  }
}

/** A call to code that is not available. Its name is the only hint of what it does. */
export function callUnknown(vm: Interpreter, fn: Unknown, args: Value[], line: number, label: string): Value {
  const { world } = vm;
  const name = words(fn.last);
  const namespace = fn.parent?.path ?? '';
  if (VECTOR_TYPES.has(namespace)) {
    const result = new Unknown(`(${fn.path})`, 'math');
    result.roots = union(...args.map((arg) => vm.roots(arg)));
    result.about = union(...args.map((arg) => vm.about(arg)));
    result.truth = true;
    return result;
  }
  if (fn.path === 'Instance.new') {
    const instance = new Unknown(`${vm.text(args[0] ?? null) ?? 'Instance'}`, 'math');
    instance.truth = true;
    instance.fresh = world.run;
    instance.className = vm.text(args[0] ?? null);
    if (args[1] instanceof Unknown) vm.write(instance, 'Parent', args[1], label, line);
    return instance;
  }
  if (fn.path === 'loadstring' || fn.path === 'require') {
    const roots = union(...args.map((arg) => vm.roots(arg)));
    if (roots.size > 0) vm.effect('code', label, line, { roots });
  }
  if (name.some((word) => GRANTS.has(word)) && name.some(isWorth)) numberEffect(vm, 'grant', label, line, args, NONE);
  else if (name.some((word) => word === 'damage' || word === 'hurt')) {
    numberEffect(vm, 'damage', label, line, args, union(...args.map((arg) => (arg instanceof Hostile || arg instanceof Unknown ? vm.about(arg) : NONE))));
  }

  const roots = reach(vm, args);
  if (roots.size > 0 && fn.origin !== 'math') world.blind.add(label);
  if (world.phase === 'attack') {
    for (const arg of args) {
      // Code that receives a function usually calls it, such as an update of saved data.
      if (arg instanceof Closure) vm.invoke(arg, arg.fn.params.map((param) => vm.child(fn, `(${param})`, param, 'find')), line);
    }
  }
  if (/Async$/.test(fn.last)) world.pause(0.1);
  const key = `(${args.map(idOf).join()})`;
  const shown = args.map((arg) => (typeof arg === 'string' ? JSON.stringify(arg) : vm.name(arg))).join(', ');
  const known = fn.children.get(key);
  if (known !== undefined) return known;
  const result = new Unknown(`${fn.path}(${shown.slice(0, 60)})`, 'call', fn);
  if (roots.size > 0) result.asks = { roots, how: 'check' };
  world.put(fn.children, key, result);
  return result;
}

/** Methods of instances, services and everything else that lives in the engine. */
export function callMethod(vm: Interpreter, target: Value, method: string, args: Value[], node: CallExpr, source: string): Value[] {
  const { world } = vm;
  const { line } = node;
  const label = `${source}:${method}`;
  if (target instanceof Hostile) {
    if (target.kind === null) {
      if (INSTANCE_METHODS.has(method)) vm.settle(target, 'Instance');
      else if (TEXT_METHODS.has(method)) vm.settle(target, 'string');
    }
    if (target.kind === 'string') return textMethod(vm, target, method, args, line);
    if (!['Instance', 'Vector3', 'CFrame'].includes(target.kind ?? '')) throw new Fault(`attempt to call missing method '${method}'`);
  }
  const text = vm.text(target);
  if (text !== null) return textMethod(vm, target, method, args, line);
  const object = target instanceof Hostile ? vm.body(target) : target;
  if (!(object instanceof Unknown)) throw new Fault(`attempt to call missing method '${method}'`);

  vm.confirm(object);
  const first = args[0] ?? null;
  const about = object.about;
  const child = (name: string): Value => vm.child(object, name, `${object.path}.${name}`, 'find');
  const pointsAt = (kind: Action) => {
    if (about.size > 0) vm.effect(kind, label, line, { about });
  };
  switch (method) {
    case 'GetService': {
      const name = vm.text(first) ?? 'Service';
      const service = vm.child(object, name, name, 'field');
      if (service instanceof Unknown) service.truth = true;
      return [service];
    }
    case 'FindFirstChild': case 'WaitForChild': case 'FindFirstChildOfClass': case 'FindFirstChildWhichIsA':
    case 'FindFirstAncestor': case 'FindFirstAncestorOfClass': case 'FindFirstAncestorWhichIsA': {
      const name = vm.text(first);
      if (name !== null) return [child(name)];
      const found = vm.index(object, first, node);
      if (found instanceof Unknown && vm.roots(first).size > 0) world.set(found, 'about', union(found.about, vm.roots(first)));
      return [found];
    }
    case 'IsA': {
      if (!(target instanceof Hostile)) return [true];
      const wanted = vm.text(first) ?? '';
      if (target.className !== null) return [target.className === wanted || (wanted === 'BasePart' && /Part$/.test(target.className))];
      const yes = world.pick(2) === 0;
      if (yes) world.set(target, 'className', wanted);
      return [yes];
    }
    case 'IsDescendantOf': case 'IsAncestorOf': case 'HasTag': {
      const answer = world.pick(2) === 0;
      if (answer) world.vet(about, 'check');
      return [answer];
    }
    case 'GetAttribute': {
      const name = vm.text(first);
      return [name === null ? vm.index(object, first, node) : vm.child(object, `@${name}`, `${object.path}.@${name}`, 'find')];
    }
    case 'SetAttribute': {
      const name = vm.text(first);
      vm.write(object, name === null ? first : `@${name}`, args[1] ?? null, `${label}("${name ?? '…'}")`, line);
      return [];
    }
    case 'Connect': case 'Once': case 'ConnectParallel': return [new Unknown('connection', 'math')];
    case 'Wait': world.pause(1); return [child('waited')];
    case 'FireAllClients': case 'FireClient': case 'FireExcept': {
      world.answered = true;
      const toOthers = method !== 'FireClient' || first !== vm.player;
      const roots = freeText(vm, method === 'FireAllClients' ? args : args.slice(1));
      if (toOthers && roots.size > 0) vm.effect('broadcast', label, line, { roots });
      return [];
    }
    case 'InvokeClient': world.pause(1); return [new Unknown(`${label}()`, 'call')];
    case 'TakeDamage':
      if (first instanceof Unknown || (vm.roots(first).size === 0 && about.size > 0)) vm.effect('damage', label, line, { about });
      numberEffect(vm, 'damage', label, line, [first], about);
      return [];
    case 'Destroy': case 'Remove': case 'ClearAllChildren': case 'BreakJoints':
      pointsAt('destroy');
      if (method === 'Destroy' || method === 'Remove') vm.remove(object);
      return [];
    case 'Kick': pointsAt('kick'); return [];
    case 'PivotTo': case 'MoveTo': case 'SetPrimaryPartCFrame': case 'ApplyImpulse': case 'SetNetworkOwner': case 'AddTag':
    case 'LoadCharacter': case 'UnequipTools': pointsAt('edit'); return [];
    case 'Clone': {
      const copy = new Unknown(object.path, 'math');
      copy.fresh = world.run;
      copy.truth = true;
      return [copy];
    }
    case 'GetPlayers': case 'GetChildren': case 'GetDescendants': case 'GetTagged': case 'GetPartsInPart':
    case 'GetPartBoundsInBox': case 'GetPartBoundsInRadius': case 'GetTouchingParts': {
      if (method === 'GetPlayers') {
        const other = child('otherPlayer');
        return [vm.list(world.phase === 'setup' ? [vm.player] : [other, vm.player])];
      }
      return [vm.list([child(method === 'GetTagged' ? 'tagged' : 'child')])];
    }
    case 'GetPlayerFromCharacter': {
      if (first instanceof Unknown && first.path.startsWith('player.')) return [vm.player];
      const found = vm.child(object, `player:${idOf(first)}`, `playerOf(${vm.name(first)})`, 'find');
      if (found instanceof Unknown) world.set(found, 'about', vm.about(first));
      return [found];
    }
    case 'GetPlayerByUserId': {
      if (first === USER_ID) return [vm.player];
      const found = vm.child(object, `player:${idOf(first)}`, `playerWithId(${vm.name(first)})`, 'find');
      if (found instanceof Unknown) world.set(found, 'about', vm.roots(first));
      return [found];
    }
    case 'GetRankInGroup': case 'GetRankInGroupAsync': return [0];
    case 'IsInGroup': case 'IsInGroupAsync': case 'IsStudio': case 'IsClient': return [false];
    case 'GetRoleInGroup': case 'GetRoleInGroupAsync': return ['Guest'];
    case 'IsServer': return [true];
    case 'GetServerTimeNow': return [1.7e9 + world.clock];
    case 'FilterStringAsync': case 'GetNonChatStringForBroadcastAsync': case 'GetNonChatStringForUserAsync':
    case 'GetChatForUserAsync': case 'FilterStringForBroadcast':
      world.pause(0.1);
      return [new Unknown(label, 'math')];
    case 'GetAsync': case 'SetAsync': case 'UpdateAsync': case 'RemoveAsync': case 'IncrementAsync':
    case 'RequestAsync': case 'PostAsync': {
      const isHttp = /http/i.test(object.path);
      const roots = reach(vm, isHttp ? args.slice(0, 1) : [first]);
      const unchecked = new Set([...roots].filter((root) => root.vetted !== 'check'));
      if (unchecked.size > 0) vm.effect(isHttp ? 'url' : 'save', label, line, { roots: unchecked });
      const slot = `saved:${idOf(first)}`;
      // The value is read when the request gets there, not when the answer comes back.
      const saved = vm.child(object, slot, `${object.path}:${method}(${vm.name(first)})`, 'find');
      world.pause(0.1);
      if (method === 'UpdateAsync' && args[1] instanceof Closure && world.phase === 'attack') {
        vm.invoke(args[1], args[1].fn.params.map((param) => vm.child(object, `saved:${idOf(first)}:${param}`, param, 'find')), line);
      }
      if (method === 'IncrementAsync') numberEffect(vm, 'grant', label, line, [args[1] ?? null], NONE);
      if (method === 'SetAsync' && args[1] !== undefined && !isHttp) world.put(object.children, slot, args[1]);
      return [saved];
    }
  }
  const fn = vm.child(object, method, `${object.path}:${method}`, 'field');
  if (fn instanceof Closure) return vm.invoke(fn, [target, ...args], line);
  if (!(fn instanceof Unknown)) throw new Fault(`attempt to call missing method '${method}'`);
  const result = callUnknown(vm, fn, args, line, label);
  if (result instanceof Unknown && object.roots.size > 0) world.set(result, 'roots', union(result.roots, object.roots));
  return [result];
}

function textMethod(vm: Interpreter, target: Value, method: string, args: Value[], line: number): Value[] {
  const fn = (vm.globals.get('string') as Table).map.get(method);
  if (!(fn instanceof Native)) throw new Fault(`attempt to call missing method '${method}' of string`);
  return fn.run([target, ...args], line);
}

/** os.date in UTC. The same instant always gives the same text, so a daily reward can tell today from yesterday. */
function date(vm: Interpreter, format: string, at: number): Value {
  const day = new Date(at * 1000);
  if (Number.isNaN(day.getTime())) return new Unknown('os.date()', 'math');
  const yday = Math.floor((at - Date.UTC(day.getUTCFullYear(), 0) / 1000) / 86400) + 1;
  const parts: Record<string, number> = {
    year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: day.getUTCHours(),
    min: day.getUTCMinutes(), sec: day.getUTCSeconds(), wday: day.getUTCDay() + 1, yday,
  };
  if (/^!?\*t/.test(format)) {
    const table = vm.table();
    for (const [name, value] of Object.entries(parts)) table.map.set(name, value);
    return table;
  }
  const two = (value: number) => String(value).padStart(2, '0');
  const text: Record<string, string> = {
    Y: String(parts.year), m: two(parts.month!), d: two(parts.day!), H: two(parts.hour!), M: two(parts.min!), S: two(parts.sec!),
    j: String(yday).padStart(3, '0'), c: day.toUTCString(), x: day.toISOString().slice(0, 10), X: day.toISOString().slice(11, 19), '%': '%',
  };
  return format.replace(/^!/, '').replace(/%(.)/g, (all, code: string) => text[code] ?? all);
}

/** What exists in every script before its first line. */
export function globals(vm: Interpreter): Map<string, Value> {
  const { world } = vm;
  const all = new Map<string, Value>();
  const library = (name: string, entries: Record<string, Value | ((...args: Value[]) => Value | Value[])>): Table => {
    const table = new Table(0);
    table.name = name;
    for (const [key, entry] of Object.entries(entries)) {
      table.map.set(key, typeof entry === 'function' ? native(`${name}.${key}`, entry) : entry);
    }
    if (name) all.set(name, table);
    return table;
  };
  const native = (name: string, run: (...args: Value[]) => Value | Value[]) =>
    new Native(name, (args) => {
      const result = run(...args);
      return Array.isArray(result) ? result : [result];
    });
  const define = (name: string, run: (...args: Value[]) => Value | Value[]) => all.set(name, native(name, run));
  const real = (value: Value | undefined): { n: number; roots: Roots } => {
    const number = vm.number(value ?? null);
    if (!number) throw new Fault('invalid argument: number expected');
    return number;
  };
  const maths = (run: (...n: number[]) => number) => (...args: Value[]) => {
    const numbers = args.map(real);
    return mark(run(...numbers.map(({ n }) => n)), union(...numbers.map(({ roots }) => roots)));
  };

  // NaN goes through clamp, and through min and max when it comes first: this is what Luau does.
  library('math', {
    huge: Infinity, pi: Math.PI,
    floor: maths(Math.floor), ceil: maths(Math.ceil), abs: maths(Math.abs), sqrt: maths(Math.sqrt),
    round: maths((n) => Math.sign(n) * Math.floor(Math.abs(n) + 0.5)), sign: maths((n) => (n > 0 ? 1 : n < 0 ? -1 : 0)),
    exp: maths(Math.exp), log: maths((n, base) => (base === undefined ? Math.log(n) : Math.log(n) / Math.log(base))),
    log10: maths(Math.log10), pow: maths((a, b) => a! ** b!), fmod: maths((a, b) => a! % b!), sin: maths(Math.sin), cos: maths(Math.cos),
    tan: maths(Math.tan), atan2: maths(Math.atan2), rad: maths((n) => (n * Math.PI) / 180), deg: maths((n) => (n * 180) / Math.PI),
    max: maths((...n) => n.reduce((top, value) => (value > top ? value : top))),
    min: maths((...n) => n.reduce((low, value) => (value < low ? value : low))),
    clamp: maths((n, low, high) => (n! < low! ? low! : n! > high! ? high! : n!)),
    isnan: (value) => Number.isNaN(real(value).n), isfinite: (value) => Number.isFinite(real(value).n), isinf: (value) => Math.abs(real(value).n) === Infinity,
    random: () => new Unknown('math.random()', 'math'), noise: () => new Unknown('math.noise()', 'math'), randomseed: () => [],
  });

  const text = (value: Value | undefined): string | null => vm.text(value ?? null);
  const sized = (value: Value, change: (text: string) => string): Value => {
    const known = text(value);
    if (known === null) return value;
    return mark(change(known), vm.roots(value));
  };
  library('string', {
    len: (value) => vm.length(value ?? null),
    lower: (value) => sized(value!, (s) => s.toLowerCase()), upper: (value) => sized(value!, (s) => s.toUpperCase()),
    reverse: (value) => sized(value!, (s) => [...s].reverse().join('')),
    sub: (value, from, to) => {
      const known = text(value);
      if (known === null) {
        if (value instanceof Hostile && value.size !== null && to !== undefined) world.set(value, 'size', Math.min(value.size, Math.abs(real(to).n)));
        return value!;
      }
      const [start, end] = [real(from).n, to === undefined ? -1 : real(to).n];
      return mark(known.slice(start > 0 ? start - 1 : start, end < 0 ? known.length + end + 1 : end), vm.roots(value!));
    },
    rep: (value, count) => {
      const times = real(count);
      if (times.n >= 1e8 && times.roots.size > 0) throw new Stop('freeze', vm.file.path, world.line, times.roots);
      return sized(value!, (s) => s.repeat(Math.min(1000, Math.max(0, Math.floor(times.n) || 0))));
    },
    format: (...args) => vm.join(args.slice(0, 8)),
    split: (value) => vm.list([value!]), gsub: (value) => value!, byte: () => 65, char: () => 'A',
    find: (value) => question(value!, 'find'), match: (value) => question(value!, 'match'), gmatch: (value) => question(value!, 'gmatch'),
  });
  const question = (value: Value, name: string): Value => {
    const result = new Unknown(`string.${name}(${vm.name(value)})`, 'call');
    const roots = vm.roots(value);
    if (roots.size > 0) result.asks = { roots, how: 'check' };
    return result;
  };

  const store = (list: Value | undefined, key: Value, value: Value) => {
    if (list instanceof Hostile) return;
    const outlives = list instanceof Unknown || (list instanceof Table && list.born < world.run);
    if (outlives && words(vm.name(list)).some((word) => STORAGE.has(word))) {
      vm.effect('store', vm.name(list), world.line, { roots: vm.roots(value) });
    }
    if (list instanceof Table) world.put(list.map, key as Key, value);
    else if (list instanceof Unknown) world.put(list.children, `+${list.children.size}`, value);
    else throw new Fault('invalid argument #1: table expected');
  };
  const copy = (value: Value | undefined): Value => {
    if (!(value instanceof Table)) return value ?? null;
    const table = vm.table([...value.map]);
    table.name = value.name;
    return table;
  };
  const forget = (list: Value | undefined, key?: Value | undefined): Value => {
    if (!(list instanceof Table)) return list instanceof Unknown ? vm.child(list, '?removed', `${list.path}.removed`, 'index') : null;
    const size = list.length();
    const at = key === undefined ? size : real(key).n;
    const removed = list.map.get(at) ?? null;
    for (let i = at; i < size; i++) world.put(list.map, i, list.map.get(i + 1) ?? null);
    if (removed !== null) world.put(list.map, size, null);
    return removed;
  };
  library('table', {
    insert: (list, a, b) => (store(list, list instanceof Table ? list.length() + 1 : 0, b ?? a ?? null), []),
    remove: (list, key) => forget(list, key),
    find: (list, value) => {
      if (list instanceof Table) {
        const free = value instanceof Hostile && value.text === null && value.kind !== 'number' ? value : null;
        const texts = [...list.map].filter(([, item]) => typeof item === 'string');
        if (free && texts.length > 0) {
          const choice = world.pick(2);
          if (choice === 0 && vm.settle(free, 'string')) world.set(free, 'text', texts[0]![1] as string);
        }
        const wanted = value instanceof Hostile ? value.text ?? value : vm.raw(value ?? null);
        const found = [...list.map].find(([, item]) => vm.raw(item) === wanted);
        if (found) world.vet(vm.roots(value ?? null), 'lookup');
        return (found?.[0] as Value | undefined) ?? null;
      }
      if (!(list instanceof Unknown)) return null;
      const result = new Unknown(`table.find(${list.path})`, 'index');
      if (value !== undefined && reach(vm, [value]).size > 0) result.asks = { roots: reach(vm, [value]), how: 'lookup' };
      return result;
    },
    concat: (list) => (list instanceof Table ? vm.join([...list.map.values()]) : new Unknown('text', 'math')),
    clone: copy, freeze: (value) => value ?? null, isfrozen: () => false, sort: () => [], pack: (...args) => vm.list(args),
    unpack: (list) => (list instanceof Table ? Array.from({ length: list.length() }, (_, i) => list.map.get(i + 1) ?? null) : [list ?? null]),
    clear: (list) => {
      if (list instanceof Table) for (const key of [...list.map.keys()]) world.put(list.map, key, null);
      return [];
    },
    create: (count) => {
      const size = real(count);
      if (size.n >= 1e8 && size.roots.size > 0) throw new Stop('freeze', vm.file.path, world.line, size.roots);
      return vm.table();
    },
    move: (list) => list ?? null, maxn: (list) => vm.length(list ?? null),
  });

  library('os', {
    clock: () => world.clock, time: () => Math.floor(1.7e9 + world.clock), date: (format, at) => date(vm, vm.text(format ?? null) ?? '%c', typeof at === 'number' ? at : 1.7e9 + world.clock),
    difftime: maths((a, b) => a! - b!),
  });
  for (const name of ['tick', 'time', 'elapsedTime']) define(name, () => world.clock);

  const attempt = (fn: Value | undefined, args: Value[]): Value[] => vm.call(fn ?? null, args, world.line);
  /** A new thread: its errors and its waiting stay there. */
  const thread = (fn: Value | undefined, args: Value[]): void => {
    try {
      attempt(fn, args);
    } catch (error) {
      if (!(error instanceof Fault) && !(error instanceof Stop && error.reason !== 'freeze')) throw error;
    }
  };
  const later = (fn: Value | undefined, args: Value[]): Value => {
    if (world.phase === 'setup') thread(fn, args);
    else world.deferred.push(() => thread(fn, args));
    return new Unknown('thread', 'math');
  };
  const wait = (seconds?: Value) => {
    world.pause(Math.min(3600, Math.max(0.03, seconds === undefined ? 0.03 : real(seconds).n || 0.03)));
    return 0.03;
  };
  library('task', {
    wait, spawn: (fn, ...args) => (thread(fn, args), new Unknown('thread', 'math')), defer: (fn, ...args) => later(fn, args),
    delay: (_seconds, fn, ...args) => later(fn, args), cancel: () => [], synchronize: () => [], desynchronize: () => [],
  });
  define('wait', wait);
  define('spawn', (fn) => (thread(fn, []), []));
  define('delay', (_seconds, fn) => later(fn, []));
  library('coroutine', {
    wrap: (fn) => new Native('wrapped', (args) => attempt(fn, args)), create: (fn) => fn ?? null,
    resume: (fn, ...args) => (thread(fn, args), true), running: () => new Unknown('thread', 'math'), yield: () => (world.pause(1), []),
    status: () => 'dead', close: () => true, isyieldable: () => true,
  });

  const guarded = (fn: Value | undefined, args: Value[], recover: (message: string) => Value[]): Value[] => {
    try {
      return [true, ...attempt(fn, args)];
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return [false, ...recover(error.message)];
    }
  };
  define('pcall', (fn, ...args) => guarded(fn, args, (message) => [message]));
  define('xpcall', (fn, handler, ...args) => guarded(fn, args, (message) => attempt(handler, [message])));
  define('error', (message) => {
    throw new Fault(text(message) ?? 'error');
  });
  define('assert', (value, ...rest) => {
    if (!vm.truthy(value ?? null, world.node!)) throw new Fault('assertion failed!');
    return [value!, ...rest];
  });
  for (const name of ['print', 'warn', 'collectgarbage']) define(name, () => []);
  define('pairs', (value) => value ?? null);
  define('ipairs', (value) => value ?? null);
  define('next', (value) => {
    if (value instanceof Table) return [...value.map][0] as Value[] | undefined ?? [null];
    return value instanceof Unknown ? vm.child(value, '?key', `${value.path}.key`, 'index') : null;
  });
  define('select', (from, ...rest) => (from === '#' ? rest.length : rest.slice(real(from).n - 1)));
  define('unpack', (list) => (list instanceof Table ? Array.from({ length: list.length() }, (_, i) => list.map.get(i + 1) ?? null) : [list ?? null]));
  define('rawget', (table, key) => (table instanceof Table ? table.map.get(vm.raw(key ?? null) as Key) ?? null : null));
  define('rawset', (table, key, value) => (vm.write(table ?? null, key ?? null, value ?? null, 'rawset', world.line), table ?? null));
  define('rawequal', (a, b) => a === b);
  define('rawlen', (value) => vm.length(value ?? null));
  define('setmetatable', (table, meta) => {
    if (table instanceof Table && meta instanceof Table) world.set(table, 'meta', meta);
    return table ?? null;
  });
  define('getmetatable', (table) => (table instanceof Table ? table.meta : null));
  define('tostring', (value) => {
    if (value instanceof Hostile && value.kind !== 'number') {
      if (value.kind === null) vm.settle(value, 'string');
      return value;
    }
    const known = text(value);
    return known === null ? new Unknown(`tostring(${vm.name(value ?? null)})`, 'math') : mark(known, vm.roots(value!));
  });
  define('tonumber', (value) => {
    if (value instanceof Hostile) return vm.hostileNumber(value);
    if (value instanceof Unknown) return value;
    const number = value === undefined ? null : vm.number(value);
    return number && mark(number.n, number.roots);
  });
  const typeName = (value: Value): string => {
    const raw = vm.raw(value);
    if (raw === null) return 'nil';
    if (raw instanceof Table) return 'table';
    if (raw instanceof Closure || raw instanceof Native) return 'function';
    return typeof raw;
  };
  for (const name of ['type', 'typeof']) {
    define(name, (value) => {
      if (value instanceof Hostile) return new TypeOf(value);
      if (value === vm.player) return name === 'typeof' ? 'Instance' : 'userdata';
      if (value instanceof Unknown) {
        if (value.number !== null || (isWorth(value.last) && value.children.size === 0)) return 'number';
        if (value.text !== null) return 'string';
        return vm.child(value, 'typeof()', `typeof(${value.path})`, 'find');
      }
      return typeName(value ?? null);
    });
  }
  all.set('require', new Native('require', (args, line) => {
    vm.confirm(args[0] ?? null);
    const module = vm.loadModule(args[0] ?? null, vm.file);
    if (module !== null) return [module];
    const path = args[0] ?? null;
    if (vm.roots(path).size > 0 || vm.about(path).size > 0) {
      vm.effect('code', 'require', line, { roots: union(vm.roots(path), vm.about(path)) });
    }
    return [new Unknown(path instanceof Unknown ? path.last : 'module', 'global')];
  }));

  const game = new Unknown('game', 'global');
  const workspace = new Unknown('workspace', 'global');
  game.children.set('Workspace', workspace);
  game.children.set('workspace', workspace);
  all.set('game', game).set('workspace', workspace).set('Workspace', workspace);
  for (const name of ['_G', 'shared', 'script']) all.set(name, new Unknown(name, 'global'));
  all.set('_VERSION', 'Luau');
  return all;
}
