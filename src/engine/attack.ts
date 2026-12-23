import { t } from '../language.js';
import type { Registration } from './interpreter.js';
import { claimedTwice, gainedAgain, judge, overspent, repeated, severityOf, unpaid, type Draft, type Finding, type RunResult } from './judge.js';
import { visit, Project, remoteName, type SourceFile } from './project.js';
import { Closure, Hostile, type Value } from './values.js';
import { Fault, Stop, type Effect } from './world.js';

export type { Finding, Severity } from './judge.js';
export type { SourceFile } from './project.js';

/** One message sent to a remote, and what came out of it. */
export interface Attempt {
  /** The arguments, written in Luau. */
  payload: string;
  outcome: 'breach' | 'accepted' | 'refused';
  /** Rules broken by this message. */
  rules: string[];
}

export interface HandlerReport {
  /** Where the function that receives the message starts, and where its first line is. */
  door: { file: string; above: number; inside: number };
  remote: string;
  kind: 'RemoteEvent' | 'RemoteFunction';
  file: string;
  line: number;
  params: string[];
  findings: Finding[];
  attempts: Attempt[];
  runs: number;
  /** Functions that decide something about the message and are not in the files. */
  blind: string[];
}

export interface Report {
  handlers: HandlerReport[];
  /** Problems outside of a single handler. */
  findings: Finding[];
  problems: { path: string; line: number; message: string }[];
}

const MAX_RUNS = 600;
/** Work limit for each handler, counted in steps and not in seconds so that the answer is always the same. */
const MAX_STEPS = 1_500_000;
/** Answers kept for later at each line of code. */
const MAX_WAITING = 24;
const REPEATS = 10;

export function luauNumber(n: number): string {
  if (Number.isNaN(n)) return '0/0';
  if (n === Infinity) return 'math.huge';
  if (n === -Infinity) return '-math.huge';
  return Math.abs(n) >= 1e6 ? n.toExponential().replace('+', '') : String(n);
}

