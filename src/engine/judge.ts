import type { Hostile, Root, Roots } from './values.js';
import type { Condition, Effect, Stop } from './world.js';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

/** Everything that happened after one message. */
export interface RunResult {
  args: Hostile[];
  effects: Effect[];
  conditions: Condition[];
  yields: number;
  answered: boolean;
  unlisted: boolean;
  fault: string | null;
  stop: Stop | null;
}

export interface Draft {
  rule: string;
  severity: Severity;
  /** Which one to show first among findings of the same severity. */
  order: number;
  /** Findings with the same group are the same mistake. */
  group: string;
  title: string;
  detail: string;
  fix: string;
  /** A line that closes the hole, when one line is enough. */
  code: string | null;
  /** What the line needs to exist before the handler. Null when the line has to be adapted by hand. */
  above: string | null;
  label: string;
  before: number | null;
  after: number | null;
  line: number;
  file: string;
}

export interface Finding extends Draft {
  remote: string;
  /** The arguments that did it, written in Luau. */
  payload: string;
  /** Other messages that go through the same hole. */
  also: string[];
}

const ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];
export const severityOf = (draft: { severity: Severity }): number => ORDER.indexOf(draft.severity);

/** Values the server never confirmed. */
const free = (roots: Roots): Root[] => [...roots].filter((root) => root.vetted === null);
const unchecked = (roots: Roots): Root[] => [...roots].filter((root) => root.vetted !== 'check');

function numberSent(args: Iterable<Hostile>, roots: Root[]): number | null {
  for (const arg of args) {
    if (arg.number !== null && roots.includes(arg.root)) return arg.number;
    const inside = numberSent(arg.fields.values(), roots);
    if (inside !== null) return inside;
  }
  return null;
}

export const show = (n: number | null): string =>
  n === null ? 'nothing' : Number.isNaN(n) ? 'NaN' : !Number.isFinite(n) ? (n > 0 ? 'infinity' : '-infinity') : n.toLocaleString('en-US');

const guard = (name: string): string =>
  `if type(${name}) ~= "number" or ${name} % 1 ~= 0 or ${name} < 1 or ${name} > 100 then return end`;

