import type { FunctionExpr, Stmt } from '../luau/ast.js';
import { LuauError } from '../luau/lexer.js';
import { parse } from '../luau/parser.js';
import { Interpreter, NETWORK, PLAYER, type Registration } from './interpreter.js';
import { Closure, Scope, Table, Unknown, words, type FileContext, type Key, type Value } from './values.js';
import { Fault, Stop } from './world.js';

export interface SourceFile {
  path: string;
  source: string;
}

interface Script {
  context: FileContext;
  body: Stmt[];
  scope: Scope;
  result: Value;
  state: 'new' | 'running' | 'done';
  /** Where the code connects to remotes and to new players. */
  sites: number[];
}

type AnyNode = { kind?: string; start?: number; [field: string]: unknown };

/** Visits every node of the code, outer ones first. */
export function visit(node: unknown, see: (node: AnyNode) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) visit(item, see);
  } else if (node && typeof node === 'object') {
    if ('kind' in node) see(node as AnyNode);
    for (const value of Object.values(node)) if (value && typeof value === 'object') visit(value, see);
  }
}

const keyOf = (node: unknown): string | null => {
  const index = node as { kind?: string; key?: { kind: string; value: unknown } } | null;
  return index?.kind === 'index' && index.key?.kind === 'string' ? String(index.key.value) : null;
};
const contains = (node: { start: number; end: number }, at: number): boolean => node.start <= at && at < node.end;

function survey(body: Stmt[], context: FileContext): number[] {
  const sites: number[] = [];
  const base = (node: unknown): void => {
    let at = node as { kind: string; object?: unknown; name?: string };
    while (at?.kind === 'index') at = at.object as typeof at;
    if (at?.kind === 'name') context.written.add(at.name!);
  };
  visit(body, (node) => {
    if (node.kind === 'assign') {
      for (const target of node.targets as AnyNode[]) {
        base(target);
        if (keyOf(target) === 'OnServerInvoke') sites.push(node.start!);
      }
    } else if (node.kind === 'compound') base(node.target);
    else if (node.kind === 'call') {
      const args = node.args as AnyNode[];
      for (const arg of args) if (arg.kind === 'name') context.written.add(arg.name as string);
      const signals = [node.callee, ...args].map(keyOf);
      const handler = args.find((arg) => arg.kind === 'function') as unknown as FunctionExpr | undefined;
      const callee = node.callee as { start: number; end: number };
      const wrapper = handler && PLAYER.test(handler.params[0] ?? '') && args.some((arg) => arg.kind === 'string') &&
        words(context.source.slice(callee.start, callee.end)).some((word) => NETWORK.has(word));
      if (signals.includes('OnServerEvent') || signals.includes('PlayerAdded') || wrapper) sites.push(node.start!);
    }
  });
  return sites;
}

const USES_REMOTES = /OnServerEvent|OnServerInvoke|\.Client\s*[:.]|\b(net|network|remotes?|comm|packets?|bridge)\w*\s*[.:]/i;

/** The game's code, started the way the server would start it. */
export class Project {
  readonly vm = new Interpreter();
  readonly scripts = new Map<string, Script>();
  readonly problems: { path: string; line: number; message: string }[] = [];
  readonly handlers: Registration[] = [];
  private modules = new Map<string, Script[]>();

  constructor(files: SourceFile[]) {
    for (const { path, source } of files) {
      try {
        const body = parse(source);
        const context: FileContext = { path, source, written: new Set() };
        const script: Script = { context, body, scope: new Scope(null, context), result: null, state: 'new', sites: survey(body, context) };
        this.scripts.set(path, script);
        const name = this.moduleName(path);
        this.modules.set(name, [...(this.modules.get(name) ?? []), script]);
      } catch (error) {
        if (!(error instanceof LuauError)) throw error;
        this.problems.push({ path, line: error.line, message: error.message });
      }
    }
    this.vm.loadModule = (path, from) => this.require(path, from);
    for (const script of this.scripts.values()) {
      if (script.sites.length > 0 || USES_REMOTES.test(script.context.source)) this.start(script);
    }
    for (const script of this.scripts.values()) if (script.state === 'done') this.driveAll(script);
    this.join();
    this.collect();
    this.vm.world.phase = 'attack';
  }