/** What the attacker sent, as Luau code. */
export function literal(value: Value): string {
  if (!(value instanceof Hostile)) return 'nil';
  const last = value.root.name.split(/[.[]/).pop()!.replace(']', '');
  switch (value.kind) {
    case 'number': return luauNumber(value.number ?? 1);
    case 'boolean': return String(value.boolean ?? true);
    case 'string':
      if (value.text !== null) return JSON.stringify(value.text);
      return value.size !== null && value.size > 1000 ? `string.rep("x", ${value.size})` : '"anything"';
    case 'table': {
      const fields = [...value.fields].filter(([name]) => !String(name).startsWith('?'));
      const key = value.fields.get('?key');
      const parts = fields.map(([name, field]) => (typeof name === 'number' ? literal(field) : `${name} = ${literal(field)}`));
      if (key) parts.push(`[${literal(key)}] = ${literal(value.fields.get('?value') ?? null)}`);
      return parts.length ? `{ ${parts.join(', ')} }` : '{}';
    }
    case 'Instance':
      if (value.className === 'Player' || value.body?.children.has('Character') || /player|plr/i.test(last)) return 'otherPlayer';
      if (['Humanoid', 'HumanoidRootPart'].some((part) => value.body?.children.has(part))) return 'otherPlayer.Character';
      return `workspace.Any${value.className?.replace(/^BasePart$|^Instance$|^PVInstance$/, 'Part') ?? 'Part'}`;
    case 'Vector3': return 'Vector3.new(0, 1e6, 0)';
    case 'CFrame': return 'CFrame.new(0, 1e6, 0)';
    case 'nil': return 'nil';
    default: return value.present ? '"anything"' : 'nil';
  }
}

export function payloadOf(args: Hostile[]): string {
  const parts = args.map(literal);
  while (parts.at(-1) === 'nil') parts.pop();
  return parts.join(', ');
}

/** Only numbers that a normal player would send. */
const isHonest = (args: Iterable<Hostile>): boolean =>
  [...args].every((arg) => (arg.number === null || (arg.number >= 0 && arg.number < 1e9)) && isHonest(arg.fields.values()));

/** The answers still to be tried. What was tried the fewest times at each line of code goes first, so a long loop does not take every run. */
class Paths {
  private readonly waiting = new Map<string, number[][]>([['', [[]]]]);
  private readonly tried = new Map<string, number>();

  next(): number[] | null {
    let best: string | null = null;
    let fewest = Infinity;
    for (const [site, prefixes] of this.waiting) {
      const times = this.tried.get(site) ?? 0;
      if (prefixes.length > 0 && times < fewest) [best, fewest] = [site, times];
    }
    if (best === null) return null;
    this.tried.set(best, fewest + 1);
    return this.waiting.get(best)!.shift()!;
  }

  add(from: number, made: number[], options: number[], sites: number[]): void {
    for (let i = from; i < made.length; i++) {
      for (let other = 1; other < options[i]!; other++) {
        const site = `${sites[i]}:${options[i]}:${other}`;
        const prefixes = this.waiting.get(site) ?? [];
        if (prefixes.length >= MAX_WAITING) continue;
        prefixes.push([...made.slice(0, i), other]);
        this.waiting.set(site, prefixes);
      }
    }
  }
}

class Attack {
  private readonly fn: Closure;
  private readonly skip: number;

  constructor(private project: Project, private handler: Registration) {
    this.fn = handler.handler as Closure;
    this.skip = handler.self ? 2 : 1;
  }

  get params(): string[] {
    const names = this.fn.fn.params.slice(this.skip);
    return this.fn.fn.variadic ? [...names, 'extra1', 'extra2'] : names;
  }

  private args(): Hostile[] {
    return this.params.map((name) => new Hostile({ name, vetted: null }));
  }

  private send(args: Hostile[]): { fault: string | null; stop: Stop | null } {
    const { vm } = this.project;
    const before = this.handler.self ? [this.handler.self, vm.player] : [vm.player];
    try {
      vm.invoke(this.fn, [...before, ...args], this.handler.line);
      while (vm.world.deferred.length > 0) vm.world.deferred.shift()!();
    } catch (error) {
      if (error instanceof Fault) return { fault: error.message, stop: null };
      if (error instanceof Stop) return { fault: null, stop: error };
      throw error;
    }
    return { fault: null, stop: null };
  }

  private result(args: Hostile[], end: { fault: string | null; stop: Stop | null }): RunResult {
    const { world } = this.project.vm;
    return { args, effects: world.effects, conditions: world.conditions, yields: world.yields, answered: world.answered, unlisted: world.unlisted, ...end };
  }

  /** The same message again and again, before the clock moves. */
  private flood(prefix: number[]): Draft | null {
    const { world } = this.project.vm;
    world.begin(prefix);
    const args = this.args();
    const start = world.clock;
    for (let i = 0; i < REPEATS; i++) {
      const end = this.send(args);
      world.repeating = true;
      world.clock = start;
      world.steps = 0;
      if (end.fault || end.stop) break;
      // What was destroyed cannot be sent again: it arrives as nil.
      for (const arg of args) if (arg.body?.gone) world.set(arg, 'kind', 'nil');
    }
    const draft = repeated(this.result(args, { fault: null, stop: null }), REPEATS, start);
    world.rewind();
    return draft;
  }

  /** A second message that comes in while the first one waits. When it spends, the player has money for only one. */
  private overlap(prefix: number[], target: Effect): Draft | null {
    const { world } = this.project.vm;
    const cost = target.before! - target.after!;
    world.begin(prefix);
    if (cost > 0) world.overrides.set(target.field!, cost);
    const args = this.args();
    world.onYield = () => {
      world.onYield = null;
      world.repeating = true;
      this.send(args);
      world.repeating = false;
    };
    const end = this.send(args);
    let draft = cost > 0 ? overspent(this.result(args, end), cost) : claimedTwice(this.result(args, end), target);
    world.rewind();
    // What can also be taken after the first message is done does not depend on the wait.
    if (draft && cost <= 0 && this.repeatable(prefix, target)) draft = null;
    return draft;
  }

  private repeatable(prefix: number[], target: Effect): boolean {
    const { world } = this.project.vm;
    world.begin(prefix);
    const args = this.args();
    const end = this.send(args);
    world.repeating = true;
    for (const arg of args) if (arg.body?.gone) world.set(arg, 'kind', 'nil');
    this.send(args);
    const again = gainedAgain(this.result(args, end), target);
    world.rewind();
    return again;
  }

  /** The same message from a player who has none of what it takes. */
  private broke(prefix: number[], target: Effect): Draft | null {
    const { world } = this.project.vm;
    world.begin(prefix);
    world.overrides.set(target.field!, 0);
    const args = this.args();
    const draft = unpaid(this.result(args, this.send(args)), target);
    world.rewind();
    return draft;
  }

  run(): HandlerReport {
    const { world } = this.project.vm;
    const drafts = new Map<string, { draft: Draft; payload: string; size: number }>();
    const attempts = new Map<string, Attempt>();
    const blind = new Set<string>();
    const paths = new Paths();
    const flooded = new Set<string>();
    const overlapped = new Set<string>();

    const keep = (draft: Draft, payload: string) => {
      const key = `${draft.rule}:${draft.file}:${draft.line}:${draft.label}`;
      const known = drafts.get(key);
      // The simplest message that shows the problem is the easiest one to understand.
      const rank = (one: Draft, size: number) => severityOf(one) * 1e6 + one.order * 1e4 + size;
      if (!known || rank(draft, payload.length) < rank(known.draft, known.size)) {
        drafts.set(key, { draft, payload, size: payload.length });
      }
    };

    let runs = 0;
    let steps = 0;
    for (; runs < MAX_RUNS && steps < MAX_STEPS; runs++) {
      const prefix = paths.next();
      if (!prefix) break;
      world.begin(prefix);
      const args = this.args();
      const result = this.result(args, this.send(args));
      paths.add(prefix.length, world.made, world.options, world.sites);
      steps += world.steps;
      const payload = payloadOf(args);
      const honest = isHonest(args);
      const found = judge(result);
      for (const name of world.blind) blind.add(name);
      world.rewind();

      for (const effect of result.effects) {
        if (!effect.worth || !honest || found.length > 0) continue;
        const { before, after } = effect;
        const gains = effect.kind === 'grant' || (before !== null && after !== null && after > before);
        const id = `${effect.file}:${effect.line}:${effect.label}`;
        if (gains && !flooded.has(`${id}:${payload}`)) {
          flooded.add(`${id}:${payload}`);
          const draft = this.flood(prefix);
          if (draft) found.push(draft);
        }
        if (found.length === 0 && before !== null && after !== null && after < before && effect.field && effect.about.size === 0 && !overlapped.has(`broke:${id}`)) {
          overlapped.add(`broke:${id}`);
          const draft = this.broke(prefix, effect);
          if (draft) found.push(draft);
        }
        if (found.length === 0 && before !== null && after !== null && result.yields > 0 && effect.field && !overlapped.has(id)) {
          const draft = this.overlap(prefix, effect);
          if (draft) {
            overlapped.add(id);
            found.push(draft);
          }
        }
      }
      for (const draft of found) keep(draft, payload);

      const outcome = found.length > 0 ? 'breach' : result.effects.length > 0 || result.answered ? 'accepted' : 'refused';
      const known = attempts.get(payload);
      const rank = { breach: 0, accepted: 1, refused: 2 };
      if (!known || rank[outcome] < rank[known.outcome]) {
        attempts.set(payload, { payload, outcome, rules: [...new Set(found.map((draft) => draft.rule))] });
      }
    }

    const remote = remoteName(this.handler.signal);
    const { file, line, kind } = this.handler;
    return {
      remote, kind, file, line, params: this.params, runs,
      door: { file: this.fn.scope.file.path, above: Math.min(this.fn.fn.line, this.fn.scope.file.path === file ? line : Infinity), inside: this.fn.fn.body[0]?.line ?? line },
      findings: this.settle([...drafts.values()].map(({ draft, payload }) => ({ ...draft, ...this.named(draft), payload, remote, also: [] }))),
      attempts: [...attempts.values()],
      blind: [...blind],
    };
  }

  /** The suggested line with the names this function uses. Without a name to use, it cannot be suggested. */
  private named({ code, above }: Draft): Pick<Draft, 'code' | 'above'> {
    if (code === null) return { code, above };
    const player = this.fn.fn.params[this.skip - 1];
    if (/\bextra\d\b/.test(code) || (!player && /\bplayer\b/.test(code))) return { code: null, above: null };
    return { code: player ? code.replace(/\bplayer\b/g, player) : code, above };
  }

  /** One finding for each mistake: the same hole can be used in several ways. */
  private settle(all: Finding[]): Finding[] {
    const sorted = all.sort((a, b) => severityOf(a) - severityOf(b) || a.order - b.order);
    const kept: Finding[] = [];
    for (const finding of sorted) {
      // Fixing the amount also stops the repetition.
      if (finding.rule === 'farm' && kept.some((other) => other.file === finding.file && other.line === finding.line && other.group.startsWith('number:'))) continue;
      const same = kept.find((other) => other.group === finding.group);
      if (!same) kept.push(finding);
      else if (same.payload !== finding.payload && !same.also.includes(finding.payload) && same.also.length < 3) same.also.push(finding.payload);
    }
    return kept;
  }
}

/** Starts the code, finds every remote and attacks each one. */
export function review(files: SourceFile[]): Report {
  const project = new Project(files);
  const handlers = project.handlers.map((handler) => new Attack(project, handler).run());
  const findings: Finding[] = [];
  for (const [path, script] of project.scripts) {
    if (/\.client\.luau?$/i.test(path)) continue;
    visit(script.body, (node) => {
      if (node.kind !== 'call' || node.method !== 'InvokeClient') return;
      findings.push({
        rule: 'invoke-client', severity: 'low', order: 9, group: `${path}:${String(node.line)}`, label: 'InvokeClient',
        title: t('The server waits for an answer that may never come', 'O servidor espera uma resposta que pode nunca chegar'),
        detail: t('InvokeClient holds this thread until the player answers. A modified client never does.', 'InvokeClient segura esta thread até o jogador responder. Um cliente modificado nunca responde.'),
        fix: t('Send a RemoteEvent and let the player answer with another one.', 'Envie um RemoteEvent e deixe o jogador responder com outro.'),
        code: null, above: null, before: null, after: null, also: [], payload: '', remote: '', file: path, line: node.line as number,
      });
    });
  }
  return { handlers, findings, problems: project.problems };
}