export function judge(run: RunResult): Draft[] {
  const drafts: Draft[] = [];
  const base = { code: null, above: null, before: null, after: null };
  const paid = run.effects.some((effect) => effect.worth && effect.before !== null && effect.after !== null && effect.after < effect.before);

  if (run.stop?.reason === 'freeze') {
    const [root] = free(run.stop.roots);
    if (root) {
      drafts.push({
        ...base, rule: 'freeze', severity: 'critical', order: 0, group: `freeze:${root.name}`, line: run.stop.line, file: run.stop.file, label: root.name,
        title: 'One message freezes the server',
        detail: `The loop runs as many times as ${root.name} says. Nobody in the server can play until Roblox stops the script, and the message can be sent again right after.`,
        fix: `Refuse ${root.name} when it is above the most a player could need.`, code: guard(root.name), above: '',
      });
    }
  }

  for (const effect of run.effects) {
    const { label, line, file, before, after } = effect;
    const shared = { ...base, label, line, file, before, after };
    const [root] = free(effect.roots);
    const sent = root ? numberSent(run.args, [root]) : null;
    const [picked] = unchecked(effect.about);

    if (effect.kind === 'write' || effect.kind === 'grant' || effect.kind === 'edit') {
      const grows = effect.kind === 'grant' ? (after ?? 0) >= 1000 : before !== null && after !== null && after - before >= 1000;
      if (root && sent !== null && (effect.worth || effect.relative)) {
        const group = `number:${root.name}`;
        const change = effect.kind === 'grant' ? `${label} receives ${show(after)}` : `${label} goes from ${show(before)} to ${show(after)}`;
        if (Number.isNaN(after) && Number.isNaN(sent)) {
          drafts.push({
            ...shared, rule: 'nan', severity: effect.worth ? 'high' : 'medium', order: 3, group,
            title: `NaN gets past every check on ${root.name}`,
            detail: `0/0 is a number that is not smaller, larger or equal to anything, so no comparison refuses it. ${change}${label.endsWith('.Value') ? ', or to 0 if it is an IntValue' : ''}.`,
            fix: 'Refuse anything that is not a whole number inside the range you expect.', code: guard(root.name), above: '',
          });
        } else if (grows && sent < 0) {
          drafts.push({
            ...shared, rule: 'negative', severity: 'critical', order: 1, group,
            title: `A negative ${root.name} pays the player`,
            detail: `The cost becomes negative too, so taking it away adds to it. ${change}.`,
            fix: `Refuse ${root.name} below 1 before working out the price.`, code: guard(root.name), above: '',
          });
        } else if (grows && !(paid && !effect.worth)) {
          drafts.push({
            ...shared, rule: 'amount', severity: effect.worth ? 'critical' : 'high', order: 0, group,
            title: 'The player picks how much they get',
            detail: `Whatever arrives is added as it is. ${change}.`,
            fix: 'Let the player say what they did, and work out the amount on the server.', code: null,
          });
        }
      }
      const [key] = free(effect.keyRoots).filter((candidate) => run.args.some((arg) => isText(arg, candidate)));
      if (key) {
        const anyValue = free(effect.roots).length > 0;
        drafts.push({
          ...shared, rule: 'field', severity: anyValue ? 'high' : 'medium', order: 4, group: `field:${key.name}`,
          title: anyValue ? 'The player picks which field changes, and to what' : 'The player can create any field',
          detail: anyValue
            ? `${label} accepts every name, including the ones that hold money or levels.`
            : `${label} accepts every name, so a script can fill it until the save is too big or the server runs out of memory.`,
          fix: `Keep a list of the names a player can use and refuse the rest.`,
          code: `if type(${key.name}) ~= "string" or not ALLOWED[${key.name}] then return end`,
          above: 'local ALLOWED = { Music = true, Effects = true }',
        });
      }
    }

    if (effect.kind === 'damage') {
      if (root && sent !== null) {
        const wild = Number.isNaN(sent) || Math.abs(sent) >= 1000;
        if (wild && !(after !== null && Number.isFinite(after) && Math.abs(after) < 1000)) {
          drafts.push({
            ...shared, before: null, rule: 'damage', severity: 'high', order: Number.isNaN(sent) || sent < 0 ? 3 : 1, group: `damage:${root.name}`,
            title: 'The player decides how much damage they do',
            detail: Number.isNaN(sent)
              ? `${label} receives NaN. Health becomes NaN and no later hit can change it, so that character cannot be killed by damage.`
              : sent < 0
                ? `${label} receives ${show(after)}, which heals instead of hurting.`
                : `${label} receives ${show(after)}: any character dies in one hit.`,
            fix: 'Look the damage up on the server, from the weapon the player is holding.',
          });
        }
      }
      if (picked && !run.conditions.some((condition) => condition.distance && condition.about.has(picked))) {
        drafts.push({
          ...shared, before: null, after: null, rule: 'range', severity: 'medium', order: 5, group: `range:${picked.name}`,
          title: 'Hits land from any distance',
          detail: `The server never compares where the player is with where ${picked.name} is, so everyone in the map can be hit at once.`,
          fix: `Measure the distance on the server before accepting the hit.`,
          code: `if (root.Position - targetRoot.Position).Magnitude > MAX_REACH then return end`,
        });
      }
    }

    // Someone found by name is still someone else, but a thing found in a folder is one of the things in it.
    if (picked && (effect.kind === 'kick' || (picked.vetted === null && (effect.kind === 'destroy' || effect.kind === 'edit')))) {
      const what = { destroy: 'destroyed', kick: 'kicked', edit: 'changed' }[effect.kind];
      drafts.push({
        ...shared, rule: `target-${effect.kind}`, severity: effect.kind === 'edit' ? 'medium' : 'high', order: 4, group: `target:${picked.name}`,
        title: effect.kind === 'kick' ? 'Any player can kick any other' : `The player picks what gets ${what}`,
        detail: `${label} acts on ${picked.name} without asking if this player may do that. It works on any object they can see, including the map and other players.`,
        fix: effect.kind === 'kick' ? 'Check that the sender is an admin, on the server.' : `Check that ${picked.name} is in the folder you expect, or belongs to the player.`,
        above: effect.kind === 'kick' ? 'local ADMINS = { [1] = true }' : null,
        code: effect.kind === 'kick' ? 'if not ADMINS[player.UserId] then return end' : `if not ${picked.name}:IsDescendantOf(workspace.Pickups) then return end`,
      });
    }

    if (!root) continue;
    const once = { ...shared, before: null, after: null, group: `${effect.kind}:${root.name}` };
    if (effect.kind === 'code') {
      drafts.push({
        ...once, rule: 'code', severity: 'critical', order: 0, title: 'The player can run code on the server',
        detail: `${label} runs whatever ${root.name} says, with every power the server has.`, fix: 'Never load code that comes from a player.',
      });
    } else if (effect.kind === 'url') {
      drafts.push({
        ...once, rule: 'url', severity: 'high', order: 2, title: 'The player picks the address the server calls',
        detail: `${label} goes wherever ${root.name} says, using your server and its request limit.`, fix: 'Keep the addresses on the server and let the player pick one by name.',
      });
    } else if (effect.kind === 'save') {
      drafts.push({
        ...once, rule: 'save', severity: 'high', order: 2, title: 'The player picks which save is used',
        detail: `${label} uses ${root.name} as the key, so one player can reach the save of another.`, fix: 'Build the key from player.UserId.',
        code: 'local key = "Player_" .. player.UserId',
      });
    } else if (effect.kind === 'broadcast') {
      drafts.push({
        ...once, rule: 'broadcast', severity: 'medium', order: 6, title: 'Unfiltered text reaches other players',
        detail: `${label} repeats ${root.name} to other players as it came. Roblox requires text written by players to be filtered.`,
        fix: 'Pass it through TextService:FilterStringAsync before showing it to anyone.',
      });
    } else if (effect.kind === 'store') {
      drafts.push({
        ...once, rule: 'store', severity: 'high', order: 2, title: 'The player gets any item they name',
        detail: `${label} receives ${root.name} as it came, without checking that the item exists or was paid for.`,
        fix: 'Look the item up in a list on the server, and charge for it before adding it.',
        code: `local item = ITEMS[${root.name}]\nif not item then return end`,
      });
    }
  }
  return drafts;
}

