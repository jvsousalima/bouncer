import { t } from '../language.js';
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
  n === null ? t('nothing', 'nada') : Number.isNaN(n) ? 'NaN' : !Number.isFinite(n) ? (n > 0 ? t('infinity', 'infinito') : t('-infinity', '-infinito')) : n.toLocaleString(t('en-US', 'pt-BR'));

/** "Coins goes from 100 to 200". The page cuts the sentence here when it already shows the numbers. */
const moves = (label: string, before: number | null, after: number | null): string =>
  t(`${label} goes from ${show(before)} to ${show(after)}`, `${label} passa de ${show(before)} para ${show(after)}`);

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
        title: t('One message freezes the server', 'Uma mensagem trava o servidor'),
        detail: t(`The loop runs as many times as ${root.name} says. Nobody in the server can play until Roblox stops the script, and the message can be sent again right after.`, `O loop roda quantas vezes ${root.name} mandar. Ninguém no servidor consegue jogar até o Roblox parar o script, e a mensagem pode ser enviada de novo logo depois.`),
        fix: t(`Refuse ${root.name} when it is above the most a player could need.`, `Recuse ${root.name} acima do máximo de que um jogador precisaria.`), code: guard(root.name), above: '',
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
        const change = effect.kind === 'grant' ? `${label} ${t('receives', 'recebe')} ${show(after)}` : moves(label, before, after);
        if (Number.isNaN(after) && Number.isNaN(sent)) {
          drafts.push({
            ...shared, rule: 'nan', severity: effect.worth ? 'high' : 'medium', order: 3, group,
            title: t(`NaN gets past every check on ${root.name}`, `NaN passa por todas as verificações de ${root.name}`),
            detail: `${t('0/0 is a number that is not smaller, larger or equal to anything, so no comparison refuses it.', '0/0 é um número que não é menor, maior nem igual a nada, então nenhuma comparação o recusa.')} ${change}${label.endsWith('.Value') ? t(', or to 0 if it is an IntValue', ', ou para 0 se for um IntValue') : ''}.`,
            fix: t('Refuse anything that is not a whole number inside the range you expect.', 'Recuse tudo o que não for um número inteiro dentro da faixa que você espera.'), code: guard(root.name), above: '',
          });
        } else if (grows && sent < 0) {
          drafts.push({
            ...shared, rule: 'negative', severity: 'critical', order: 1, group,
            title: t(`A negative ${root.name} pays the player`, `Um ${root.name} negativo dá dinheiro ao jogador`),
            detail: `${t('The cost becomes negative too, so taking it away adds to it.', 'O custo também fica negativo, então descontar acaba somando.')} ${change}.`,
            fix: t(`Refuse ${root.name} below 1 before working out the price.`, `Recuse ${root.name} abaixo de 1 antes de calcular o preço.`), code: guard(root.name), above: '',
          });
        } else if (grows && !(paid && !effect.worth)) {
          drafts.push({
            ...shared, rule: 'amount', severity: effect.worth ? 'critical' : 'high', order: 0, group,
            title: t('The player picks how much they get', 'O jogador escolhe quanto ganha'),
            detail: `${t('Whatever arrives is added as it is.', 'O que chega é somado do jeito que veio.')} ${change}.`,
            fix: t('Let the player say what they did, and work out the amount on the server.', 'Deixe o jogador dizer o que fez e calcule a quantidade no servidor.'), code: null,
          });
        }
      }
      const [key] = free(effect.keyRoots).filter((candidate) => run.args.some((arg) => isText(arg, candidate)));
      if (key) {
        const anyValue = free(effect.roots).length > 0;
        drafts.push({
          ...shared, rule: 'field', severity: anyValue ? 'high' : 'medium', order: 4, group: `field:${key.name}`,
          title: anyValue ? t('The player picks which field changes, and to what', 'O jogador escolhe qual campo muda, e para quê') : t('The player can create any field', 'O jogador pode criar qualquer campo'),
          detail: anyValue
            ? t(`${label} accepts every name, including the ones that hold money or levels.`, `${label} aceita qualquer nome, inclusive os que guardam dinheiro ou nível.`)
            : t(`${label} accepts every name, so a script can fill it until the save is too big or the server runs out of memory.`, `${label} aceita qualquer nome, então um script pode encher isso até o save ficar grande demais ou o servidor ficar sem memória.`),
          fix: t(`Keep a list of the names a player can use and refuse the rest.`, `Tenha uma lista dos nomes que o jogador pode usar e recuse o resto.`),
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
            title: t('The player decides how much damage they do', 'O jogador decide quanto dano causa'),
            detail: Number.isNaN(sent)
              ? t(`${label} receives NaN. Health becomes NaN and no later hit can change it, so that character cannot be killed by damage.`, `${label} recebe NaN. A vida vira NaN e nenhum golpe depois consegue mudar isso, então esse personagem não morre mais por dano.`)
              : sent < 0
                ? t(`${label} receives ${show(after)}, which heals instead of hurting.`, `${label} recebe ${show(after)}, que cura em vez de machucar.`)
                : t(`${label} receives ${show(after)}: any character dies in one hit.`, `${label} recebe ${show(after)}: qualquer personagem morre com um golpe.`),
            fix: t('Look the damage up on the server, from the weapon the player is holding.', 'Busque o dano no servidor, pela arma que o jogador está segurando.'),
          });
        }
      }
      if (picked && !run.conditions.some((condition) => condition.distance && condition.about.has(picked))) {
        drafts.push({
          ...shared, before: null, after: null, rule: 'range', severity: 'medium', order: 5, group: `range:${picked.name}`,
          title: t('Hits land from any distance', 'Os golpes acertam de qualquer distância'),
          detail: t(`The server never compares where the player is with where ${picked.name} is, so everyone in the map can be hit at once.`, `O servidor nunca compara onde o jogador está com onde ${picked.name} está, então dá para acertar todo mundo do mapa de uma vez.`),
          fix: t(`Measure the distance on the server before accepting the hit.`, `Meça a distância no servidor antes de aceitar o golpe.`),
          code: `if (root.Position - targetRoot.Position).Magnitude > MAX_REACH then return end`,
        });
      }
    }

    // Someone found by name is still someone else, but a thing found in a folder is one of the things in it.
    if (picked && (effect.kind === 'kick' || (picked.vetted === null && (effect.kind === 'destroy' || effect.kind === 'edit')))) {
      const what = { destroy: t('destroyed', 'destruído'), kick: t('kicked', 'expulso'), edit: t('changed', 'mudado') }[effect.kind];
      drafts.push({
        ...shared, rule: `target-${effect.kind}`, severity: effect.kind === 'edit' ? 'medium' : 'high', order: 4, group: `target:${picked.name}`,
        title: effect.kind === 'kick' ? t('Any player can kick any other', 'Qualquer jogador pode expulsar qualquer outro') : t(`The player picks what gets ${what}`, `O jogador escolhe o que é ${what}`),
        detail: t(`${label} acts on ${picked.name} without asking if this player may do that. It works on any object they can see, including the map and other players.`, `${label} age em ${picked.name} sem perguntar se este jogador pode fazer isso. Funciona com qualquer objeto que ele veja, inclusive o mapa e outros jogadores.`),
        fix: effect.kind === 'kick' ? t('Check that the sender is an admin, on the server.', 'Confira no servidor se quem enviou é admin.') : t(`Check that ${picked.name} is in the folder you expect, or belongs to the player.`, `Confira se ${picked.name} está na pasta que você espera ou pertence ao jogador.`),
        above: effect.kind === 'kick' ? 'local ADMINS = { [1] = true }' : null,
        code: effect.kind === 'kick' ? 'if not ADMINS[player.UserId] then return end' : `if not ${picked.name}:IsDescendantOf(workspace.Pickups) then return end`,
      });
    }

    if (!root) continue;
    const once = { ...shared, before: null, after: null, group: `${effect.kind}:${root.name}` };
    if (effect.kind === 'code') {
      drafts.push({
        ...once, rule: 'code', severity: 'critical', order: 0, title: t('The player can run code on the server', 'O jogador pode rodar código no servidor'),
        detail: t(`${label} runs whatever ${root.name} says, with every power the server has.`, `${label} executa o que ${root.name} mandar, com todos os poderes do servidor.`), fix: t('Never load code that comes from a player.', 'Nunca carregue código que vem de um jogador.'),
      });
    } else if (effect.kind === 'url') {
      drafts.push({
        ...once, rule: 'url', severity: 'high', order: 2, title: t('The player picks the address the server calls', 'O jogador escolhe o endereço que o servidor chama'),
        detail: t(`${label} goes wherever ${root.name} says, using your server and its request limit.`, `${label} vai aonde ${root.name} mandar, usando o seu servidor e o limite de requisições dele.`), fix: t('Keep the addresses on the server and let the player pick one by name.', 'Guarde os endereços no servidor e deixe o jogador escolher um pelo nome.'),
      });
    } else if (effect.kind === 'save') {
      drafts.push({
        ...once, rule: 'save', severity: 'high', order: 2, title: t('The player picks which save is used', 'O jogador escolhe qual save é usado'),
        detail: t(`${label} uses ${root.name} as the key, so one player can reach the save of another.`, `${label} usa ${root.name} como chave, então um jogador alcança o save de outro.`), fix: t('Build the key from player.UserId.', 'Monte a chave a partir de player.UserId.'),
        code: 'local key = "Player_" .. player.UserId',
      });
    } else if (effect.kind === 'broadcast') {
      drafts.push({
        ...once, rule: 'broadcast', severity: 'medium', order: 6, title: t('Unfiltered text reaches other players', 'Texto sem filtro chega a outros jogadores'),
        detail: t(`${label} repeats ${root.name} to other players as it came. Roblox requires text written by players to be filtered.`, `${label} repete ${root.name} para outros jogadores do jeito que veio. O Roblox exige que textos escritos por jogadores sejam filtrados.`),
        fix: t('Pass it through TextService:FilterStringAsync before showing it to anyone.', 'Passe por TextService:FilterStringAsync antes de mostrar a alguém.'),
      });
    } else if (effect.kind === 'store') {
      drafts.push({
        ...once, rule: 'store', severity: 'high', order: 2, title: t('The player gets any item they name', 'O jogador ganha qualquer item que disser'),
        detail: t(`${label} receives ${root.name} as it came, without checking that the item exists or was paid for.`, `${label} recebe ${root.name} do jeito que veio, sem conferir se o item existe ou foi pago.`),
        fix: t('Look the item up in a list on the server, and charge for it before adding it.', 'Procure o item em uma lista no servidor e cobre por ele antes de adicionar.'),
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
      title: t('A free reward, as many times as they like', 'Uma recompensa grátis, quantas vezes quiserem'),
      detail: isGrant
        ? t(`${times} messages in the same instant called ${effect.label} ${times} times. A script can send hundreds each second.`, `${times} mensagens no mesmo instante chamaram ${effect.label} ${times} vezes. Um script consegue enviar centenas por segundo.`)
        : t(`${times} messages in the same instant took ${effect.label} from ${show(before)} to ${show(after)}. A script can send hundreds each second.`, `${times} mensagens no mesmo instante levaram ${effect.label} de ${show(before)} para ${show(after)}. Um script consegue enviar centenas por segundo.`),
      fix: t('Remember when each player last did this, and refuse it before the time is up.', 'Guarde quando cada jogador fez isso pela última vez e recuse antes de o tempo passar.'),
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
    title: t('Two quick messages buy twice with the money of one', 'Duas mensagens rápidas compram duas vezes com o dinheiro de uma'),
    detail: `${t('The handler waits between checking the money and taking it. A second message arrives in that gap and passes the same check', 'A função espera entre conferir o dinheiro e descontar. Uma segunda mensagem chega nesse intervalo e passa pela mesma verificação')}: ${moves(last.label, cost, last.after)}.`,
    fix: t('Take the money right after checking it, before anything that waits.', 'Desconte o dinheiro logo depois de conferir, antes de qualquer coisa que espere.'), code: null, above: null, before: cost, after: last.after,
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
    title: t('Two quick messages take the same reward twice', 'Duas mensagens rápidas pegam a mesma recompensa duas vezes'),
    detail: `${t('The handler waits between checking if the reward was taken and writing that down. A second message arrives in that gap and passes the same check', 'A função espera entre conferir se a recompensa já foi pega e anotar isso. Uma segunda mensagem chega nesse intervalo e passa pela mesma verificação')}: ${moves(target.label, before, after)}.`,
    fix: t('Note that the player took it right after checking, before anything that waits.', 'Anote que o jogador pegou logo depois de conferir, antes de qualquer coisa que espere.'), code: null, above: null, before, after,
  };
}

/** The same purchase by someone with nothing. */
export function unpaid(run: RunResult, target: Effect): Draft | null {
  if (run.conditions.some((condition) => condition.guard)) return null;
  const debt = run.effects.find((effect) => effect.line === target.line && effect.label === target.label && effect.before === 0 && effect.after !== null && effect.after < 0);
  if (!debt) return null;
  return {
    rule: 'unpaid', severity: 'high', order: 3, group: 'unpaid', line: debt.line, file: debt.file, label: debt.label,
    title: t('They can pay with money they do not have', 'Dá para pagar com dinheiro que não tem'),
    detail: t(`Nothing checks the balance before taking from it. With 0, ${debt.label} goes to ${show(debt.after)} and the handler carries on.`, `Nada confere o saldo antes de descontar. Com 0, ${debt.label} vai para ${show(debt.after)} e a função continua.`),
    fix: t('Compare the balance with the price first, and stop when it is not enough.', 'Compare o saldo com o preço primeiro e pare quando não for suficiente.'), code: null, above: null, before: 0, after: debt.after,
  };
}