  private moduleName(path: string): string {
    const parts = path.replace(/\\/g, '/').split('/');
    const file = parts.pop()!.replace(/\.(server|client|shared|legacy|plugin)?\.?luau?$/i, '');
    return file === 'init' ? parts.pop() ?? file : file;
  }

  private require(path: Value, from: FileContext): Value {
    const name = path instanceof Unknown ? path.last : typeof path === 'string' ? path.split('/').pop()! : null;
    const options = name === null ? undefined : this.modules.get(name);
    if (!options) return null;
    // Modules can share a name: the closest folder wins.
    const near = (script: Script) => {
      let same = 0;
      while (same < from.path.length && script.context.path[same] === from.path[same]) same++;
      return same;
    };
    const script = options.reduce((best, option) => (near(option) > near(best) ? option : best));
    if (script.context === from) return null;
    if (script.state === 'new') {
      const { world } = this.vm;
      const { phase, run } = world;
      world.phase = 'setup';
      world.run = 0;
      this.start(script);
      world.phase = phase;
      world.run = run;
    }
    return script.state === 'done' ? script.result : null;
  }

  private start(script: Script): void {
    if (script.state !== 'new') return;
    script.state = 'running';
    script.result = this.vm.patiently(script.body, script.scope);
    if (this.vm.refusedLive) script.sites = [];
    script.state = 'done';
  }

  /** Many games connect inside a Start or Init that something else calls. This gets there without that something. */
  private driveAll(script: Script): void {
    for (const site of script.sites) {
      if (this.reached(script, site)) continue;
      const statement = script.body.find((stmt) => contains(stmt, site));
      if (statement) this.drive(script, statement, script.scope, site);
    }
  }

  private seen = new Set<string>();
  private reached(script: Script, site: number): boolean {
    const { path } = script.context;
    return this.seen.has(`${path}:${site}`) || this.vm.registrations.some((found) => found.file === path && found.start === site);
  }

  private drive(script: Script, statement: Stmt, scope: Scope, site: number): void {
    const inner = new Scope(scope, scope.file);
    const into = (body: Stmt[], names: string[] = []) => {
      for (const name of names) inner.vars.set(name, { value: new Unknown(name, 'global') });
      for (const stmt of body) {
        if (contains(stmt, site)) return this.drive(script, stmt, inner, site);
        this.vm.patiently([stmt], inner);
        if (this.vm.refusedLive) return;
      }
    };
    switch (statement.kind) {
      case 'do': case 'while': case 'repeat': return into(statement.body);
      case 'range': return into(statement.body, [statement.name]);
      case 'each': return into(statement.body, statement.names);
      case 'if': {
        const bodies = [...statement.clauses.map((clause) => clause.body), statement.otherwise ?? []];
        const body = bodies.find((stmts) => stmts.some((stmt) => contains(stmt, site)));
        if (body) return into(body);
      }
    }
    this.vm.patiently([statement], scope);
    if (this.reached(script, site)) return;

    // The connection is inside a function: call it with whatever it would receive.
    let fn: FunctionExpr | null = null;
    visit(statement, (node) => {
      const candidate = node as unknown as FunctionExpr;
      if (node.kind === 'function' && !fn && contains(candidate, site)) fn = candidate;
    });
    if (!fn) {
      this.seen.add(`${script.context.path}:${site}`);
      return;
    }
    const found: FunctionExpr = fn;
    const closure = this.vm.closures.get(found) ?? new Closure(found, scope);
    const body = new Scope(closure.scope, closure.scope.file);
    found.params.forEach((name, i) => {
      const value = name === 'self' && i === 0 ? this.selfOf(statement, scope) : PLAYER.test(name) ? this.vm.player : new Unknown(name, 'global');
      body.vars.set(name, { value });
    });
    for (const stmt of found.body) {
      if (contains(stmt, site)) return this.drive(script, stmt, body, site);
      this.vm.patiently([stmt], body);
      if (this.vm.refusedLive) return;
    }
  }