function isText(arg: Hostile, root: Root): boolean {
  if (arg.root === root) return arg.kind === 'string' && arg.text === null;
  return [...arg.fields.values()].some((field) => isText(field, root));
}

/** The same line changing the same thing. */
const isSame = (a: Effect, b: Effect): boolean => a.line === b.line && a.file === b.file && a.label === b.label && a.owner === b.owner;

/** The same message many times in a row gave something every time and cost nothing. */
export function repeated(run: RunResult, times: number, start: number): Draft | null {
  if (run.unlisted || run.conditions.some((condition) => condition.guard)) return null;
  // Paying every time is a purchase, not a free reward. Losing health is not paying.
  const payments = run.effects.filter((effect) => !/\bHealth$/.test(effect.label) && effect.before !== null && effect.after !== null && effect.after < effect.before);
  if (payments.length >= times) return null;
  for (const effect of run.effects) {
    if (!effect.worth || effect.about.size > 0) continue;
    const same = run.effects.filter((other) => isSame(other, effect) && other.clock - start < 1);
    const gains = same.filter((other) => other.kind === 'grant' ? (other.after ?? 0) > 0 : other.before !== null && other.after !== null && other.after > other.before);
    if (gains.length < times) continue;
    const [before, after] = [gains[0]!.before, gains.at(-1)!.after];
    const isGrant = effect.kind === 'grant';
    return {
      rule: 'farm', severity: 'high', order: 3, group: 'farm', line: effect.line, file: effect.file, label: effect.label,
      title: 'A free reward, as many times as they like',
      detail: isGrant
        ? `${times} messages in the same instant called ${effect.label} ${times} times. A script can send hundreds each second.`
        : `${times} messages in the same instant took ${effect.label} from ${show(before)} to ${show(after)}. A script can send hundreds each second.`,
      fix: 'Remember when each player last did this, and refuse it before the time is up.',
      code: 'if os.clock() - (lastUse[player.UserId] or -COOLDOWN) < COOLDOWN then return end\nlastUse[player.UserId] = os.clock()',
      above: 'local COOLDOWN = 1\nlocal lastUse = {}',
      before: isGrant ? null : before, after: isGrant ? null : after,
    };
  }
  return null;
}

/** Two messages passed the same check, and the player had money for one. */
export function overspent(run: RunResult, cost: number): Draft | null {
  const last = run.effects.filter((effect) => effect.worth && effect.before !== null && effect.after !== null && effect.after < 0 && Number.isFinite(effect.after)).at(-1);
  if (!last) return null;
  return {
    rule: 'race', severity: 'high', order: 3, group: 'race', line: last.line, file: last.file, label: last.label,
    title: 'Two quick messages buy twice with the money of one',
    detail: `The handler waits between checking the money and taking it. A second message arrives in that gap and passes the same check: ${last.label} goes from ${show(cost)} to ${show(last.after)}.`,
    fix: 'Take the money right after checking it, before anything that waits.', code: null, above: null, before: cost, after: last.after,
  };
}

/** Both the first message and the repeated one got it. A loop started by the first one can also pay many times. */
export const gainedAgain = (run: RunResult, target: Effect): boolean =>
  [false, true].every((again) => run.effects.some((effect) => effect.again === again && effect.line === target.line && effect.file === target.file
    && effect.label === target.label && effect.before !== null && effect.after !== null && effect.after > effect.before));

/** A reward that can be taken once was taken twice, because the second message came in before the first one wrote it down. */
export function claimedTwice(run: RunResult, target: Effect): Draft | null {
  if (run.conditions.some((condition) => condition.guard) || !gainedAgain(run, target)) return null;
  // What the target changed belongs to another run, so it is found here by its place in the code.
  const first = run.effects.find((effect) => effect.line === target.line && effect.file === target.file && effect.label === target.label);
  const gains = run.effects.filter((effect) => first && isSame(effect, first) && effect.before !== null && effect.after !== null && effect.after > effect.before);
  if (gains.length < 2) return null;
  const [before, after] = [gains[0]!.before, gains.at(-1)!.after];
  return {
    rule: 'race', severity: 'high', order: 3, group: 'race', line: target.line, file: target.file, label: target.label,
    title: 'Two quick messages take the same reward twice',
    detail: `The handler waits between checking if the reward was taken and writing that down. A second message arrives in that gap and passes the same check: ${target.label} goes from ${show(before)} to ${show(after)}.`,
    fix: 'Note that the player took it right after checking, before anything that waits.', code: null, above: null, before, after,
  };
}

/** The same purchase by someone with nothing. */
export function unpaid(run: RunResult, target: Effect): Draft | null {
  if (run.conditions.some((condition) => condition.guard)) return null;
  const debt = run.effects.find((effect) => effect.line === target.line && effect.label === target.label && effect.before === 0 && effect.after !== null && effect.after < 0);
  if (!debt) return null;
  return {
    rule: 'unpaid', severity: 'high', order: 3, group: 'unpaid', line: debt.line, file: debt.file, label: debt.label,
    title: 'They can pay with money they do not have',
    detail: `Nothing checks the balance before taking from it. With 0, ${debt.label} goes to ${show(debt.after)} and the handler carries on.`,
    fix: 'Compare the balance with the price first, and stop when it is not enough.', code: null, above: null, before: 0, after: debt.after,
  };
}