  /** An object made from the class that the method belongs to. */
  private selfOf(statement: Stmt, scope: Scope): Value {
    const self = this.vm.table();
    self.name = 'self';
    self.open = true;
    if (statement.kind === 'assign' && statement.targets[0]?.kind === 'index') {
      const owner = statement.targets[0].object;
      const found = owner.kind === 'name' ? scope.find(owner.name)?.value : null;
      if (found instanceof Table) {
        for (const [key, value] of found.map) self.map.set(key, value);
      }
    }
    return self;
  }

  /** Someone joins, so that the tables with one entry for each player have theirs. */
  private join(): void {
    const { vm } = this;
    for (const callback of vm.joined) {
      vm.world.steps = 0;
      try {
        vm.call(callback, [vm.player], 0);
      } catch (error) {
        if (!(error instanceof Fault || error instanceof Stop)) throw error;
      }
    }
    // A new player starts with nothing. The attacker has been playing for a while.
    const seen = new Set<unknown>();
    const soften = (container: Map<Key, Value>, path: string, depth: number) => {
      if (seen.has(container) || depth > 4) return;
      seen.add(container);
      for (const [key, value] of container) {
        const name = typeof key === 'string' || typeof key === 'number' ? key : '?';
        const inner = `${path}.${name}`;
        if (typeof value === 'number' && key !== 'UserId') container.set(key, new Unknown(inner, 'field'));
        else if (value instanceof Table) {
          // An inventory that starts empty has things in it once the game is running.
          if (value.map.size === 0) value.open = true;
          soften(value.map, inner, depth + 1);
        }
        else if (value instanceof Unknown && key !== 'Parent') soften(value.children, inner, depth + 1);
      }
    };
    for (const table of vm.tables) {
      for (const key of [vm.player, 4242, '4242']) {
        const data = table.map.get(key as Key);
        if (data instanceof Table) soften(data.map, data.name || 'data', 0);
      }
    }
    soften(vm.player.children, 'player', 0);
  }

  private collect(): void {
    const { vm } = this;
    const known = new Set<string>();
    for (const found of vm.registrations) {
      if (!(found.handler instanceof Closure)) continue;
      const key = `${found.handler.scope.file.path}:${found.handler.fn.start}`;
      if (known.has(key)) continue;
      known.add(key);
      this.handlers.push(found);
    }
    // Knit: every method of a service's Client table can be called by any player.
    for (const script of this.scripts.values()) {
      if (script.state !== 'done') continue;
      visit(script.body, (node) => {
        if (node.kind !== 'assign') return;
        const [target] = node.targets as AnyNode[];
        const [fn] = node.values as unknown as FunctionExpr[];
        if (fn?.kind !== 'function' || keyOf(target?.object) !== 'Client' || fn.params[0] !== 'self' || !PLAYER.test(fn.params[1] ?? '')) return;
        const handler = vm.closures.get(fn);
        const { path } = script.context;
        if (!handler || known.has(`${path}:${fn.start}`)) return;
        const self = vm.table();
        self.open = true;
        self.name = 'self';
        this.handlers.push({ signal: fn.name, handler, self, file: path, line: fn.line, start: fn.start, kind: 'RemoteFunction' });
      });
    }
    this.handlers.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }
}

/** What the game calls a remote. */
export function remoteName(signal: Value): string {
  if (typeof signal === 'string') return signal;
  if (!(signal instanceof Unknown)) return signal instanceof Table ? signal.name || 'Remote' : 'Remote';
  const remote = signal.last === 'OnServerEvent' && signal.parent ? signal.parent : signal;
  const name = remote.children.get('Name');
  if (typeof name === 'string') return name;
  return [...remote.path.matchAll(/"([^"]+)"/g)].at(-1)?.[1] ?? remote.last.replace(/^@/, '');
}

