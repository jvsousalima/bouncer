// Made from src/action by "npm run bundle". Change it there.

// src/action/run.ts
import { appendFileSync, readFileSync } from "node:fs";

// src/language.ts
var now = "en";
var t = (en, pt) => now === "pt" ? pt : en;

// src/engine/judge.ts
var ORDER = ["critical", "high", "medium", "low"];
var severityOf = (draft) => ORDER.indexOf(draft.severity);
var free = (roots) => [...roots].filter((root) => root.vetted === null);
var unchecked = (roots) => [...roots].filter((root) => root.vetted !== "check");
function numberSent(args, roots) {
  for (const arg of args) {
    if (arg.number !== null && roots.includes(arg.root)) return arg.number;
    const inside = numberSent(arg.fields.values(), roots);
    if (inside !== null) return inside;
  }
  return null;
}
var show = (n) => n === null ? t("nothing", "nada") : Number.isNaN(n) ? "NaN" : !Number.isFinite(n) ? n > 0 ? t("infinity", "infinito") : t("-infinity", "-infinito") : n.toLocaleString(t("en-US", "pt-BR"));
var moves = (label, before, after) => t(`${label} goes from ${show(before)} to ${show(after)}`, `${label} passa de ${show(before)} para ${show(after)}`);
var guard = (name) => `if type(${name}) ~= "number" or ${name} % 1 ~= 0 or ${name} < 1 or ${name} > 100 then return end`;
function judge(run2) {
  const drafts = [];
  const base = { code: null, above: null, before: null, after: null };
  const paid = run2.effects.some((effect) => effect.worth && effect.before !== null && effect.after !== null && effect.after < effect.before);
  if (run2.stop?.reason === "freeze") {
    const [root] = free(run2.stop.roots);
    if (root) {
      drafts.push({
        ...base,
        rule: "freeze",
        severity: "critical",
        order: 0,
        group: `freeze:${root.name}`,
        line: run2.stop.line,
        file: run2.stop.file,
        label: root.name,
        title: t("One message freezes the server", "Uma mensagem trava o servidor"),
        detail: t(`The loop runs as many times as ${root.name} says. Nobody in the server can play until Roblox stops the script, and the message can be sent again right after.`, `O loop roda quantas vezes ${root.name} mandar. Ninguém no servidor consegue jogar até o Roblox parar o script, e a mensagem pode ser enviada de novo logo depois.`),
        fix: t(`Refuse ${root.name} when it is above the most a player could need.`, `Recuse ${root.name} acima do máximo de que um jogador precisaria.`),
        code: guard(root.name),
        above: ""
      });
    }
  }
  for (const effect of run2.effects) {
    const { label, line, file, before, after } = effect;
    const shared = { ...base, label, line, file, before, after };
    const [root] = free(effect.roots);
    const sent = root ? numberSent(run2.args, [root]) : null;
    const [picked] = unchecked(effect.about);
    if (effect.kind === "write" || effect.kind === "grant" || effect.kind === "edit") {
      const grows = effect.kind === "grant" ? (after ?? 0) >= 1e3 : before !== null && after !== null && after - before >= 1e3;
      if (root && sent !== null && (effect.worth || effect.relative)) {
        const group = `number:${root.name}`;
        const change = effect.kind === "grant" ? `${label} ${t("receives", "recebe")} ${show(after)}` : moves(label, before, after);
        if (Number.isNaN(after) && Number.isNaN(sent)) {
          drafts.push({
            ...shared,
            rule: "nan",
            severity: effect.worth ? "high" : "medium",
            order: 3,
            group,
            title: t(`NaN gets past every check on ${root.name}`, `NaN passa por todas as verificações de ${root.name}`),
            detail: `${t("0/0 is a number that is not smaller, larger or equal to anything, so no comparison refuses it.", "0/0 é um número que não é menor, maior nem igual a nada, então nenhuma comparação o recusa.")} ${change}${label.endsWith(".Value") ? t(", or to 0 if it is an IntValue", ", ou para 0 se for um IntValue") : ""}.`,
            fix: t("Refuse anything that is not a whole number inside the range you expect.", "Recuse tudo o que não for um número inteiro dentro da faixa que você espera."),
            code: guard(root.name),
            above: ""
          });
        } else if (grows && sent < 0) {
          drafts.push({
            ...shared,
            rule: "negative",
            severity: "critical",
            order: 1,
            group,
            title: t(`A negative ${root.name} pays the player`, `Um ${root.name} negativo dá dinheiro ao jogador`),
            detail: `${t("The cost becomes negative too, so taking it away adds to it.", "O custo também fica negativo, então descontar acaba somando.")} ${change}.`,
            fix: t(`Refuse ${root.name} below 1 before working out the price.`, `Recuse ${root.name} abaixo de 1 antes de calcular o preço.`),
            code: guard(root.name),
            above: ""
          });
        } else if (grows && !(paid && !effect.worth)) {
          drafts.push({
            ...shared,
            rule: "amount",
            severity: effect.worth ? "critical" : "high",
            order: 0,
            group,
            title: t("The player picks how much they get", "O jogador escolhe quanto ganha"),
            detail: `${t("Whatever arrives is added as it is.", "O que chega é somado do jeito que veio.")} ${change}.`,
            fix: t("Let the player say what they did, and work out the amount on the server.", "Deixe o jogador dizer o que fez e calcule a quantidade no servidor."),
            code: null
          });
        }
      }
      const [key] = free(effect.keyRoots).filter((candidate) => run2.args.some((arg) => isText(arg, candidate)));
      if (key) {
        const anyValue = free(effect.roots).length > 0;
        drafts.push({
          ...shared,
          rule: "field",
          severity: anyValue ? "high" : "medium",
          order: 4,
          group: `field:${key.name}`,
          title: anyValue ? t("The player picks which field changes, and to what", "O jogador escolhe qual campo muda, e para quê") : t("The player can create any field", "O jogador pode criar qualquer campo"),
          detail: anyValue ? t(`${label} accepts every name, including the ones that hold money or levels.`, `${label} aceita qualquer nome, inclusive os que guardam dinheiro ou nível.`) : t(`${label} accepts every name, so a script can fill it until the save is too big or the server runs out of memory.`, `${label} aceita qualquer nome, então um script pode encher isso até o save ficar grande demais ou o servidor ficar sem memória.`),
          fix: t(`Keep a list of the names a player can use and refuse the rest.`, `Tenha uma lista dos nomes que o jogador pode usar e recuse o resto.`),
          code: `if type(${key.name}) ~= "string" or not ALLOWED[${key.name}] then return end`,
          above: "local ALLOWED = { Music = true, Effects = true }"
        });
      }
    }
    if (effect.kind === "damage") {
      if (root && sent !== null) {
        const wild = Number.isNaN(sent) || Math.abs(sent) >= 1e3;
        if (wild && !(after !== null && Number.isFinite(after) && Math.abs(after) < 1e3)) {
          drafts.push({
            ...shared,
            before: null,
            rule: "damage",
            severity: "high",
            order: Number.isNaN(sent) || sent < 0 ? 3 : 1,
            group: `damage:${root.name}`,
            title: t("The player decides how much damage they do", "O jogador decide quanto dano causa"),
            detail: Number.isNaN(sent) ? t(`${label} receives NaN. Health becomes NaN and no later hit can change it, so that character cannot be killed by damage.`, `${label} recebe NaN. A vida vira NaN e nenhum golpe depois consegue mudar isso, então esse personagem não morre mais por dano.`) : sent < 0 ? t(`${label} receives ${show(after)}, which heals instead of hurting.`, `${label} recebe ${show(after)}, que cura em vez de machucar.`) : t(`${label} receives ${show(after)}: any character dies in one hit.`, `${label} recebe ${show(after)}: qualquer personagem morre com um golpe.`),
            fix: t("Look the damage up on the server, from the weapon the player is holding.", "Busque o dano no servidor, pela arma que o jogador está segurando.")
          });
        }
      }
      if (picked && !run2.conditions.some((condition) => condition.distance && condition.about.has(picked))) {
        drafts.push({
          ...shared,
          before: null,
          after: null,
          rule: "range",
          severity: "medium",
          order: 5,
          group: `range:${picked.name}`,
          title: t("Hits land from any distance", "Os golpes acertam de qualquer distância"),
          detail: t(`The server never compares where the player is with where ${picked.name} is, so everyone in the map can be hit at once.`, `O servidor nunca compara onde o jogador está com onde ${picked.name} está, então dá para acertar todo mundo do mapa de uma vez.`),
          fix: t(`Measure the distance on the server before accepting the hit.`, `Meça a distância no servidor antes de aceitar o golpe.`),
          code: `if (root.Position - targetRoot.Position).Magnitude > MAX_REACH then return end`
        });
      }
    }
    if (picked && (effect.kind === "kick" || picked.vetted === null && (effect.kind === "destroy" || effect.kind === "edit"))) {
      const what = { destroy: t("destroyed", "destruído"), kick: t("kicked", "expulso"), edit: t("changed", "mudado") }[effect.kind];
      drafts.push({
        ...shared,
        rule: `target-${effect.kind}`,
        severity: effect.kind === "edit" ? "medium" : "high",
        order: 4,
        group: `target:${picked.name}`,
        title: effect.kind === "kick" ? t("Any player can kick any other", "Qualquer jogador pode expulsar qualquer outro") : t(`The player picks what gets ${what}`, `O jogador escolhe o que é ${what}`),
        detail: t(`${label} acts on ${picked.name} without asking if this player may do that. It works on any object they can see, including the map and other players.`, `${label} age em ${picked.name} sem perguntar se este jogador pode fazer isso. Funciona com qualquer objeto que ele veja, inclusive o mapa e outros jogadores.`),
        fix: effect.kind === "kick" ? t("Check that the sender is an admin, on the server.", "Confira no servidor se quem enviou é admin.") : t(`Check that ${picked.name} is in the folder you expect, or belongs to the player.`, `Confira se ${picked.name} está na pasta que você espera ou pertence ao jogador.`),
        above: effect.kind === "kick" ? "local ADMINS = { [1] = true }" : null,
        code: effect.kind === "kick" ? "if not ADMINS[player.UserId] then return end" : `if not ${picked.name}:IsDescendantOf(workspace.Pickups) then return end`
      });
    }
    if (!root) continue;
    const once = { ...shared, before: null, after: null, group: `${effect.kind}:${root.name}` };
    if (effect.kind === "code") {
      drafts.push({
        ...once,
        rule: "code",
        severity: "critical",
        order: 0,
        title: t("The player can run code on the server", "O jogador pode rodar código no servidor"),
        detail: t(`${label} runs whatever ${root.name} says, with every power the server has.`, `${label} executa o que ${root.name} mandar, com todos os poderes do servidor.`),
        fix: t("Never load code that comes from a player.", "Nunca carregue código que vem de um jogador.")
      });
    } else if (effect.kind === "url") {
      drafts.push({
        ...once,
        rule: "url",
        severity: "high",
        order: 2,
        title: t("The player picks the address the server calls", "O jogador escolhe o endereço que o servidor chama"),
        detail: t(`${label} goes wherever ${root.name} says, using your server and its request limit.`, `${label} vai aonde ${root.name} mandar, usando o seu servidor e o limite de requisições dele.`),
        fix: t("Keep the addresses on the server and let the player pick one by name.", "Guarde os endereços no servidor e deixe o jogador escolher um pelo nome.")
      });
    } else if (effect.kind === "save") {
      drafts.push({
        ...once,
        rule: "save",
        severity: "high",
        order: 2,
        title: t("The player picks which save is used", "O jogador escolhe qual save é usado"),
        detail: t(`${label} uses ${root.name} as the key, so one player can reach the save of another.`, `${label} usa ${root.name} como chave, então um jogador alcança o save de outro.`),
        fix: t("Build the key from player.UserId.", "Monte a chave a partir de player.UserId."),
        code: 'local key = "Player_" .. player.UserId'
      });
    } else if (effect.kind === "broadcast") {
      drafts.push({
        ...once,
        rule: "broadcast",
        severity: "medium",
        order: 6,
        title: t("Unfiltered text reaches other players", "Texto sem filtro chega a outros jogadores"),
        detail: t(`${label} repeats ${root.name} to other players as it came. Roblox requires text written by players to be filtered.`, `${label} repete ${root.name} para outros jogadores do jeito que veio. O Roblox exige que textos escritos por jogadores sejam filtrados.`),
        fix: t("Pass it through TextService:FilterStringAsync before showing it to anyone.", "Passe por TextService:FilterStringAsync antes de mostrar a alguém.")
      });
    } else if (effect.kind === "store") {
      drafts.push({
        ...once,
        rule: "store",
        severity: "high",
        order: 2,
        title: t("The player gets any item they name", "O jogador ganha qualquer item que disser"),
        detail: t(`${label} receives ${root.name} as it came, without checking that the item exists or was paid for.`, `${label} recebe ${root.name} do jeito que veio, sem conferir se o item existe ou foi pago.`),
        fix: t("Look the item up in a list on the server, and charge for it before adding it.", "Procure o item em uma lista no servidor e cobre por ele antes de adicionar."),
        code: `local item = ITEMS[${root.name}]
if not item then return end`
      });
    }
  }
  return drafts;
}
function isText(arg, root) {
  if (arg.root === root) return arg.kind === "string" && arg.text === null;
  return [...arg.fields.values()].some((field) => isText(field, root));
}
var isSame = (a, b) => a.line === b.line && a.file === b.file && a.label === b.label && a.owner === b.owner;
function repeated(run2, times, start) {
  if (run2.unlisted || run2.conditions.some((condition) => condition.guard)) return null;
  const payments = run2.effects.filter((effect) => !/\bHealth$/.test(effect.label) && effect.before !== null && effect.after !== null && effect.after < effect.before);
  if (payments.length >= times) return null;
  for (const effect of run2.effects) {
    if (!effect.worth || effect.about.size > 0) continue;
    const same = run2.effects.filter((other) => isSame(other, effect) && other.clock - start < 1);
    const gains = same.filter((other) => other.kind === "grant" ? (other.after ?? 0) > 0 : other.before !== null && other.after !== null && other.after > other.before);
    if (gains.length < times) continue;
    const [before, after] = [gains[0].before, gains.at(-1).after];
    const isGrant = effect.kind === "grant";
    return {
      rule: "farm",
      severity: "high",
      order: 3,
      group: "farm",
      line: effect.line,
      file: effect.file,
      label: effect.label,
      title: t("A free reward, as many times as they like", "Uma recompensa grátis, quantas vezes quiserem"),
      detail: isGrant ? t(`${times} messages in the same instant called ${effect.label} ${times} times. A script can send hundreds each second.`, `${times} mensagens no mesmo instante chamaram ${effect.label} ${times} vezes. Um script consegue enviar centenas por segundo.`) : t(`${times} messages in the same instant took ${effect.label} from ${show(before)} to ${show(after)}. A script can send hundreds each second.`, `${times} mensagens no mesmo instante levaram ${effect.label} de ${show(before)} para ${show(after)}. Um script consegue enviar centenas por segundo.`),
      fix: t("Remember when each player last did this, and refuse it before the time is up.", "Guarde quando cada jogador fez isso pela última vez e recuse antes de o tempo passar."),
      code: "if os.clock() - (lastUse[player.UserId] or -COOLDOWN) < COOLDOWN then return end\nlastUse[player.UserId] = os.clock()",
      above: "local COOLDOWN = 1\nlocal lastUse = {}",
      before: isGrant ? null : before,
      after: isGrant ? null : after
    };
  }
  return null;
}
function overspent(run2, cost) {
  const last = run2.effects.filter((effect) => effect.worth && effect.before !== null && effect.after !== null && effect.after < 0 && Number.isFinite(effect.after)).at(-1);
  if (!last) return null;
  return {
    rule: "race",
    severity: "high",
    order: 3,
    group: "race",
    line: last.line,
    file: last.file,
    label: last.label,
    title: t("Two quick messages buy twice with the money of one", "Duas mensagens rápidas compram duas vezes com o dinheiro de uma"),
    detail: `${t("The handler waits between checking the money and taking it. A second message arrives in that gap and passes the same check", "A função espera entre conferir o dinheiro e descontar. Uma segunda mensagem chega nesse intervalo e passa pela mesma verificação")}: ${moves(last.label, cost, last.after)}.`,
    fix: t("Take the money right after checking it, before anything that waits.", "Desconte o dinheiro logo depois de conferir, antes de qualquer coisa que espere."),
    code: null,
    above: null,
    before: cost,
    after: last.after
  };
}
var gainedAgain = (run2, target) => [false, true].every((again) => run2.effects.some((effect) => effect.again === again && effect.line === target.line && effect.file === target.file && effect.label === target.label && effect.before !== null && effect.after !== null && effect.after > effect.before));
function claimedTwice(run2, target) {
  if (run2.conditions.some((condition) => condition.guard) || !gainedAgain(run2, target)) return null;
  const first = run2.effects.find((effect) => effect.line === target.line && effect.file === target.file && effect.label === target.label);
  const gains = run2.effects.filter((effect) => first && isSame(effect, first) && effect.before !== null && effect.after !== null && effect.after > effect.before);
  if (gains.length < 2) return null;
  const [before, after] = [gains[0].before, gains.at(-1).after];
  return {
    rule: "race",
    severity: "high",
    order: 3,
    group: "race",
    line: target.line,
    file: target.file,
    label: target.label,
    title: t("Two quick messages take the same reward twice", "Duas mensagens rápidas pegam a mesma recompensa duas vezes"),
    detail: `${t("The handler waits between checking if the reward was taken and writing that down. A second message arrives in that gap and passes the same check", "A função espera entre conferir se a recompensa já foi pega e anotar isso. Uma segunda mensagem chega nesse intervalo e passa pela mesma verificação")}: ${moves(target.label, before, after)}.`,
    fix: t("Note that the player took it right after checking, before anything that waits.", "Anote que o jogador pegou logo depois de conferir, antes de qualquer coisa que espere."),
    code: null,
    above: null,
    before,
    after
  };
}
function unpaid(run2, target) {
  if (run2.conditions.some((condition) => condition.guard)) return null;
  const debt = run2.effects.find((effect) => effect.line === target.line && effect.label === target.label && effect.before === 0 && effect.after !== null && effect.after < 0);
  if (!debt) return null;
  return {
    rule: "unpaid",
    severity: "high",
    order: 3,
    group: "unpaid",
    line: debt.line,
    file: debt.file,
    label: debt.label,
    title: t("They can pay with money they do not have", "Dá para pagar com dinheiro que não tem"),
    detail: t(`Nothing checks the balance before taking from it. With 0, ${debt.label} goes to ${show(debt.after)} and the handler carries on.`, `Nada confere o saldo antes de descontar. Com 0, ${debt.label} vai para ${show(debt.after)} e a função continua.`),
    fix: t("Compare the balance with the price first, and stop when it is not enough.", "Compare o saldo com o preço primeiro e pare quando não for suficiente."),
    code: null,
    above: null,
    before: 0,
    after: debt.after
  };
}

// src/luau/lexer.ts
var LuauError = class extends Error {
  constructor(message, line) {
    super(message);
    this.line = line;
  }
  line;
};
var KEYWORDS = /* @__PURE__ */ new Set([
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while"
]);
var SYMBOLS = [
  "...",
  "..=",
  "//=",
  "==",
  "~=",
  "<=",
  ">=",
  "->",
  "::",
  "..",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "^=",
  "//",
  "+",
  "-",
  "*",
  "/",
  "%",
  "^",
  "#",
  "<",
  ">",
  "=",
  "(",
  ")",
  "{",
  "}",
  "[",
  "]",
  ";",
  ":",
  ",",
  ".",
  "|",
  "&",
  "?",
  "@"
];
var ESCAPES = {
  n: "\n",
  t: "	",
  r: "\r",
  a: "\x07",
  b: "\b",
  f: "\f",
  v: "\v",
  "\n": "\n"
};
var Lexer = class {
  constructor(source) {
    this.source = source;
    if (source.startsWith("#!")) this.skipLine();
  }
  source;
  at = 0;
  line = 1;
  comments = [];
  /** Reads tokens up to the end, or up to the "}" that closes an interpolated expression. */
  read(nested) {
    const tokens = [];
    let depth = 0;
    for (; ; ) {
      const token = this.next();
      if (nested && token.kind === "end") throw new LuauError(t("This string is never closed.", "Este texto entre aspas nunca é fechado."), token.line);
      if (nested && token.text === "}" && token.kind === "symbol" && depth-- === 0) {
        tokens.push({ kind: "end", text: "", start: token.start, end: token.start, line: token.line });
        return tokens;
      }
      if (token.kind === "symbol" && token.text === "{") depth++;
      tokens.push(token);
      if (token.kind === "end") return tokens;
    }
  }
  skipLine() {
    while (this.at < this.source.length && this.source[this.at] !== "\n") this.at++;
  }
  /** Text of [[...]] or [=[...]=] starting here, or null when it is not one. */
  longBracket() {
    const open = /\[(=*)\[/y;
    open.lastIndex = this.at;
    const match = open.exec(this.source);
    if (!match) return null;
    const close = `]${match[1]}]`;
    const from = this.at + match[0].length;
    const to = this.source.indexOf(close, from);
    if (to === -1) throw new LuauError(t("This text or comment is never closed.", "Este texto ou comentário nunca é fechado."), this.line);
    const text = this.source.slice(from, to);
    this.line += text.split("\n").length - 1;
    this.at = to + close.length;
    return text.replace(/^\r?\n/, "");
  }
  skipSpace() {
    for (; ; ) {
      const char = this.source[this.at];
      if (char === "\n") {
        this.line++;
        this.at++;
      } else if (char !== void 0 && /\s/.test(char)) {
        this.at++;
      } else if (this.source.startsWith("--", this.at)) {
        const start = this.at;
        this.at += 2;
        if (this.longBracket() === null) this.skipLine();
        this.comments.push({ start, end: this.at });
      } else return;
    }
  }
  next() {
    this.skipSpace();
    const { source, line } = this;
    const start = this.at;
    const token = (kind, extra = {}) => ({
      kind,
      text: source.slice(start, this.at),
      start,
      end: this.at,
      line,
      ...extra
    });
    const char = source[start];
    if (char === void 0) return token("end");
    if (/[A-Za-z_]/.test(char)) {
      while (/\w/.test(source[this.at] ?? "")) this.at++;
      return token(KEYWORDS.has(source.slice(start, this.at)) ? "keyword" : "name");
    }
    if (/\d/.test(char) || char === "." && /\d/.test(source[start + 1] ?? "")) {
      const pattern = /0[xX][\da-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?[\d_]+)?/y;
      pattern.lastIndex = start;
      this.at += pattern.exec(source)[0].length;
      const text = source.slice(start, this.at).replaceAll("_", "");
      return token("number", { value: Number(text) });
    }
    if (char === '"' || char === "'") {
      this.at++;
      const value = this.quoted(char, line);
      this.at++;
      return token("string", { value });
    }
    if (char === "`") return this.interpolated(token);
    if (char === "[") {
      const value = this.longBracket();
      if (value !== null) return token("string", { value });
    }
    const symbol = SYMBOLS.find((text) => source.startsWith(text, start));
    if (!symbol) throw new LuauError(`${t("Unexpected character", "Caractere inesperado")}: ${char}`, line);
    this.at += symbol.length;
    return token("symbol");
  }
  /** Reads up to the closing quote, or up to "{" inside backticks, without consuming it. */
  quoted(quote, line) {
    let value = "";
    for (; ; ) {
      const char = this.source[this.at];
      if (char === void 0 || char === "\n" && quote !== "`") {
        throw new LuauError(t("This string is never closed.", "Este texto entre aspas nunca é fechado."), line);
      }
      if (char === quote || quote === "`" && char === "{") return value;
      this.at++;
      if (char === "\n") this.line++;
      if (char !== "\\") {
        value += char;
        continue;
      }
      const escape = /x([\da-fA-F]{2})|u\{([\da-fA-F]+)\}|(\d{1,3})|z\s*|\r?\n|[^]/y;
      escape.lastIndex = this.at;
      const match = escape.exec(this.source);
      if (!match) throw new LuauError(t("This string is never closed.", "Este texto entre aspas nunca é fechado."), line);
      this.at += match[0].length;
      this.line += match[0].split("\n").length - 1;
      if (match[1]) value += String.fromCharCode(parseInt(match[1], 16));
      else if (match[2]) value += String.fromCodePoint(Math.min(1114111, parseInt(match[2], 16)));
      else if (match[3]) value += String.fromCharCode(Number(match[3]));
      else if (match[0][0] !== "z") value += ESCAPES[match[0].replace("\r", "")] ?? match[0];
    }
  }
  interpolated(token) {
    const { line } = this;
    const parts = [];
    this.at++;
    for (; ; ) {
      parts.push(this.quoted("`", line));
      if (this.source[this.at++] === "`") return token("interpolated", { parts });
      parts.push(this.read(true));
    }
  }
};
function tokenize(source) {
  const lexer = new Lexer(source);
  const tokens = lexer.read(false);
  return { tokens, comments: lexer.comments };
}

// src/luau/parser.ts
var BINARY = {
  or: [1, 1],
  and: [2, 2],
  "<": [3, 3],
  ">": [3, 3],
  "<=": [3, 3],
  ">=": [3, 3],
  "~=": [3, 3],
  "==": [3, 3],
  "..": [5, 4],
  "+": [6, 6],
  "-": [6, 6],
  "*": [7, 7],
  "/": [7, 7],
  "//": [7, 7],
  "%": [7, 7],
  "^": [10, 9]
};
var UNARY_STRENGTH = 8;
var COMPOUND = /* @__PURE__ */ new Set(["+=", "-=", "*=", "/=", "//=", "%=", "^=", "..="]);
var MAX_DEPTH = 180;
var Parser = class _Parser {
  constructor(tokens) {
    this.tokens = tokens;
  }
  tokens;
  at = 0;
  depth = 0;
  program() {
    const body = this.block();
    if (this.peek().kind !== "end") this.unexpected();
    return body;
  }
  /** The expression inside `{ }` of an interpolated string. */
  whole() {
    const value = this.expression();
    if (this.peek().kind !== "end") this.unexpected();
    return value;
  }
  peek = (ahead = 0) => this.tokens[Math.min(this.at + ahead, this.tokens.length - 1)];
  is(text, ahead = 0) {
    const token = this.peek(ahead);
    return token.text === text && (token.kind === "symbol" || token.kind === "keyword");
  }
  take(text) {
    if (!this.is(text)) return false;
    this.at++;
    return true;
  }
  unexpected(expected) {
    const token = this.peek();
    const found = token.kind === "end" ? t("the end of the code", "o fim do código") : `"${token.text}"`;
    throw new LuauError(expected ? t(`Expected ${expected}, found ${found}.`, `Esperava ${expected} e encontrei ${found}.`) : t(`Did not expect ${found} here.`, `Não esperava ${found} aqui.`), token.line);
  }
  expect(text) {
    const token = this.peek();
    if (!this.take(text)) this.unexpected(`"${text}"`);
    return token;
  }
  name() {
    const token = this.peek();
    if (token.kind !== "name") this.unexpected(t("a name", "um nome"));
    this.at++;
    return token.text;
  }
  /** From this token up to the last one consumed. */
  span(from) {
    return { start: from.start, end: this.tokens[Math.max(0, this.at - 1)].end, line: from.line };
  }
  nest(read) {
    if (++this.depth > MAX_DEPTH) throw new LuauError(t("This code is nested too deeply.", "Este código tem blocos demais, um dentro do outro."), this.peek().line);
    const result = read();
    this.depth--;
    return result;
  }
  block() {
    return this.nest(() => {
      const body = [];
      for (; ; ) {
        while (this.take(";")) ;
        const token = this.peek();
        if (token.kind === "end" || ["end", "else", "elseif", "until"].some((word) => this.is(word))) return body;
        const statement = this.statement();
        if (statement) body.push(statement);
        if (statement?.kind === "return") {
          while (this.take(";")) ;
          return body;
        }
      }
    });
  }
  statement() {
    const from = this.peek();
    while (this.take("@")) {
      if (this.take("[")) while (!this.take("]")) this.at++ < this.tokens.length || this.unexpected('"]"');
      else this.name();
    }
    if (this.take("if")) return this.ifStatement(from);
    if (this.take("local")) return this.local(from);
    if (this.take("return")) {
      const ends = this.peek().kind === "end" || ["end", "else", "elseif", "until", ";"].some((word) => this.is(word));
      const values = ends ? [] : this.expressions();
      return { kind: "return", values, ...this.span(from) };
    }
    if (this.take("do")) {
      const body = this.block();
      this.expect("end");
      return { kind: "do", body, ...this.span(from) };
    }
    if (this.take("while")) {
      const condition = this.expression();
      this.expect("do");
      const body = this.block();
      this.expect("end");
      return { kind: "while", condition, body, ...this.span(from) };
    }
    if (this.take("repeat")) {
      const body = this.block();
      this.expect("until");
      return { kind: "repeat", body, condition: this.expression(), ...this.span(from) };
    }
    if (this.take("for")) return this.forStatement(from);
    if (this.take("function")) return this.functionStatement(from);
    if (this.take("break")) return { kind: "break", ...this.span(from) };
    if (from.kind === "name") {
      const after = this.peek(1);
      const startsLine = after.kind === "name" || after.kind === "keyword" || after.kind === "end" || this.is(";", 1);
      if (from.text === "continue" && startsLine) {
        this.at++;
        return { kind: "continue", ...this.span(from) };
      }
      if (from.text === "export" && after.text === "type") this.at++;
      if (this.peek().text === "type" && (this.peek(1).kind === "name" || this.is("function", 1))) {
        this.at++;
        this.typeStatement();
        return null;
      }
      if (from.text === "const" && (after.kind === "name" || after.text === "function")) {
        this.at++;
        return this.local(from);
      }
    }
    const target = this.suffixed();
    if (COMPOUND.has(this.peek().text) && this.peek().kind === "symbol") {
      const op = this.peek().text.slice(0, -1);
      this.at++;
      return { kind: "compound", op, target: this.assignable(target), value: this.expression(), ...this.span(from) };
    }
    if (this.is("=") || this.is(",")) {
      const targets = [this.assignable(target)];
      while (this.take(",")) targets.push(this.assignable(this.suffixed()));
      this.expect("=");
      return { kind: "assign", targets, values: this.expressions(), ...this.span(from) };
    }
    if (target.kind !== "call") this.unexpected(t('a call or "="', 'uma chamada ou "="'));
    return { kind: "expression", value: target, ...this.span(from) };
  }
  assignable(target) {
    if (target.kind !== "name" && target.kind !== "index") throw new LuauError(t("Cannot assign to this.", "Não dá para atribuir um valor a isto."), target.line);
    return target;
  }
  local(from) {
    if (this.take("function")) {
      const name = this.name();
      return { kind: "function-local", name, value: this.functionBody(from, name, false), ...this.span(from) };
    }
    const names = [];
    do {
      names.push(this.name());
      if (this.take("<")) this.name(), this.expect(">");
      if (this.take(":")) this.type();
    } while (this.take(","));
    const values = this.take("=") ? this.expressions() : [];
    return { kind: "local", names, values, ...this.span(from) };
  }
  ifStatement(from) {
    const clauses = [];
    let otherwise = null;
    do {
      const condition = this.expression();
      this.expect("then");
      clauses.push({ condition, body: this.block() });
    } while (this.take("elseif"));
    if (this.take("else")) otherwise = this.block();
    this.expect("end");
    return { kind: "if", clauses, otherwise, ...this.span(from) };
  }
  forStatement(from) {
    const names = [];
    do {
      names.push(this.name());
      if (this.take(":")) this.type();
    } while (this.take(","));
    if (names.length === 1 && this.take("=")) {
      const start = this.expression();
      this.expect(",");
      const to = this.expression();
      const step = this.take(",") ? this.expression() : null;
      this.expect("do");
      const body2 = this.block();
      this.expect("end");
      return { kind: "range", name: names[0], from: start, to, step, body: body2, ...this.span(from) };
    }
    this.expect("in");
    const values = this.expressions();
    this.expect("do");
    const body = this.block();
    this.expect("end");
    return { kind: "each", names, values, body, ...this.span(from) };
  }
  functionStatement(from) {
    const first = this.peek();
    let target = { kind: "name", name: this.name(), ...this.span(first) };
    let isMethod = false;
    while (this.is(".") || this.is(":")) {
      isMethod = this.is(":");
      this.at++;
      const key = this.peek();
      const name2 = this.name();
      target = {
        kind: "index",
        object: target,
        key: { kind: "string", value: name2, ...this.span(key) },
        ...this.span(first)
      };
      if (isMethod) break;
    }
    const name = target.kind === "index" && target.key.kind === "string" ? target.key.value : first.text;
    const value = this.functionBody(from, name, isMethod);
    return { kind: "assign", targets: [target], values: [value], ...this.span(from) };
  }
  functionBody(from, name, isMethod) {
    if (this.is("<")) this.generics();
    this.expect("(");
    const params = isMethod ? ["self"] : [];
    let variadic = false;
    while (!this.is(")")) {
      if (this.take("...")) {
        variadic = true;
        if (this.take(":")) this.typeOrPack();
        break;
      }
      params.push(this.name());
      if (this.take(":")) this.type();
      if (!this.take(",")) break;
    }
    this.expect(")");
    if (this.take(":")) this.typeOrPack();
    const body = this.block();
    this.expect("end");
    return { kind: "function", params, variadic, body, name, ...this.span(from) };
  }
  expressions() {
    const list = [this.expression()];
    while (this.take(",")) list.push(this.expression());
    return list;
  }
  expression(limit = 0) {
    return this.nest(() => {
      const from = this.peek();
      let left;
      if (this.is("not") || this.is("-") || this.is("#")) {
        this.at++;
        left = { kind: "unary", op: from.text, value: this.expression(UNARY_STRENGTH), ...this.span(from) };
      } else {
        left = this.simple();
      }
      for (; ; ) {
        const token = this.peek();
        const strength = token.kind === "symbol" || token.kind === "keyword" ? BINARY[token.text] : void 0;
        if (!strength || strength[0] <= limit) return left;
        this.at++;
        const right = this.expression(strength[1]);
        left = { kind: "binary", op: token.text, left, right, ...this.span(from) };
      }
    });
  }
  simple() {
    const token = this.peek();
    const value = this.unchecked();
    while (this.take("::")) this.type();
    return token.kind === "end" ? this.unexpected() : value;
  }
  unchecked() {
    const token = this.peek();
    const literal2 = (fields) => {
      this.at++;
      return { ...fields, ...this.span(token) };
    };
    if (token.kind === "number") return literal2({ kind: "number", value: token.value });
    if (token.kind === "string" || token.kind === "interpolated") return this.primary();
    if (this.is("nil")) return literal2({ kind: "nil" });
    if (this.is("true") || this.is("false")) return literal2({ kind: "boolean", value: token.text === "true" });
    if (this.is("...")) return literal2({ kind: "vararg" });
    if (this.is("{")) return this.table();
    if (this.is("@")) {
      this.at++;
      this.name();
      return this.unchecked();
    }
    if (this.take("function")) return this.functionBody(token, "", false);
    if (this.take("if")) {
      const clauses = [];
      do {
        const condition = this.expression();
        this.expect("then");
        clauses.push({ condition, value: this.expression() });
      } while (this.take("elseif"));
      this.expect("else");
      return { kind: "choice", clauses, otherwise: this.expression(), ...this.span(token) };
    }
    return this.suffixed();
  }
  table() {
    const from = this.expect("{");
    const items = [];
    while (!this.is("}")) {
      if (this.take("[")) {
        const key = this.expression();
        this.expect("]");
        this.expect("=");
        items.push({ key, value: this.expression() });
      } else if (this.peek().kind === "name" && this.is("=", 1)) {
        const token = this.peek();
        const value = this.name();
        const key = { kind: "string", value, ...this.span(token) };
        this.at++;
        items.push({ key, value: this.expression() });
      } else {
        items.push({ key: null, value: this.expression() });
      }
      if (!this.take(",") && !this.take(";")) break;
    }
    this.expect("}");
    return { kind: "table", items, ...this.span(from) };
  }
  primary() {
    const token = this.peek();
    if (token.kind === "name") {
      this.at++;
      return { kind: "name", name: token.text, ...this.span(token) };
    }
    if (token.kind === "string") {
      this.at++;
      return { kind: "string", value: token.value, ...this.span(token) };
    }
    if (token.kind === "interpolated") {
      this.at++;
      const parts = token.parts.map((part) => typeof part === "string" ? part : new _Parser(part).whole());
      return { kind: "interpolated", parts, ...this.span(token) };
    }
    if (this.take("(")) {
      const value = this.expression();
      this.expect(")");
      return { kind: "group", value, ...this.span(token) };
    }
    return this.unexpected();
  }
  suffixed() {
    const from = this.peek();
    let value = this.primary();
    for (; ; ) {
      const token = this.peek();
      if (this.take(".")) {
        const key = this.peek();
        const name = this.name();
        value = { kind: "index", object: value, key: { kind: "string", value: name, ...this.span(key) }, ...this.span(from) };
      } else if (this.take("[")) {
        const key = this.expression();
        this.expect("]");
        value = { kind: "index", object: value, key, ...this.span(from) };
      } else if (this.instantiates()) {
      } else if (this.take(":")) {
        const method = this.name();
        this.instantiates();
        value = { kind: "call", callee: value, method, args: this.arguments(), ...this.span(from) };
      } else if (this.is("(") || this.is("{") || token.kind === "string" || token.kind === "interpolated") {
        value = { kind: "call", callee: value, method: null, args: this.arguments(), ...this.span(from) };
      } else return value;
    }
  }
  /** Skips the types in f<<number>>(x). */
  instantiates() {
    if (!this.is("<") || !this.is("<", 1) || this.peek(1).start !== this.peek().end) return false;
    this.at += 2;
    while (!this.is(">")) {
      this.typeOrPack();
      if (!this.take(",")) break;
    }
    this.expect(">");
    this.expect(">");
    return true;
  }
  arguments() {
    const token = this.peek();
    if (token.kind === "string" || token.kind === "interpolated") return [this.primary()];
    if (this.is("{")) return [this.table()];
    this.expect("(");
    const args = this.is(")") ? [] : this.expressions();
    this.expect(")");
    return args;
  }
  // Types. Nothing is kept: only the place where they end matters.
  typeStatement() {
    if (this.take("function")) {
      const from = this.peek();
      this.functionBody(from, this.name(), false);
      return;
    }
    this.name();
    if (this.is("<")) this.generics();
    if (this.is(">=")) this.splitGreaterEqual();
    this.expect("=");
    this.type();
  }
  /** "type A<T>= B" arrives with ">=" as a single token. */
  splitGreaterEqual() {
    const token = this.peek();
    this.tokens = [
      ...this.tokens.slice(0, this.at),
      { ...token, text: ">", end: token.start + 1 },
      { ...token, text: "=", start: token.start + 1 },
      ...this.tokens.slice(this.at + 1)
    ];
  }
  closeAngle() {
    if (this.is(">=")) this.splitGreaterEqual();
    this.expect(">");
  }
  generics() {
    this.expect("<");
    while (!this.is(">") && !this.is(">=")) {
      this.name();
      this.take("...");
      if (this.take("=")) this.typeOrPack();
      if (!this.take(",")) break;
    }
    this.closeAngle();
  }
  typeOrPack() {
    this.take("...");
    this.type();
  }
  type() {
    this.nest(() => {
      this.take("|") || this.take("&");
      for (; ; ) {
        this.simpleType();
        while (this.take("?")) ;
        if (this.take("...")) return;
        if (!this.take("|") && !this.take("&")) return;
      }
    });
  }
  simpleType() {
    const token = this.peek();
    if (token.kind === "string" || this.is("nil") || this.is("true") || this.is("false")) {
      this.at++;
      return;
    }
    if (this.take("{")) {
      while (!this.is("}")) {
        if ((token.text === "read" || this.peek().text === "read" || this.peek().text === "write") && (this.peek(1).kind === "name" || this.is("[", 1))) this.at++;
        if (this.take("[")) {
          this.type();
          this.expect("]");
          this.expect(":");
        } else if (this.peek().kind === "name" && this.is(":", 1)) this.at += 2;
        this.type();
        if (!this.take(",") && !this.take(";")) break;
      }
      this.expect("}");
      return;
    }
    if (this.is("<")) this.generics();
    if (this.take("(")) {
      while (!this.is(")")) {
        if (this.peek().kind === "name" && this.is(":", 1)) this.at += 2;
        this.typeOrPack();
        if (!this.take(",")) break;
      }
      this.expect(")");
      if (this.take("->")) this.typeOrPack();
      return;
    }
    const name = this.name();
    if (name === "typeof" && this.take("(")) {
      this.expression();
      this.expect(")");
      return;
    }
    while (this.take(".")) this.name();
    if (this.take("<")) {
      while (!this.is(">") && !this.is(">=")) {
        this.typeOrPack();
        if (!this.take(",")) break;
      }
      this.closeAngle();
    }
  }
};
function parse(source) {
  return new Parser(tokenize(source).tokens).program();
}

// src/engine/values.ts
var NONE = /* @__PURE__ */ new Set();
function union(...sets) {
  const filled = sets.filter((set) => set.size > 0);
  if (filled.length < 2) return filled[0] ?? NONE;
  return new Set(filled.flatMap((set) => [...set]));
}
var Marked = class {
  constructor(value, roots) {
    this.value = value;
    this.roots = roots;
  }
  value;
  roots;
};
function mark(value, roots) {
  return value === null || roots.size === 0 ? value : new Marked(value, roots);
}
var Table = class {
  /** Run that created it. Tables from setup (0) outlive the handler, so writing to them is an effect. */
  constructor(born) {
    this.born = born;
  }
  born;
  /** Fields that the code emptied. */
  taken = /* @__PURE__ */ new Set();
  map = /* @__PURE__ */ new Map();
  meta = null;
  name = "";
  /** Some of its fields come from code that did not run, so a missing one is not nil. */
  open = false;
  length() {
    let size = this.map.size;
    if (this.map.has(size) && !this.map.has(size + 1)) return size;
    size = 0;
    while (this.map.has(size + 1)) size++;
    return size;
  }
};
var Scope = class {
  constructor(parent, file, varargs = []) {
    this.parent = parent;
    this.file = file;
    this.varargs = varargs;
  }
  parent;
  file;
  varargs;
  vars = /* @__PURE__ */ new Map();
  find(name) {
    for (let scope = this; scope; scope = scope.parent) {
      const cell = scope.vars.get(name);
      if (cell) return cell;
    }
    return void 0;
  }
};
var Closure = class {
  constructor(fn, scope) {
    this.fn = fn;
    this.scope = scope;
  }
  fn;
  scope;
};
var Native = class {
  constructor(name, run2) {
    this.name = name;
    this.run = run2;
  }
  name;
  run;
};
var TypeOf = class {
  constructor(of) {
    this.of = of;
  }
  of;
};
var Unknown = class {
  constructor(path, origin, parent = null) {
    this.path = path;
    this.origin = origin;
    this.parent = parent;
  }
  path;
  origin;
  parent;
  /** Fields that the code emptied. */
  taken = /* @__PURE__ */ new Set();
  children = /* @__PURE__ */ new Map();
  number = null;
  truth = null;
  /** What it says, once some code compared it with a text. */
  text = null;
  not = /* @__PURE__ */ new Set();
  /** It was destroyed, so nobody finds it again. */
  gone = false;
  /** The attacker decides its content, such as a position they sent. */
  roots = NONE;
  /** It belongs to something the attacker pointed at, but its content comes from the server. */
  about = NONE;
  /** Run that created the instance: changes to a new one are not effects. */
  fresh = -1;
  className = null;
  /** What the attacker sent to the code that produced it. A yes/no on it confirms those values. */
  asks = null;
  named = ["", ""];
  /** The last name in the path: "Coins" in "data.Coins", "GetAsync" in "store:GetAsync(key)". */
  get last() {
    if (this.named[0] !== this.path) {
      const path = this.path.length > 400 ? this.path.slice(-400) : this.path;
      this.named = [this.path, /([\w@]+)(?:\(.*\))?$/.exec(path)?.[1] ?? path];
    }
    return this.named[1];
  }
};
var Hostile = class {
  constructor(root) {
    this.root = root;
    this.roots = /* @__PURE__ */ new Set([root]);
  }
  root;
  kind = null;
  not = /* @__PURE__ */ new Set();
  number = null;
  boolean = null;
  text = null;
  size = null;
  className = null;
  /** The code refused a missing value, so something has to be sent. */
  present = false;
  fields = /* @__PURE__ */ new Map();
  /** What the server sees when it reads an instance or a vector. */
  body = null;
  roots;
};
var WORTH = /* @__PURE__ */ new Set([
  "coin",
  "coins",
  "cash",
  "money",
  "gold",
  "gem",
  "gems",
  "diamond",
  "diamonds",
  "credit",
  "credits",
  "token",
  "tokens",
  "buck",
  "bucks",
  "balance",
  "currency",
  "point",
  "points",
  "xp",
  "exp",
  "experience",
  "level",
  "levels",
  "rebirth",
  "rebirths",
  "win",
  "wins",
  "kill",
  "kills",
  "score",
  "robux",
  "shard",
  "shards",
  "crystal",
  "crystals",
  "soul",
  "souls",
  "yen",
  "star",
  "stars",
  "ticket",
  "tickets",
  "wallet",
  "spins",
  "essence",
  "reputation",
  "moedas",
  "dinheiro",
  "ouro",
  "gemas",
  "pontos",
  "nivel",
  "vitorias"
]);
var split = /* @__PURE__ */ new Map();
function words(name) {
  const known = split.get(name);
  if (known) return known;
  const parts = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (split.size > 2e4) split.clear();
  split.set(name, parts);
  return parts;
}
var isWorth = (name) => words(name).some((word) => WORTH.has(word));

// src/engine/world.ts
var Fault = class extends Error {
};
var Stop = class extends Error {
  constructor(reason, file = "", line = 0, roots = /* @__PURE__ */ new Set()) {
    super(reason);
    this.reason = reason;
    this.file = file;
    this.line = line;
    this.roots = roots;
  }
  reason;
  file;
  line;
  roots;
};
var DEFAULT_NUMBER = 100;
var FIRST_SECOND = 1e3;
var World = class {
  phase = "setup";
  run = 0;
  steps = 0;
  stepLimit = 2e4;
  clock = FIRST_SECOND;
  yields = 0;
  /** The handler told a client about it, which is an answer even when nothing changes on the server. */
  answered = false;
  /** None of the listed cases was true, as in "neither gems nor coins". It only happens because nobody knows the answer. */
  unlisted = false;
  /** Where the code is, for functions that are not written in Luau. */
  line = 0;
  node = null;
  depth = 0;
  effects = [];
  conditions = [];
  /** Functions that received something from the attacker and whose code is not available. */
  blind = /* @__PURE__ */ new Set();
  deferred = [];
  /** Starting numbers that replace the default, by path. */
  overrides = /* @__PURE__ */ new Map();
  /** Called when the handler waits, which is when another message can come in. */
  onYield = null;
  /** The same message is arriving again: everything it decides was already decided. */
  repeating = false;
  undo = [];
  prefix = [];
  made = [];
  options = [];
  /** The line of code that asked for each choice. */
  sites = [];
  last = 0;
  begin(prefix) {
    this.phase = "attack";
    this.run++;
    this.steps = 0;
    this.stepLimit = 6e4;
    this.clock = FIRST_SECOND;
    this.yields = 0;
    this.answered = false;
    this.unlisted = false;
    this.depth = 0;
    this.effects = [];
    this.conditions = [];
    this.blind = /* @__PURE__ */ new Set();
    this.deferred = [];
    this.onYield = null;
    this.repeating = false;
    this.prefix = prefix;
    this.made = [];
    this.options = [];
    this.sites = [];
  }
  /** Puts the game back to how it was before the run. */
  rewind() {
    for (let i = this.undo.length - 1; i >= 0; i--) this.undo[i]();
    this.undo = [];
    this.overrides.clear();
  }
  /** Chooses one of the possible answers. The first run takes the first one; later runs try the others. */
  pick(count) {
    if (this.phase === "setup" || this.repeating || count < 2) return 0;
    const choice = this.prefix[this.made.length] ?? 0;
    this.made.push(choice);
    this.options.push(count);
    this.sites.push(this.last);
    return choice;
  }
  remember(undo) {
    if (this.phase === "attack") this.undo.push(undo);
  }
  set(target, key, value) {
    const before = target[key];
    if (before === value) return;
    target[key] = value;
    this.remember(() => target[key] = before);
  }
  /** Notes that a field was emptied by the code. */
  take(from, key) {
    if (from.taken.has(key)) return;
    from.taken.add(key);
    this.remember(() => from.taken.delete(key));
  }
  put(map, key, value, from) {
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
  numberOf(unknown) {
    if (unknown.number === null) this.set(unknown, "number", this.overrides.get(unknown.path) ?? DEFAULT_NUMBER);
    return unknown.number;
  }
  vet(roots, how) {
    for (const root of roots) if (root.vetted !== "check") this.set(root, "vetted", how);
  }
  tick(line) {
    this.last = line;
    if (++this.steps > this.stepLimit) throw new Stop("budget", "", line);
  }
  pause(seconds) {
    this.yields++;
    this.clock += seconds;
    this.onYield?.();
  }
};

// src/engine/library.ts
var INSTANCE_MEMBERS = /* @__PURE__ */ new Set([
  "Parent",
  "Name",
  "ClassName",
  "Position",
  "CFrame",
  "Character",
  "Humanoid",
  "HumanoidRootPart",
  "Health",
  "MaxHealth",
  "UserId",
  "Team",
  "Size",
  "Anchored",
  "CanCollide",
  "Transparency",
  "PrimaryPart",
  "WorldPosition",
  "Backpack",
  "leaderstats",
  "Head",
  "DisplayName",
  "Handle",
  "AssemblyLinearVelocity",
  "WalkSpeed"
]);
var VECTOR_MEMBERS = /* @__PURE__ */ new Set(["X", "Y", "Z", "Magnitude", "Unit", "LookVector"]);
var TEXT_METHODS = /* @__PURE__ */ new Set([
  "len",
  "sub",
  "lower",
  "upper",
  "rep",
  "format",
  "find",
  "match",
  "gmatch",
  "gsub",
  "split",
  "byte",
  "reverse"
]);
var INSTANCE_METHODS = /* @__PURE__ */ new Set([
  "FindFirstChild",
  "WaitForChild",
  "FindFirstChildOfClass",
  "FindFirstChildWhichIsA",
  "FindFirstAncestor",
  "FindFirstAncestorOfClass",
  "FindFirstAncestorWhichIsA",
  "IsA",
  "IsDescendantOf",
  "IsAncestorOf",
  "GetAttribute",
  "SetAttribute",
  "GetAttributes",
  "HasTag",
  "AddTag",
  "RemoveTag",
  "GetChildren",
  "GetDescendants",
  "Destroy",
  "Remove",
  "ClearAllChildren",
  "Clone",
  "TakeDamage",
  "PivotTo",
  "GetPivot",
  "Kick",
  "MoveTo",
  "GetFullName",
  "SetPrimaryPartCFrame",
  "BreakJoints",
  "ApplyImpulse",
  "SetNetworkOwner",
  "UnequipTools",
  "EquipTool",
  "LoadCharacter",
  "GetPropertyChangedSignal"
]);
var VECTOR_TYPES = /* @__PURE__ */ new Set([
  "Vector3",
  "Vector2",
  "CFrame",
  "UDim2",
  "UDim",
  "Color3",
  "Ray",
  "Region3",
  "NumberRange",
  "TweenInfo",
  "ColorSequence",
  "NumberSequence",
  "Rect",
  "BrickColor",
  "vector"
]);
var GRANTS = /* @__PURE__ */ new Set(["add", "give", "grant", "award", "increment", "inc", "reward", "set", "change", "adjust", "update", "modify", "deposit"]);
var STORAGE = /* @__PURE__ */ new Set(["inventory", "items", "pets", "weapons", "skins", "badges", "owned", "unlocked", "unlocks", "tools", "cosmetics"]);
var USER_ID = 4242;
var isPlayerKey = (vm, key) => key === vm.player || key === USER_ID || typeof key === "string" && key.includes(String(USER_ID));
var ids = /* @__PURE__ */ new WeakMap();
var lastId = 0;
function idOf(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? String(value);
  if (value instanceof Marked) return `~${String(value.value)}`;
  if (!ids.has(value)) ids.set(value, ++lastId);
  return `#${ids.get(value)}`;
}
function reach(vm, values, depth = 0) {
  return union(...values.map((value) => {
    if (value instanceof Table && depth < 3) return reach(vm, [...value.map.values()], depth + 1);
    return union(vm.roots(value), vm.about(value));
  }));
}
function freeText(vm, values, depth = 0) {
  return union(...values.map((value) => {
    if (value instanceof Table && depth < 3) return freeText(vm, [...value.map.values()], depth + 1);
    if (value instanceof Hostile) return value.kind === "string" && value.text === null && value.number === null ? value.roots : NONE;
    if (value instanceof Marked && typeof value.value === "string") return new Set([...value.roots].filter((root) => root.text));
    return NONE;
  }));
}
function numberEffect(vm, kind, label, line, values, about) {
  for (const value of values) {
    if (value instanceof Hostile && (value.kind === null || value.kind === "number")) vm.hostileNumber(value);
    const amount = value instanceof Hostile ? { n: value.number, roots: value.roots } : value instanceof Marked ? { n: value.value, roots: value.roots } : { n: value, roots: NONE };
    if (typeof amount?.n === "number") vm.effect(kind, label, line, { after: amount.n, roots: amount.roots, about, worth: true });
  }
}
function callUnknown(vm, fn, args, line, label) {
  const { world } = vm;
  const name = words(fn.last);
  const namespace = fn.parent?.path ?? "";
  if (VECTOR_TYPES.has(namespace)) {
    const result2 = new Unknown(`(${fn.path})`, "math");
    result2.roots = union(...args.map((arg) => vm.roots(arg)));
    result2.about = union(...args.map((arg) => vm.about(arg)));
    result2.truth = true;
    return result2;
  }
  if (fn.path === "Instance.new") {
    const instance = new Unknown(`${vm.text(args[0] ?? null) ?? "Instance"}`, "math");
    instance.truth = true;
    instance.fresh = world.run;
    instance.className = vm.text(args[0] ?? null);
    if (args[1] instanceof Unknown) vm.write(instance, "Parent", args[1], label, line);
    return instance;
  }
  if (fn.path === "loadstring" || fn.path === "require") {
    const roots2 = union(...args.map((arg) => vm.roots(arg)));
    if (roots2.size > 0) vm.effect("code", label, line, { roots: roots2 });
  }
  if (name.some((word) => GRANTS.has(word)) && name.some(isWorth)) numberEffect(vm, "grant", label, line, args, NONE);
  else if (name.some((word) => word === "damage" || word === "hurt")) {
    numberEffect(vm, "damage", label, line, args, union(...args.map((arg) => arg instanceof Hostile || arg instanceof Unknown ? vm.about(arg) : NONE)));
  }
  const roots = reach(vm, args);
  if (roots.size > 0 && fn.origin !== "math") world.blind.add(label);
  if (world.phase === "attack") {
    for (const arg of args) {
      if (arg instanceof Closure) vm.invoke(arg, arg.fn.params.map((param) => vm.child(fn, `(${param})`, param, "find")), line);
    }
  }
  if (/Async$/.test(fn.last)) world.pause(0.1);
  const key = `(${args.map(idOf).join()})`;
  const shown = args.map((arg) => typeof arg === "string" ? JSON.stringify(arg) : vm.name(arg)).join(", ");
  const known = fn.children.get(key);
  if (known !== void 0) return known;
  const result = new Unknown(`${fn.path}(${shown.slice(0, 60)})`, "call", fn);
  if (roots.size > 0) result.asks = { roots, how: "check" };
  world.put(fn.children, key, result);
  return result;
}
function callMethod(vm, target, method, args, node, source) {
  const { world } = vm;
  const { line } = node;
  const label = `${source}:${method}`;
  if (target instanceof Hostile) {
    if (target.kind === null) {
      if (INSTANCE_METHODS.has(method)) vm.settle(target, "Instance");
      else if (TEXT_METHODS.has(method)) vm.settle(target, "string");
    }
    if (target.kind === "string") return textMethod(vm, target, method, args, line);
    if (!["Instance", "Vector3", "CFrame"].includes(target.kind ?? "")) throw new Fault(`attempt to call missing method '${method}'`);
  }
  const text = vm.text(target);
  if (text !== null) return textMethod(vm, target, method, args, line);
  const object = target instanceof Hostile ? vm.body(target) : target;
  if (!(object instanceof Unknown)) throw new Fault(`attempt to call missing method '${method}'`);
  vm.confirm(object);
  const first = args[0] ?? null;
  const about = object.about;
  const child = (name) => vm.child(object, name, `${object.path}.${name}`, "find");
  const pointsAt = (kind) => {
    if (about.size > 0) vm.effect(kind, label, line, { about });
  };
  switch (method) {
    case "GetService": {
      const name = vm.text(first) ?? "Service";
      const service = vm.child(object, name, name, "field");
      if (service instanceof Unknown) service.truth = true;
      return [service];
    }
    case "FindFirstChild":
    case "WaitForChild":
    case "FindFirstChildOfClass":
    case "FindFirstChildWhichIsA":
    case "FindFirstAncestor":
    case "FindFirstAncestorOfClass":
    case "FindFirstAncestorWhichIsA": {
      const name = vm.text(first);
      if (name !== null) return [child(name)];
      const found = vm.index(object, first, node);
      if (found instanceof Unknown && vm.roots(first).size > 0) world.set(found, "about", union(found.about, vm.roots(first)));
      return [found];
    }
    case "IsA": {
      if (!(target instanceof Hostile)) return [true];
      const wanted = vm.text(first) ?? "";
      if (target.className !== null) return [target.className === wanted || wanted === "BasePart" && /Part$/.test(target.className)];
      const yes = world.pick(2) === 0;
      if (yes) world.set(target, "className", wanted);
      return [yes];
    }
    case "IsDescendantOf":
    case "IsAncestorOf":
    case "HasTag": {
      const answer = world.pick(2) === 0;
      if (answer) world.vet(about, "check");
      return [answer];
    }
    case "GetAttribute": {
      const name = vm.text(first);
      return [name === null ? vm.index(object, first, node) : vm.child(object, `@${name}`, `${object.path}.@${name}`, "find")];
    }
    case "SetAttribute": {
      const name = vm.text(first);
      vm.write(object, name === null ? first : `@${name}`, args[1] ?? null, `${label}("${name ?? "…"}")`, line);
      return [];
    }
    case "Connect":
    case "Once":
    case "ConnectParallel":
      return [new Unknown("connection", "math")];
    case "Wait":
      world.pause(1);
      return [child("waited")];
    case "FireAllClients":
    case "FireClient":
    case "FireExcept": {
      world.answered = true;
      const toOthers = method !== "FireClient" || first !== vm.player;
      const roots = freeText(vm, method === "FireAllClients" ? args : args.slice(1));
      if (toOthers && roots.size > 0) vm.effect("broadcast", label, line, { roots });
      return [];
    }
    case "InvokeClient":
      world.pause(1);
      return [new Unknown(`${label}()`, "call")];
    case "TakeDamage":
      if (first instanceof Unknown || vm.roots(first).size === 0 && about.size > 0) vm.effect("damage", label, line, { about });
      numberEffect(vm, "damage", label, line, [first], about);
      return [];
    case "Destroy":
    case "Remove":
    case "ClearAllChildren":
    case "BreakJoints":
      pointsAt("destroy");
      if (method === "Destroy" || method === "Remove") vm.remove(object);
      return [];
    case "Kick":
      pointsAt("kick");
      return [];
    case "PivotTo":
    case "MoveTo":
    case "SetPrimaryPartCFrame":
    case "ApplyImpulse":
    case "SetNetworkOwner":
    case "AddTag":
    case "LoadCharacter":
    case "UnequipTools":
      pointsAt("edit");
      return [];
    case "Clone": {
      const copy = new Unknown(object.path, "math");
      copy.fresh = world.run;
      copy.truth = true;
      return [copy];
    }
    case "GetPlayers":
    case "GetChildren":
    case "GetDescendants":
    case "GetTagged":
    case "GetPartsInPart":
    case "GetPartBoundsInBox":
    case "GetPartBoundsInRadius":
    case "GetTouchingParts": {
      if (method === "GetPlayers") {
        const other = child("otherPlayer");
        return [vm.list(world.phase === "setup" ? [vm.player] : [other, vm.player])];
      }
      return [vm.list([child(method === "GetTagged" ? "tagged" : "child")])];
    }
    case "GetPlayerFromCharacter": {
      if (first instanceof Unknown && first.path.startsWith("player.")) return [vm.player];
      const found = vm.child(object, `player:${idOf(first)}`, `playerOf(${vm.name(first)})`, "find");
      if (found instanceof Unknown) world.set(found, "about", vm.about(first));
      return [found];
    }
    case "GetPlayerByUserId": {
      if (first === USER_ID) return [vm.player];
      const found = vm.child(object, `player:${idOf(first)}`, `playerWithId(${vm.name(first)})`, "find");
      if (found instanceof Unknown) world.set(found, "about", vm.roots(first));
      return [found];
    }
    case "GetRankInGroup":
    case "GetRankInGroupAsync":
      return [0];
    case "IsInGroup":
    case "IsInGroupAsync":
    case "IsStudio":
    case "IsClient":
      return [false];
    case "GetRoleInGroup":
    case "GetRoleInGroupAsync":
      return ["Guest"];
    case "IsServer":
      return [true];
    case "GetServerTimeNow":
      return [17e8 + world.clock];
    case "FilterStringAsync":
    case "GetNonChatStringForBroadcastAsync":
    case "GetNonChatStringForUserAsync":
    case "GetChatForUserAsync":
    case "FilterStringForBroadcast":
      world.pause(0.1);
      return [new Unknown(label, "math")];
    case "GetAsync":
    case "SetAsync":
    case "UpdateAsync":
    case "RemoveAsync":
    case "IncrementAsync":
    case "RequestAsync":
    case "PostAsync": {
      const isHttp = /http/i.test(object.path);
      const roots = reach(vm, isHttp ? args.slice(0, 1) : [first]);
      const unchecked2 = new Set([...roots].filter((root) => root.vetted !== "check"));
      if (unchecked2.size > 0) vm.effect(isHttp ? "url" : "save", label, line, { roots: unchecked2 });
      const slot = `saved:${idOf(first)}`;
      const saved = vm.child(object, slot, `${object.path}:${method}(${vm.name(first)})`, "find");
      world.pause(0.1);
      if (method === "UpdateAsync" && args[1] instanceof Closure && world.phase === "attack") {
        vm.invoke(args[1], args[1].fn.params.map((param) => vm.child(object, `saved:${idOf(first)}:${param}`, param, "find")), line);
      }
      if (method === "IncrementAsync") numberEffect(vm, "grant", label, line, [args[1] ?? null], NONE);
      if (method === "SetAsync" && args[1] !== void 0 && !isHttp) world.put(object.children, slot, args[1]);
      return [saved];
    }
  }
  const fn = vm.child(object, method, `${object.path}:${method}`, "field");
  if (fn instanceof Closure) return vm.invoke(fn, [target, ...args], line);
  if (!(fn instanceof Unknown)) throw new Fault(`attempt to call missing method '${method}'`);
  const result = callUnknown(vm, fn, args, line, label);
  if (result instanceof Unknown && object.roots.size > 0) world.set(result, "roots", union(result.roots, object.roots));
  return [result];
}
function textMethod(vm, target, method, args, line) {
  const fn = vm.globals.get("string").map.get(method);
  if (!(fn instanceof Native)) throw new Fault(`attempt to call missing method '${method}' of string`);
  return fn.run([target, ...args], line);
}
function date(vm, format, at) {
  const day = new Date(at * 1e3);
  if (Number.isNaN(day.getTime())) return new Unknown("os.date()", "math");
  const yday = Math.floor((at - Date.UTC(day.getUTCFullYear(), 0) / 1e3) / 86400) + 1;
  const parts = {
    year: day.getUTCFullYear(),
    month: day.getUTCMonth() + 1,
    day: day.getUTCDate(),
    hour: day.getUTCHours(),
    min: day.getUTCMinutes(),
    sec: day.getUTCSeconds(),
    wday: day.getUTCDay() + 1,
    yday
  };
  if (/^!?\*t/.test(format)) {
    const table = vm.table();
    for (const [name, value] of Object.entries(parts)) table.map.set(name, value);
    return table;
  }
  const two = (value) => String(value).padStart(2, "0");
  const text = {
    Y: String(parts.year),
    m: two(parts.month),
    d: two(parts.day),
    H: two(parts.hour),
    M: two(parts.min),
    S: two(parts.sec),
    j: String(yday).padStart(3, "0"),
    c: day.toUTCString(),
    x: day.toISOString().slice(0, 10),
    X: day.toISOString().slice(11, 19),
    "%": "%"
  };
  return format.replace(/^!/, "").replace(/%(.)/g, (all, code) => text[code] ?? all);
}
function globals(vm) {
  const { world } = vm;
  const all = /* @__PURE__ */ new Map();
  const library = (name, entries) => {
    const table = new Table(0);
    table.name = name;
    for (const [key, entry] of Object.entries(entries)) {
      table.map.set(key, typeof entry === "function" ? native(`${name}.${key}`, entry) : entry);
    }
    if (name) all.set(name, table);
    return table;
  };
  const native = (name, run2) => new Native(name, (args) => {
    const result = run2(...args);
    return Array.isArray(result) ? result : [result];
  });
  const define = (name, run2) => all.set(name, native(name, run2));
  const real = (value) => {
    const number = vm.number(value ?? null);
    if (!number) throw new Fault("invalid argument: number expected");
    return number;
  };
  const maths = (run2) => (...args) => {
    const numbers = args.map(real);
    return mark(run2(...numbers.map(({ n }) => n)), union(...numbers.map(({ roots }) => roots)));
  };
  library("math", {
    huge: Infinity,
    pi: Math.PI,
    floor: maths(Math.floor),
    ceil: maths(Math.ceil),
    abs: maths(Math.abs),
    sqrt: maths(Math.sqrt),
    round: maths((n) => Math.sign(n) * Math.floor(Math.abs(n) + 0.5)),
    sign: maths((n) => n > 0 ? 1 : n < 0 ? -1 : 0),
    exp: maths(Math.exp),
    log: maths((n, base) => base === void 0 ? Math.log(n) : Math.log(n) / Math.log(base)),
    log10: maths(Math.log10),
    pow: maths((a, b) => a ** b),
    fmod: maths((a, b) => a % b),
    sin: maths(Math.sin),
    cos: maths(Math.cos),
    tan: maths(Math.tan),
    atan2: maths(Math.atan2),
    rad: maths((n) => n * Math.PI / 180),
    deg: maths((n) => n * 180 / Math.PI),
    max: maths((...n) => n.reduce((top, value) => value > top ? value : top)),
    min: maths((...n) => n.reduce((low, value) => value < low ? value : low)),
    clamp: maths((n, low, high) => n < low ? low : n > high ? high : n),
    isnan: (value) => Number.isNaN(real(value).n),
    isfinite: (value) => Number.isFinite(real(value).n),
    isinf: (value) => Math.abs(real(value).n) === Infinity,
    random: () => new Unknown("math.random()", "math"),
    noise: () => new Unknown("math.noise()", "math"),
    randomseed: () => []
  });
  const text = (value) => vm.text(value ?? null);
  const sized = (value, change) => {
    const known = text(value);
    if (known === null) return value;
    return mark(change(known), vm.roots(value));
  };
  library("string", {
    len: (value) => vm.length(value ?? null),
    lower: (value) => sized(value, (s) => s.toLowerCase()),
    upper: (value) => sized(value, (s) => s.toUpperCase()),
    reverse: (value) => sized(value, (s) => [...s].reverse().join("")),
    sub: (value, from, to) => {
      const known = text(value);
      if (known === null) {
        if (value instanceof Hostile && value.size !== null && to !== void 0) world.set(value, "size", Math.min(value.size, Math.abs(real(to).n)));
        return value;
      }
      const [start, end] = [real(from).n, to === void 0 ? -1 : real(to).n];
      return mark(known.slice(start > 0 ? start - 1 : start, end < 0 ? known.length + end + 1 : end), vm.roots(value));
    },
    rep: (value, count) => {
      const times = real(count);
      if (times.n >= 1e8 && times.roots.size > 0) throw new Stop("freeze", vm.file.path, world.line, times.roots);
      return sized(value, (s) => s.repeat(Math.min(1e3, Math.max(0, Math.floor(times.n) || 0))));
    },
    format: (...args) => vm.join(args.slice(0, 8)),
    split: (value) => vm.list([value]),
    gsub: (value) => value,
    byte: () => 65,
    char: () => "A",
    find: (value) => question(value, "find"),
    match: (value) => question(value, "match"),
    gmatch: (value) => question(value, "gmatch")
  });
  const question = (value, name) => {
    const result = new Unknown(`string.${name}(${vm.name(value)})`, "call");
    const roots = vm.roots(value);
    if (roots.size > 0) result.asks = { roots, how: "check" };
    return result;
  };
  const store = (list, key, value) => {
    if (list instanceof Hostile) return;
    const outlives = list instanceof Unknown || list instanceof Table && list.born < world.run;
    if (outlives && words(vm.name(list)).some((word) => STORAGE.has(word))) {
      vm.effect("store", vm.name(list), world.line, { roots: vm.roots(value) });
    }
    if (list instanceof Table) world.put(list.map, key, value);
    else if (list instanceof Unknown) world.put(list.children, `+${list.children.size}`, value);
    else throw new Fault("invalid argument #1: table expected");
  };
  const copy = (value) => {
    if (!(value instanceof Table)) return value ?? null;
    const table = vm.table([...value.map]);
    table.name = value.name;
    return table;
  };
  const forget = (list, key) => {
    if (!(list instanceof Table)) return list instanceof Unknown ? vm.child(list, "?removed", `${list.path}.removed`, "index") : null;
    const size = list.length();
    const at = key === void 0 ? size : real(key).n;
    const removed = list.map.get(at) ?? null;
    for (let i = at; i < size; i++) world.put(list.map, i, list.map.get(i + 1) ?? null);
    if (removed !== null) world.put(list.map, size, null);
    return removed;
  };
  library("table", {
    insert: (list, a, b) => (store(list, list instanceof Table ? list.length() + 1 : 0, b ?? a ?? null), []),
    remove: (list, key) => forget(list, key),
    find: (list, value) => {
      if (list instanceof Table) {
        const free2 = value instanceof Hostile && value.text === null && value.kind !== "number" ? value : null;
        const texts = [...list.map].filter(([, item]) => typeof item === "string");
        if (free2 && texts.length > 0) {
          const choice = world.pick(2);
          if (choice === 0 && vm.settle(free2, "string")) world.set(free2, "text", texts[0][1]);
        }
        const wanted = value instanceof Hostile ? value.text ?? value : vm.raw(value ?? null);
        const found = [...list.map].find(([, item]) => vm.raw(item) === wanted);
        if (found) world.vet(vm.roots(value ?? null), "lookup");
        return found?.[0] ?? null;
      }
      if (!(list instanceof Unknown)) return null;
      const result = new Unknown(`table.find(${list.path})`, "index");
      if (value !== void 0 && reach(vm, [value]).size > 0) result.asks = { roots: reach(vm, [value]), how: "lookup" };
      return result;
    },
    concat: (list) => list instanceof Table ? vm.join([...list.map.values()]) : new Unknown("text", "math"),
    clone: copy,
    freeze: (value) => value ?? null,
    isfrozen: () => false,
    sort: () => [],
    pack: (...args) => vm.list(args),
    unpack: (list) => list instanceof Table ? Array.from({ length: list.length() }, (_, i) => list.map.get(i + 1) ?? null) : [list ?? null],
    clear: (list) => {
      if (list instanceof Table) for (const key of [...list.map.keys()]) world.put(list.map, key, null);
      return [];
    },
    create: (count) => {
      const size = real(count);
      if (size.n >= 1e8 && size.roots.size > 0) throw new Stop("freeze", vm.file.path, world.line, size.roots);
      return vm.table();
    },
    move: (list) => list ?? null,
    maxn: (list) => vm.length(list ?? null)
  });
  library("os", {
    clock: () => world.clock,
    time: () => Math.floor(17e8 + world.clock),
    date: (format, at) => date(vm, vm.text(format ?? null) ?? "%c", typeof at === "number" ? at : 17e8 + world.clock),
    difftime: maths((a, b) => a - b)
  });
  for (const name of ["tick", "time", "elapsedTime"]) define(name, () => world.clock);
  const attempt = (fn, args) => vm.call(fn ?? null, args, world.line);
  const thread = (fn, args) => {
    try {
      attempt(fn, args);
    } catch (error) {
      if (!(error instanceof Fault) && !(error instanceof Stop && error.reason !== "freeze")) throw error;
    }
  };
  const later = (fn, args) => {
    if (world.phase === "setup") thread(fn, args);
    else world.deferred.push(() => thread(fn, args));
    return new Unknown("thread", "math");
  };
  const wait = (seconds) => {
    world.pause(Math.min(3600, Math.max(0.03, seconds === void 0 ? 0.03 : real(seconds).n || 0.03)));
    return 0.03;
  };
  library("task", {
    wait,
    spawn: (fn, ...args) => (thread(fn, args), new Unknown("thread", "math")),
    defer: (fn, ...args) => later(fn, args),
    delay: (_seconds, fn, ...args) => later(fn, args),
    cancel: () => [],
    synchronize: () => [],
    desynchronize: () => []
  });
  define("wait", wait);
  define("spawn", (fn) => (thread(fn, []), []));
  define("delay", (_seconds, fn) => later(fn, []));
  library("coroutine", {
    wrap: (fn) => new Native("wrapped", (args) => attempt(fn, args)),
    create: (fn) => fn ?? null,
    resume: (fn, ...args) => (thread(fn, args), true),
    running: () => new Unknown("thread", "math"),
    yield: () => (world.pause(1), []),
    status: () => "dead",
    close: () => true,
    isyieldable: () => true
  });
  const guarded = (fn, args, recover) => {
    try {
      return [true, ...attempt(fn, args)];
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return [false, ...recover(error.message)];
    }
  };
  define("pcall", (fn, ...args) => guarded(fn, args, (message) => [message]));
  define("xpcall", (fn, handler, ...args) => guarded(fn, args, (message) => attempt(handler, [message])));
  define("error", (message) => {
    throw new Fault(text(message) ?? "error");
  });
  define("assert", (value, ...rest) => {
    if (!vm.truthy(value ?? null, world.node)) throw new Fault("assertion failed!");
    return [value, ...rest];
  });
  for (const name of ["print", "warn", "collectgarbage"]) define(name, () => []);
  define("pairs", (value) => value ?? null);
  define("ipairs", (value) => value ?? null);
  define("next", (value) => {
    if (value instanceof Table) return [...value.map][0] ?? [null];
    return value instanceof Unknown ? vm.child(value, "?key", `${value.path}.key`, "index") : null;
  });
  define("select", (from, ...rest) => from === "#" ? rest.length : rest.slice(real(from).n - 1));
  define("unpack", (list) => list instanceof Table ? Array.from({ length: list.length() }, (_, i) => list.map.get(i + 1) ?? null) : [list ?? null]);
  define("rawget", (table, key) => table instanceof Table ? table.map.get(vm.raw(key ?? null)) ?? null : null);
  define("rawset", (table, key, value) => (vm.write(table ?? null, key ?? null, value ?? null, "rawset", world.line), table ?? null));
  define("rawequal", (a, b) => a === b);
  define("rawlen", (value) => vm.length(value ?? null));
  define("setmetatable", (table, meta) => {
    if (table instanceof Table && meta instanceof Table) world.set(table, "meta", meta);
    return table ?? null;
  });
  define("getmetatable", (table) => table instanceof Table ? table.meta : null);
  define("tostring", (value) => {
    if (value instanceof Hostile && value.kind !== "number") {
      if (value.kind === null) vm.settle(value, "string");
      return value;
    }
    const known = text(value);
    return known === null ? new Unknown(`tostring(${vm.name(value ?? null)})`, "math") : mark(known, vm.roots(value));
  });
  define("tonumber", (value) => {
    if (value instanceof Hostile) return vm.hostileNumber(value);
    if (value instanceof Unknown) return value;
    const number = value === void 0 ? null : vm.number(value);
    return number && mark(number.n, number.roots);
  });
  const typeName = (value) => {
    const raw = vm.raw(value);
    if (raw === null) return "nil";
    if (raw instanceof Table) return "table";
    if (raw instanceof Closure || raw instanceof Native) return "function";
    return typeof raw;
  };
  for (const name of ["type", "typeof"]) {
    define(name, (value) => {
      if (value instanceof Hostile) return new TypeOf(value);
      if (value === vm.player) return name === "typeof" ? "Instance" : "userdata";
      if (value instanceof Unknown) {
        if (value.number !== null || isWorth(value.last) && value.children.size === 0) return "number";
        if (value.text !== null) return "string";
        return vm.child(value, "typeof()", `typeof(${value.path})`, "find");
      }
      return typeName(value ?? null);
    });
  }
  all.set("require", new Native("require", (args, line) => {
    vm.confirm(args[0] ?? null);
    const module = vm.loadModule(args[0] ?? null, vm.file);
    if (module !== null) return [module];
    const path = args[0] ?? null;
    if (vm.roots(path).size > 0 || vm.about(path).size > 0) {
      vm.effect("code", "require", line, { roots: union(vm.roots(path), vm.about(path)) });
    }
    return [new Unknown(path instanceof Unknown ? path.last : "module", "global")];
  }));
  const game = new Unknown("game", "global");
  const workspace = new Unknown("workspace", "global");
  game.children.set("Workspace", workspace);
  game.children.set("workspace", workspace);
  all.set("game", game).set("workspace", workspace).set("Workspace", workspace);
  for (const name of ["_G", "shared", "script"]) all.set(name, new Unknown(name, "global"));
  all.set("_VERSION", "Luau");
  return all;
}

// src/engine/interpreter.ts
var NUMBERS = [1, -1e3, NaN, Infinity, 1e9];
var LONG_TEXT = 2e5;
var ALWAYS_THERE = /* @__PURE__ */ new Set(["Character", "Humanoid", "HumanoidRootPart", "PrimaryPart", "leaderstats", "Parent", "Backpack"]);
var VECTORS = /* @__PURE__ */ new Set([
  "Position",
  "CFrame",
  "LookVector",
  "RightVector",
  "UpVector",
  "Velocity",
  "AssemblyLinearVelocity",
  "WorldPosition",
  "WorldCFrame",
  "Origin",
  "Unit",
  "Size",
  "MoveDirection",
  "Rotation",
  "Orientation",
  "zero",
  "one",
  "identity"
]);
var PRIVILEGE = /* @__PURE__ */ new Set([
  "admin",
  "admins",
  "moderator",
  "moderators",
  "mod",
  "owner",
  "staff",
  "developer",
  "developers",
  "permission",
  "permissions",
  "authorized",
  "whitelisted",
  "whitelist",
  "privileged",
  "tester",
  "testers"
]);
var PLAYER = /^_?(player|plr|sender|client|user)$/i;
var NETWORK = /* @__PURE__ */ new Set(["net", "network", "networking", "remote", "remotes", "comm", "packet", "packets", "bridge", "channel"]);
var Interpreter = class {
  world = new World();
  player;
  registrations = [];
  joined = [];
  closures = /* @__PURE__ */ new Map();
  tables = [];
  globals;
  /** Attacker values compared since the last reset: tells who controls a loop. */
  compared = NONE;
  loadModule = () => null;
  constructor() {
    this.player = new Unknown("player", "global");
    this.player.truth = true;
    this.player.children.set("UserId", 4242);
    this.player.children.set("Name", "attacker");
    this.globals = globals(this);
  }
  // Values
  table(entries = []) {
    const table = new Table(this.world.run);
    for (const [key, value] of entries) if (value !== null) table.map.set(key, value);
    if (this.world.phase === "setup") this.tables.push(table);
    return table;
  }
  list(values) {
    return this.table(values.map((value, i) => [i + 1, value]));
  }
  roots(value) {
    return value instanceof Marked || value instanceof Unknown || value instanceof Hostile ? value.roots : NONE;
  }
  about(value) {
    if (value instanceof Hostile) return value.roots;
    return value instanceof Unknown ? value.about : NONE;
  }
  /** The type of something the attacker sends is whatever suits them, unless the code already refused it. */
  settle(hostile, kind) {
    if (hostile.kind) return hostile.kind === kind;
    if (hostile.not.has(kind)) return false;
    this.world.set(hostile, "kind", kind);
    this.world.set(hostile, "present", kind !== "nil");
    return true;
  }
  refuse(value, kind) {
    if (value.not.has(kind)) return;
    value.not.add(kind);
    this.world.remember(() => value.not.delete(kind));
  }
  hostileNumber(hostile, also = []) {
    if (hostile.kind === "string") {
      if (hostile.number === null) {
        this.world.set(hostile, "number", NUMBERS[this.world.pick(NUMBERS.length)]);
        this.world.set(hostile, "text", String(hostile.number).replace("Infinity", "inf").toLowerCase());
      }
      return new Marked(hostile.number, hostile.roots);
    }
    if (!this.settle(hostile, "number")) return null;
    if (hostile.number === null) {
      const options = [...also, ...NUMBERS.filter((n) => !also.includes(n))];
      this.world.set(hostile, "number", options[this.world.pick(options.length)]);
    }
    return new Marked(hostile.number, hostile.roots);
  }
  /** What a value is worth as a number, or null when it cannot be one. */
  number(value) {
    if (typeof value === "number") return { n: value, roots: NONE };
    if (value instanceof Marked) {
      const n = typeof value.value === "string" && value.value.trim() ? Number(value.value) : value.value;
      return typeof n === "number" ? { n, roots: value.roots } : null;
    }
    if (value instanceof Hostile) {
      const marked = this.hostileNumber(value);
      return marked && { n: marked.value, roots: marked.roots };
    }
    if (value instanceof Unknown) return { n: this.world.numberOf(value), roots: value.roots };
    if (typeof value === "string" && value.trim() && !Number.isNaN(Number(value))) return { n: Number(value), roots: NONE };
    return null;
  }
  /** Text of a value, or null when only the running game knows it. */
  text(value) {
    const raw = value instanceof Marked ? value.value : value;
    if (typeof raw === "string") return raw;
    if (typeof raw === "number") return String(raw);
    if (value instanceof Hostile || value instanceof Unknown) return value.text;
    return null;
  }
  isVector(value) {
    if (value instanceof Hostile) return value.kind === "Vector3" || value.kind === "CFrame";
    return value instanceof Unknown && value.number === null && (VECTORS.has(value.last) || value.path.startsWith("("));
  }
  body(hostile) {
    if (!hostile.body) {
      const body = new Unknown(hostile.root.name, "global");
      body.truth = true;
      if (hostile.kind === "Instance") body.about = hostile.roots;
      else body.roots = hostile.roots;
      this.world.set(hostile, "body", body);
    }
    return hostile.body;
  }
  child(parent, key, path, origin) {
    if (parent.taken.has(key)) return null;
    const known = parent.children.get(key);
    if (known !== void 0) return known instanceof Unknown && known.gone ? null : known;
    const child = new Unknown(path, origin, parent);
    child.roots = parent.roots;
    child.about = parent.about;
    if (parent.about.size > 0 && typeof key === "string" && !VECTORS.has(key) && !VECTOR_MEMBERS.has(key) && !ALWAYS_THERE.has(key) && key !== "Health") {
      child.asks = { roots: parent.about, how: "check" };
    }
    if (key === "Parent") child.asks = parent.about.size ? { roots: parent.about, how: "check" } : null;
    this.world.put(parent.children, key, child);
    return child;
  }
  // Questions
  condition(unknown, text, line, answer, existence, compared = false) {
    this.world.conditions.push({
      text,
      line,
      answer,
      existence,
      compared: compared ? unknown.path : null,
      guard: unknown.origin === "call",
      distance: unknown.roots.size === 0 && words(unknown.path).some((word) => ["magnitude", "distance", "dist", "range"].includes(word)),
      about: union(unknown.about, unknown.asks?.roots ?? NONE)
    });
  }
  truthy(value, node) {
    if (value === null || value === false) return false;
    if (value instanceof Marked) return value.value !== false;
    if (value instanceof Hostile) {
      if (value.kind === "nil") return false;
      if (value.kind === "boolean") {
        if (value.boolean === null) this.world.set(value, "boolean", this.world.pick(2) === 0);
        return value.boolean;
      }
      if (value.present || value.kind) return true;
      if (this.world.pick(2) === 1) {
        this.world.set(value, "kind", "nil");
        return false;
      }
      this.world.set(value, "present", true);
      return true;
    }
    if (!(value instanceof Unknown)) return true;
    if (value.truth !== null) return value.truth;
    if (value.number !== null) return true;
    if (value.origin === "global" || value.origin !== "index" && ALWAYS_THERE.has(value.last)) return true;
    if (words(value.last).some((word) => PRIVILEGE.has(word))) {
      this.world.set(value, "truth", false);
      return false;
    }
    const answer = this.world.pick(2) === 0;
    this.world.set(value, "truth", answer);
    const existence = answer && value.origin !== "call";
    if (this.world.phase === "attack") this.condition(value, this.source(node), node.line, answer, existence);
    if (value.asks && (answer || value.asks.how === "check")) this.world.vet(value.asks.roots, value.asks.how);
    return answer;
  }
  files = [];
  isStudioOnly(statement) {
    const [asked] = statement.kind === "if" ? statement.clauses.map((clause) => clause.condition) : statement.kind === "expression" ? [statement.value] : [];
    return asked !== void 0 && this.source(asked).includes("IsStudio");
  }
  /** The code of an expression, on one line. */
  source(node) {
    const file = this.files.at(-1);
    return file ? file.source.slice(node.start, node.end).replace(/\s+/g, " ") : "";
  }
  get file() {
    return this.files.at(-1);
  }
  isNil(value) {
    if (value === null) return true;
    if (value instanceof Hostile) {
      if (value.kind === "nil") return true;
      if (value.kind || value.present) return false;
      const nil = this.world.pick(2) === 1;
      if (nil) this.world.set(value, "kind", "nil");
      else this.world.set(value, "present", true);
      return nil;
    }
    return false;
  }
  hostileEquals(hostile, other, node) {
    const raw = other instanceof Marked ? other.value : other;
    if (typeof raw === "string") {
      if (hostile.text !== null) return hostile.text === raw;
      if (hostile.kind && hostile.kind !== "string" || hostile.not.has(`=${raw}`) || hostile.not.has("string")) return false;
      if (this.world.pick(2) === 1) {
        this.refuse(hostile, `=${raw}`);
        return false;
      }
      this.settle(hostile, "string");
      this.world.set(hostile, "text", raw);
      return true;
    }
    if (typeof raw === "number") {
      if (hostile.kind && hostile.kind !== "number") return false;
      return this.hostileNumber(hostile, [raw])?.value === raw;
    }
    if (typeof raw === "boolean") {
      if (!this.settle(hostile, "boolean")) return false;
      if (hostile.boolean === null) this.world.set(hostile, "boolean", this.world.pick(2) === 0);
      return hostile.boolean === raw;
    }
    if (other instanceof Unknown) {
      const equal = this.world.pick(2) === 1;
      if (equal && other !== this.player) this.world.vet(hostile.roots, "check");
      this.condition(other, this.source(node), node.line, equal, false);
      return equal;
    }
    return other instanceof Hostile ? this.world.pick(2) === 0 : false;
  }
  equals(a, b, node) {
    if (a instanceof TypeOf || b instanceof TypeOf) {
      const [type, other] = a instanceof TypeOf ? [a.of, b] : [b.of, a];
      return this.hasType(type, this.text(other) ?? "");
    }
    if (a === null || b === null) {
      const other = a === null ? b : a;
      return other instanceof Unknown ? !this.truthy(other, node) : this.isNil(other);
    }
    if (a instanceof Hostile && a === b) {
      const same = a.kind === null || a.kind === "number" ? this.hostileNumber(a) : null;
      return same === null || !Number.isNaN(same.value);
    }
    if (a instanceof Hostile) return this.hostileEquals(a, b, node);
    if (b instanceof Hostile) return this.hostileEquals(b, a, node);
    if (a instanceof Unknown || b instanceof Unknown) {
      if (a === b) return true;
      const [unknown, other] = a instanceof Unknown ? [a, b] : [b, a];
      const raw = other instanceof Marked ? other.value : other;
      if (typeof raw === "number" && unknown.number !== null) return unknown.number === raw;
      if (typeof raw === "boolean" && unknown.truth !== null) return unknown.truth === raw;
      if (typeof raw === "string" && (unknown.text !== null || unknown.not.has(raw))) return unknown.text === raw;
      if (typeof raw === "number" && !Number.isFinite(raw)) return false;
      const same = this.world.pick(2) === 1;
      if (typeof raw === "string") {
        if (same) this.world.set(unknown, "text", raw);
        else this.refuse(unknown, raw);
      }
      if (same && typeof raw === "number") this.world.set(unknown, "number", raw);
      if (typeof raw === "boolean") this.world.set(unknown, "truth", same ? raw : !raw);
      this.condition(unknown, this.source(node), node.line, same, false, typeof raw === "string" || typeof raw === "number");
      for (const side of [a, b]) {
        if (side instanceof Unknown && side.asks) this.world.vet(side.asks.roots, side.asks.how);
      }
      return same;
    }
    const left = a instanceof Marked ? a.value : a;
    const right = b instanceof Marked ? b.value : b;
    if (typeof left === "number" || typeof right === "number") this.compared = union(this.compared, this.roots(a), this.roots(b));
    return left === right;
  }
  hasType(hostile, name) {
    if (hostile.kind) return hostile.kind === name || name === "userdata" && ["Instance", "Vector3", "CFrame"].includes(hostile.kind);
    if (hostile.not.has(name)) return false;
    if (this.world.pick(2) === 1) {
      this.refuse(hostile, name);
      return false;
    }
    const kinds = ["number", "string", "boolean", "table", "Instance", "Vector3", "CFrame", "nil"];
    return this.settle(hostile, kinds.find((kind) => kind === name) ?? "other");
  }
  compare(op, a, b, node) {
    const test = (x2, y2) => op === "<" ? x2 < y2 : op === "<=" ? x2 <= y2 : op === ">" ? x2 > y2 : x2 >= y2;
    const [textA, textB] = [this.text(a), this.text(b)];
    if (textA !== null && textB !== null && typeof this.raw(a) === "string") return test(textA < textB ? -1 : textA > textB ? 1 : 0, 0);
    const open = (value) => value instanceof Unknown && value.number === null;
    if (open(a) && open(b)) this.world.numberOf(b);
    if (open(a) || open(b)) {
      const isLeft = open(a);
      const unknown = isLeft ? a : b;
      const known = this.number(isLeft ? b : a);
      if (!known) throw new Fault("attempt to compare a number with something else");
      const at = (n) => isLeft ? test(n, known.n) : test(known.n, n);
      const options = [DEFAULT_NUMBER];
      if (known.roots.size === 0) {
        const other = [known.n - 1, known.n + 1].find((n) => at(n) !== at(DEFAULT_NUMBER));
        if (other !== void 0) options.push(other);
      }
      const choice = options[this.world.pick(options.length)];
      this.world.set(unknown, "number", this.world.overrides.get(unknown.path) ?? choice);
      this.condition(unknown, this.source(node), node.line, at(unknown.number), false);
      if (unknown.asks) this.world.vet(unknown.asks.roots, unknown.asks.how);
      this.compared = union(this.compared, known.roots, unknown.roots);
      return at(unknown.number);
    }
    const [x, y] = [this.number(a), this.number(b)];
    if (!x || !y) throw new Fault("attempt to compare a number with something else");
    this.compared = union(this.compared, x.roots, y.roots);
    return test(x.n, y.n);
  }
  raw(value) {
    return value instanceof Marked ? value.value : value;
  }
  arithmetic(op, a, b) {
    if (this.isVector(a) || this.isVector(b)) {
      const result = new Unknown(`(${this.name(a)} ${op} ${this.name(b)})`, "math");
      result.roots = union(this.roots(a), this.roots(b));
      result.about = union(this.about(a), this.about(b));
      return result;
    }
    const [x, y] = [this.number(a), this.number(b)];
    if (!x || !y) throw new Fault("attempt to perform arithmetic on something that is not a number");
    const [n, m] = [x.n, y.n];
    const value = op === "+" ? n + m : op === "-" ? n - m : op === "*" ? n * m : op === "/" ? n / m : op === "//" ? Math.floor(n / m) : op === "%" ? n - Math.floor(n / m) * m : n ** m;
    return mark(value, union(x.roots, y.roots));
  }
  name(value) {
    if (value instanceof Unknown) return value.path;
    if (value instanceof Hostile) return value.root.name;
    if (value instanceof Table) return value.name || "table";
    return this.text(value) ?? "?";
  }
  // Reading and writing fields
  /** Using what a search returned only works when it found something: the name the attacker sent exists. */
  confirm(found) {
    if (found instanceof Unknown && found.asks?.how === "lookup") this.world.vet(found.asks.roots, "lookup");
  }
  remove(object) {
    this.world.set(object, "gone", true);
  }
  index(object, key, node) {
    if (object instanceof Marked || typeof object === "string") return null;
    if (object instanceof Hostile) return this.hostileIndex(object, key);
    if (object instanceof Table) return this.tableIndex(object, key, node);
    if (!(object instanceof Unknown)) {
      throw new Fault(`attempt to index ${object === null ? "nil" : typeof object} with '${this.name(key)}'`);
    }
    this.confirm(object);
    if (key instanceof Hostile && key.text === null && key.number === null) {
      const id = `?${key.root.name}`;
      const found = this.child(object, id, `${object.path}[${key.root.name}]`, "index");
      if (found instanceof Unknown && !found.asks) this.world.set(found, "asks", { roots: key.roots, how: "lookup" });
      return found;
    }
    const plain2 = key instanceof Hostile ? key.text ?? key.number : this.raw(key);
    if (plain2 === null) return null;
    const dynamic = typeof plain2 !== "string";
    const path = dynamic ? `${object.path}[${this.name(plain2)}]` : `${object.path}.${plain2}`;
    const result = this.child(object, plain2, path, dynamic ? "index" : "field");
    if ((key instanceof Marked || key instanceof Hostile) && result instanceof Unknown && !result.asks) {
      this.world.set(result, "asks", { roots: key.roots, how: "lookup" });
    }
    return result;
  }
  /** A name that came from saved data, used to look for something in a table of the game: it is one of the names there. */
  savedKey(key, table) {
    if (key.text !== null) return key.text;
    if (table.map.has(key) || table.born !== 0) return key;
    for (const name of table.map.keys()) {
      if (typeof name !== "string" || key.not.has(name)) continue;
      if (this.world.pick(2) === 1) return key;
      this.world.set(key, "text", name);
      return name;
    }
    return key;
  }
  tableIndex(table, key, node) {
    let plain2 = this.raw(key);
    if (key instanceof Hostile) plain2 = this.hostileKey(key, table);
    if (key instanceof Unknown) plain2 = this.savedKey(key, table);
    if (plain2 === null) return null;
    const found = table.map.get(plain2);
    if (found !== void 0) {
      if (table.born === 0) this.world.vet(this.roots(key), "lookup");
      return found;
    }
    const inherit = table.meta?.map.get("__index");
    if (inherit instanceof Table) return this.tableIndex(inherit, key, node);
    if (inherit instanceof Closure) return this.call(inherit, [table, key], node.line)[0] ?? null;
    if (table.taken.has(plain2)) return null;
    if (table.open || table.born === 0 && isPlayerKey(this, plain2) && this.world.pick(2) === 1) {
      const child = new Unknown(`${table.name || "data"}${typeof plain2 === "string" ? `.${plain2}` : `[${this.name(plain2)}]`}`, "field");
      this.world.put(table.map, plain2, child);
      return child;
    }
    return null;
  }
  /** The attacker reads the game's own files, so they know which keys exist. */
  hostileKey(key, table) {
    if (key.text !== null) return key.text;
    const keys = [...table.map.keys()];
    const texts = keys.filter((k) => typeof k === "string");
    const usesNumbers = keys.some((k) => typeof k === "number");
    if (key.kind === "number" || key.kind === null && usesNumbers && texts.length === 0) {
      return this.raw(this.hostileNumber(key));
    }
    if (!this.settle(key, "string") || texts.length === 0) return key.kind === "string" ? key : null;
    const choice = this.world.pick(Math.min(texts.length, 5) + 1);
    if (choice < Math.min(texts.length, 5)) this.world.set(key, "text", texts[choice]);
    return key.text ?? key;
  }
  hostileIndex(hostile, key) {
    const name = key instanceof Hostile ? key.text ?? "?" : this.raw(key);
    if (typeof name !== "string" && typeof name !== "number") return null;
    if (hostile.kind === null) {
      if (typeof name === "string" && INSTANCE_MEMBERS.has(name) && !hostile.not.has("Instance")) this.settle(hostile, "Instance");
      else if (typeof name === "string" && VECTOR_MEMBERS.has(name) && !hostile.not.has("Vector3")) this.settle(hostile, "Vector3");
      else if (hostile.not.has("table")) this.settle(hostile, "Instance");
      else this.settle(hostile, this.world.pick(2) === 0 || hostile.not.has("Instance") ? "table" : "Instance");
    }
    if (hostile.kind === "string") return null;
    if (hostile.kind === "table") return this.field(hostile, name);
    if (hostile.kind === "Instance" || hostile.kind === "Vector3" || hostile.kind === "CFrame") {
      return this.child(this.body(hostile), name, `${hostile.root.name}.${name}`, "field");
    }
    throw new Fault(`attempt to index ${hostile.kind} with '${name}'`);
  }
  field(hostile, name) {
    let field = hostile.fields.get(name);
    if (!field) {
      field = new Hostile({ name: `${hostile.root.name}${typeof name === "number" ? `[${name}]` : `.${name}`}`, vetted: null });
      hostile.fields.set(name, field);
      this.world.remember(() => hostile.fields.delete(name));
    }
    return field;
  }
  effect(kind, label, line, more = {}) {
    if (this.world.phase !== "attack") return;
    this.world.effects.push({
      kind,
      label,
      line,
      file: this.file?.path ?? "",
      worth: false,
      before: null,
      after: null,
      field: null,
      owner: null,
      relative: false,
      roots: NONE,
      keyRoots: NONE,
      about: NONE,
      clock: this.world.clock,
      again: this.world.repeating,
      ...more
    });
  }
  /** Writes a field and takes note of it when it belongs to the game, not to the handler. */
  write(object, key, value, label, line, relative = false) {
    if (object === null) throw new Fault(`attempt to index nil with '${this.name(key)}'`);
    if (!(object instanceof Table || object instanceof Unknown || object instanceof Hostile)) throw new Fault("attempt to index this");
    if (object instanceof Hostile) {
      if (this.hostileIndex(object, key) instanceof Hostile) return;
      const target = this.body(object);
      const isRemoval = this.raw(key) === "Parent" && value === null;
      this.effect(isRemoval ? "destroy" : "edit", label, line, { about: object.roots, roots: this.roots(value) });
      if (isRemoval) this.remove(target);
      return this.world.put(target.children, this.raw(key), value);
    }
    if (object instanceof Unknown) this.confirm(object);
    let plain2 = this.raw(key);
    if (key instanceof Hostile && key.kind === null) this.settle(key, "string");
    if (key instanceof Hostile) plain2 = key.kind === "number" ? this.raw(this.hostileNumber(key)) : key.text ?? key;
    if (plain2 === null) throw new Fault("table index is nil");
    if (typeof plain2 === "number" && Number.isNaN(plain2)) throw new Fault("table index is NaN");
    const map = object instanceof Table ? object.map : object.children;
    const current = map.get(plain2) ?? null;
    const before = this.raw(current instanceof Unknown && current.number !== null ? current.number : current);
    const subject = plain2 === "Value" ? `${this.name(object)} ${label}` : typeof plain2 === "string" ? plain2 : this.name(object);
    const worth = isWorth(subject) || plain2 === "Value" && /leaderstats/i.test(this.name(object));
    let stored = value;
    if (value instanceof Hostile && value.kind === null) {
      if (worth || typeof before === "number") stored = this.hostileNumber(value);
      else this.world.set(value, "present", true);
    } else if (value instanceof Hostile && value.kind === "number") stored = this.hostileNumber(value);
    if (object instanceof Unknown && object.className === "IntValue" && plain2 === "Value") {
      const number = this.raw(stored);
      if (typeof number === "number") stored = mark(Number.isFinite(number) ? Math.round(number) : 0, this.roots(value));
    }
    const after = this.raw(stored);
    const stays = object instanceof Table ? object.born < this.world.run : object.fresh !== this.world.run;
    if (stays) {
      const isRemoval = plain2 === "Parent" && value === null;
      const about = object instanceof Unknown ? object.about : NONE;
      this.effect(isRemoval ? "destroy" : about.size > 0 ? "edit" : "write", label, line, {
        worth,
        before: typeof before === "number" ? before : typeof after === "number" && object instanceof Unknown ? DEFAULT_NUMBER : null,
        after: typeof after === "number" ? after : null,
        field: current instanceof Unknown ? current.path : object instanceof Unknown ? `${object.path}.${String(plain2)}` : null,
        owner: object,
        relative,
        roots: this.roots(value),
        keyRoots: this.roots(key),
        about
      });
    }
    this.world.put(map, plain2, stored, object);
    if (plain2 === "Parent" && value !== null && !stays) this.world.answered = true;
    if (value === null && plain2 !== "Parent") this.world.take(object, plain2);
    if (plain2 === "Parent" && value === null && object instanceof Unknown) this.remove(object);
    if (plain2 === "Parent" && value instanceof Unknown && object instanceof Unknown) {
      const name = this.text(object.children.get("Name") ?? null) ?? object.last;
      this.world.put(value.children, name, object);
      if (value.path) this.world.set(object, "path", `${value.path}.${name}`);
    }
    if (value instanceof Table && !value.name) value.name = this.name(plain2);
  }
  // Expressions
  evaluate(node, scope) {
    switch (node.kind) {
      case "call":
        return this.evaluateCall(node, scope)[0] ?? null;
      case "vararg":
        return scope.varargs[0] ?? null;
      case "nil":
        return null;
      case "boolean":
      case "number":
      case "string":
        return node.value;
      case "group":
        return this.evaluate(node.value, scope);
      case "name":
        return this.read(node.name, scope);
      case "index":
        return this.index(this.evaluate(node.object, scope), this.evaluate(node.key, scope), node);
      case "function": {
        const closure = new Closure(node, scope);
        if (this.world.phase === "setup") this.closures.set(node, closure);
        return closure;
      }
      case "interpolated": {
        const values = node.parts.map((part) => typeof part === "string" ? part : this.evaluate(part, scope));
        return this.join(values);
      }
      case "unary":
        return this.unary(node.op, this.evaluate(node.value, scope), node);
      case "binary":
        return this.binary(node, scope);
      case "choice":
        for (const clause of node.clauses) {
          if (this.truthy(this.evaluate(clause.condition, scope), clause.condition)) return this.evaluate(clause.value, scope);
        }
        return this.evaluate(node.otherwise, scope);
      case "table": {
        const table = this.table();
        let position = 1;
        node.items.forEach((item, i) => {
          if (item.key) {
            const key = this.raw(this.evaluate(item.key, scope));
            const value = this.evaluate(item.value, scope);
            if (key !== null && value !== null) table.map.set(key, value);
            if (value instanceof Table && !value.name && typeof key === "string") value.name = key;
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
  join(values) {
    for (const value of values) {
      if (value instanceof Hostile && value.text === null && (value.kind === null || value.kind === "string")) {
        this.settle(value, "string");
        this.world.set(value.root, "text", true);
      }
    }
    const text = values.map((value) => this.text(value) ?? `<${this.name(value)}>`).join("");
    return mark(text, union(...values.map((value) => this.roots(value))));
  }
  read(name, scope) {
    const cell = scope.find(name);
    if (cell) return cell.value;
    const known = this.globals.get(name);
    if (known !== void 0) return known;
    const unknown = new Unknown(name, "global");
    this.globals.set(name, unknown);
    return unknown;
  }
  /** Every value of an expression: a call can give more than one. */
  many(node, scope) {
    if (node.kind === "call") return this.evaluateCall(node, scope);
    if (node.kind === "vararg") return scope.varargs;
    return [this.evaluate(node, scope)];
  }
  all(nodes, scope) {
    return nodes.flatMap((node, i) => i === nodes.length - 1 ? this.many(node, scope) : [this.evaluate(node, scope)]);
  }
  unary(op, value, node) {
    if (op === "not") return !this.truthy(value, node);
    if (op === "-") {
      if (this.isVector(value)) return this.arithmetic("*", value, -1);
      const number = this.number(value);
      if (!number) throw new Fault("attempt to perform arithmetic on something that is not a number");
      return mark(-number.n, number.roots);
    }
    return this.length(value);
  }
  length(value) {
    if (value instanceof Table) return value.length();
    if (value instanceof Hostile) {
      if (value.kind === null) this.settle(value, value.not.has("string") ? "table" : "string");
      if (value.kind === "table") return new Marked(1, value.roots);
      if (value.kind !== "string") throw new Fault(`attempt to get length of a ${value.kind}`);
      if (value.text !== null) return value.text.length;
      if (value.size === null) this.world.set(value, "size", [8, LONG_TEXT][this.world.pick(2)]);
      return value.size;
    }
    if (value instanceof Unknown) return this.child(value, "#", `#${value.path}`, "field");
    const text = this.text(value);
    if (text === null) throw new Fault("attempt to get length of something without one");
    return text.length;
  }
  binary(node, scope) {
    const left = this.evaluate(node.left, scope);
    if (node.op === "and") return this.truthy(left, node.left) ? this.evaluate(node.right, scope) : left;
    if (node.op === "or") return this.truthy(left, node.left) ? left : this.evaluate(node.right, scope);
    const right = this.evaluate(node.right, scope);
    if (node.op === "==") return this.equals(left, right, node);
    if (node.op === "~=") return !this.equals(left, right, node);
    if (node.op === "..") return this.join([left, right]);
    if (["<", "<=", ">", ">="].includes(node.op)) return this.compare(node.op, left, right, node);
    return this.arithmetic(node.op, left, right);
  }
  // Calls
  evaluateCall(node, scope) {
    this.world.tick(node.line);
    const target = this.evaluate(node.callee, scope);
    const args = this.all(node.args, scope);
    this.world.line = node.line;
    this.world.node = node.args[0] ?? node;
    if (this.world.phase === "setup") this.noticeHandlers(node, target, args);
    if (node.method === null) return this.call(target, args, node.line, this.source(node.callee));
    if (target instanceof Table || target === null) {
      const method = this.index(target, node.method, node);
      return this.call(method, [target, ...args], node.line, this.source(node.callee) + `:${node.method}`);
    }
    return callMethod(this, target, node.method, args, node, this.source(node.callee));
  }
  noticeHandlers(node, target, args) {
    const handler = args.find((arg) => arg instanceof Closure);
    const named = args.find((arg) => typeof arg === "string");
    const isWrapper = named !== void 0 && handler instanceof Closure && PLAYER.test(handler.fn.params[0] ?? "") && words(this.source(node.callee)).some((word) => NETWORK.has(word));
    const signal = [target, ...args].find((value) => value instanceof Unknown && value.last === "OnServerEvent") ?? this.eventName(node) ?? (isWrapper ? named : void 0);
    if (signal && handler) {
      this.registrations.push({ signal, handler, file: this.file.path, line: node.line, start: node.start, kind: "RemoteEvent" });
    }
    if (handler && [target, ...args].some((value) => value instanceof Unknown && value.last === "PlayerAdded")) this.joined.push(handler);
  }
  /** The remote's name in the code, for remotes that were replaced by something else, such as a stand-in for tests. */
  eventName(node) {
    const event = [node.callee, ...node.args].find((part) => part.kind === "index" && part.key.kind === "string" && part.key.value === "OnServerEvent");
    return event && this.source(event.object).replace(/^.*[.:]/, "");
  }
  call(fn, args, line, label = "") {
    if (fn instanceof Closure) return this.invoke(fn, args, line);
    if (fn instanceof Native) return fn.run(args, line);
    if (fn instanceof Unknown) return [callUnknown(this, fn, args, line, label || fn.path)];
    const meta = fn instanceof Table ? fn.meta?.map.get("__call") : void 0;
    if (meta) return this.call(meta, [fn, ...args], line, label);
    throw new Fault(`attempt to call ${fn === null ? "nil" : "something that is not a function"}`);
  }
  invoke(closure, args, line) {
    const { fn } = closure;
    if (this.world.depth > 60) throw new Fault("stack overflow");
    const scope = new Scope(closure.scope, closure.scope.file, fn.variadic ? args.slice(fn.params.length) : []);
    fn.params.forEach((name, i) => scope.vars.set(name, { value: args[i] ?? null }));
    this.world.tick(line);
    this.world.depth++;
    this.files.push(closure.scope.file);
    try {
      const signal = this.block(fn.body, scope);
      return signal?.kind === "return" ? signal.values : [];
    } finally {
      this.files.pop();
      this.world.depth--;
    }
  }
  // Statements
  /** Runs code that has to survive errors: what matters is getting to the handlers. Only code that refuses to run outside Studio stops there. */
  /** The last code to run gave up because this is not Studio. */
  refusedLive = false;
  patiently(body, scope) {
    this.files.push(scope.file);
    let result = null;
    this.refusedLive = false;
    for (const statement of body) {
      this.world.steps = 0;
      try {
        const signal = this.execute(statement, scope);
        if (signal?.kind === "return") result = signal.values[0] ?? null;
        this.refusedLive = signal?.kind === "return" && this.isStudioOnly(statement);
        if (this.refusedLive) break;
      } catch (error) {
        if (!(error instanceof Fault || error instanceof Stop)) throw error;
        this.refusedLive = this.isStudioOnly(statement);
        if (this.refusedLive) break;
        if (statement.kind === "local") {
          for (const name of statement.names) if (!scope.vars.has(name)) scope.vars.set(name, { value: new Unknown(name, "global") });
        }
      }
    }
    this.files.pop();
    return result;
  }
  block(body, scope) {
    for (const statement of body) {
      const signal = this.execute(statement, scope);
      if (signal) return signal;
    }
    return void 0;
  }
  assign(target, value, scope, relative = false) {
    if (target.kind === "name") {
      const cell = scope.find(target.name);
      if (value instanceof Table && !value.name) value.name = target.name;
      if (cell) this.world.set(cell, "value", value);
      else this.globals.set(target.name, value);
      return;
    }
    const { object: objectNode, key: keyNode } = target;
    const object = this.evaluate(objectNode, scope);
    const key = this.evaluate(keyNode, scope);
    if (this.world.phase === "setup" && value instanceof Closure && key === "OnServerInvoke") {
      this.registrations.push({
        signal: object,
        handler: value,
        file: this.file.path,
        line: target.line,
        start: target.start,
        kind: "RemoteFunction"
      });
    }
    this.write(object, key, value, this.source(target), target.line, relative);
  }
  execute(node, scope) {
    this.world.tick(node.line);
    switch (node.kind) {
      case "local": {
        const values = this.all(node.values, scope);
        node.names.forEach((name, i) => {
          let value = values[i] ?? null;
          const source = node.values[i];
          if (value instanceof Table && !value.name) value.name = name;
          if (source?.kind === "table" && source.items.length === 0 && this.world.phase === "setup" && !scope.file.written.has(name)) {
            value = new Unknown(name, "global");
          }
          scope.vars.set(name, { value });
        });
        return;
      }
      case "function-local": {
        const cell = { value: null };
        scope.vars.set(node.name, cell);
        cell.value = this.evaluate(node.value, scope);
        return;
      }
      case "assign": {
        const values = this.all(node.values, scope);
        node.targets.forEach((target, i) => this.assign(target, values[i] ?? null, scope));
        return;
      }
      case "compound": {
        const current = this.evaluate(node.target, scope);
        const value = this.evaluate(node.value, scope);
        const result = node.op === ".." ? this.join([current, value]) : this.arithmetic(node.op, current, value);
        this.assign(node.target, result, scope, true);
        return;
      }
      case "expression":
        this.many(node.value, scope);
        return;
      case "do":
        return this.block(node.body, new Scope(scope, scope.file, scope.varargs));
      case "if": {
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
        return void 0;
      }
      case "return":
        return { kind: "return", values: this.all(node.values, scope) };
      case "break":
      case "continue":
        return { kind: node.kind };
      case "while":
      case "repeat":
        return this.loop(node, scope);
      case "range":
        return this.range(node, scope);
      case "each":
        return this.each(node, scope);
    }
  }
  inLoop(body, scope) {
    const signal = this.block(body, scope);
    if (signal?.kind === "break") return "stop";
    return signal?.kind === "return" ? signal : void 0;
  }
  loop(node, scope) {
    const { yields } = this.world;
    for (let turn = 0; ; turn++) {
      this.compared = NONE;
      const inner = new Scope(scope, scope.file, scope.varargs);
      if (node.kind === "while" && !this.truthy(this.evaluate(node.condition, scope), node.condition)) return;
      const signal = this.inLoop(node.body, inner);
      if (signal === "stop") return;
      if (signal) return signal;
      if (node.kind === "repeat" && this.truthy(this.evaluate(node.condition, inner), node.condition)) return;
      const waits = this.world.yields > yields;
      if (this.world.phase === "setup" && turn > 2) {
        if (waits) throw new Stop("parked", this.file.path, node.line);
        return;
      }
      if (waits && turn > 20) return;
      if (turn > 3e3) throw this.compared.size > 0 ? new Stop("freeze", this.file.path, node.line, this.compared) : new Stop("budget", this.file.path, node.line);
    }
  }
  range(node, scope) {
    const [from, to, step] = [node.from, node.to, node.step].map((part) => part ? this.number(this.evaluate(part, scope)) : { n: 1, roots: NONE });
    if (!from || !to || !step) throw new Fault("'for' limit must be a number");
    const turns = Math.floor((to.n - from.n) / step.n) + 1;
    const roots = union(from.roots, to.roots, step.roots);
    const { yields } = this.world;
    for (let turn = 0; turn < turns; turn++) {
      const inner = new Scope(scope, scope.file, scope.varargs);
      inner.vars.set(node.name, { value: from.n + turn * step.n });
      const signal = this.inLoop(node.body, inner);
      if (signal === "stop") return;
      if (signal) return signal;
      const waits = this.world.yields > yields;
      if (!waits && turns >= 1e8 && turn > 2) {
        throw new Stop(roots.size > 0 ? "freeze" : "budget", this.file.path, node.line, roots);
      }
      if (turn > (waits || this.world.phase === "setup" ? 20 : 500)) return;
    }
    return;
  }
  each(node, scope) {
    const values = this.all(node.values, scope);
    let source = values[0] ?? null;
    if (source instanceof Native && source.name === "next") source = values[1] ?? null;
    const run2 = (items2) => {
      const inner = new Scope(scope, scope.file, scope.varargs);
      node.names.forEach((name, i) => inner.vars.set(name, { value: items2[i] ?? null }));
      return this.inLoop(node.body, inner);
    };
    if (source === null) throw new Fault("attempt to iterate over a nil value");
    if (source instanceof Table) {
      for (const [key, value] of [...source.map].slice(0, 200)) {
        const signal2 = run2([key, value]);
        if (signal2 === "stop") return;
        if (signal2) return signal2;
      }
      return;
    }
    if (source instanceof Closure || source instanceof Native) {
      for (let turn = 0; turn < 50; turn++) {
        const items2 = this.call(source, [values[1] ?? null, values[2] ?? null], node.line);
        if ((items2[0] ?? null) === null) return;
        const signal2 = run2(items2);
        if (signal2 === "stop") return;
        if (signal2) return signal2;
      }
      return;
    }
    let items;
    if (source instanceof Hostile) {
      if (!this.settle(source, "table")) throw new Fault(`attempt to iterate over a ${source.kind} value`);
      items = [this.field(source, "?key"), this.field(source, "?value")];
    } else if (source instanceof Unknown) {
      const key = this.child(source, "?key", `${source.path}.key`, "index");
      items = [key, this.child(source, "?each", `${source.path}[${node.names[0]}]`, "index")];
    } else throw new Fault("attempt to iterate over this");
    const signal = run2(items);
    return signal === "stop" ? void 0 : signal;
  }
};

// src/engine/project.ts
function visit(node, see) {
  if (Array.isArray(node)) {
    for (const item of node) visit(item, see);
  } else if (node && typeof node === "object") {
    if ("kind" in node) see(node);
    for (const value of Object.values(node)) if (value && typeof value === "object") visit(value, see);
  }
}
var keyOf = (node) => {
  const index = node;
  return index?.kind === "index" && index.key?.kind === "string" ? String(index.key.value) : null;
};
var contains = (node, at) => node.start <= at && at < node.end;
function survey(body, context) {
  const sites = [];
  const base = (node) => {
    let at = node;
    while (at?.kind === "index") at = at.object;
    if (at?.kind === "name") context.written.add(at.name);
  };
  visit(body, (node) => {
    if (node.kind === "assign") {
      for (const target of node.targets) {
        base(target);
        if (keyOf(target) === "OnServerInvoke") sites.push(node.start);
      }
    } else if (node.kind === "compound") base(node.target);
    else if (node.kind === "call") {
      const args = node.args;
      for (const arg of args) if (arg.kind === "name") context.written.add(arg.name);
      const signals = [node.callee, ...args].map(keyOf);
      const handler = args.find((arg) => arg.kind === "function");
      const callee = node.callee;
      const wrapper = handler && PLAYER.test(handler.params[0] ?? "") && args.some((arg) => arg.kind === "string") && words(context.source.slice(callee.start, callee.end)).some((word) => NETWORK.has(word));
      if (signals.includes("OnServerEvent") || signals.includes("PlayerAdded") || wrapper) sites.push(node.start);
    }
  });
  return sites;
}
var USES_REMOTES = /OnServerEvent|OnServerInvoke|\.Client\s*[:.]|\b(net|network|remotes?|comm|packets?|bridge)\w*\s*[.:]/i;
var Project = class {
  vm = new Interpreter();
  scripts = /* @__PURE__ */ new Map();
  problems = [];
  handlers = [];
  modules = /* @__PURE__ */ new Map();
  constructor(files) {
    for (const { path, source } of files) {
      try {
        const body = parse(source);
        const context = { path, source, written: /* @__PURE__ */ new Set() };
        const script = { context, body, scope: new Scope(null, context), result: null, state: "new", sites: survey(body, context) };
        this.scripts.set(path, script);
        const name = this.moduleName(path);
        this.modules.set(name, [...this.modules.get(name) ?? [], script]);
      } catch (error) {
        if (!(error instanceof LuauError)) throw error;
        this.problems.push({ path, line: error.line, message: error.message });
      }
    }
    this.vm.loadModule = (path, from) => this.require(path, from);
    for (const script of this.scripts.values()) {
      if (script.sites.length > 0 || USES_REMOTES.test(script.context.source)) this.start(script);
    }
    for (const script of this.scripts.values()) if (script.state === "done") this.driveAll(script);
    this.join();
    this.collect();
    this.vm.world.phase = "attack";
  }
  moduleName(path) {
    const parts = path.replace(/\\/g, "/").split("/");
    const file = parts.pop().replace(/\.(server|client|shared|legacy|plugin)?\.?luau?$/i, "");
    return file === "init" ? parts.pop() ?? file : file;
  }
  require(path, from) {
    const name = path instanceof Unknown ? path.last : typeof path === "string" ? path.split("/").pop() : null;
    const options = name === null ? void 0 : this.modules.get(name);
    if (!options) return null;
    const near = (script2) => {
      let same = 0;
      while (same < from.path.length && script2.context.path[same] === from.path[same]) same++;
      return same;
    };
    const script = options.reduce((best, option) => near(option) > near(best) ? option : best);
    if (script.context === from) return null;
    if (script.state === "new") {
      const { world } = this.vm;
      const { phase, run: run2 } = world;
      world.phase = "setup";
      world.run = 0;
      this.start(script);
      world.phase = phase;
      world.run = run2;
    }
    return script.state === "done" ? script.result : null;
  }
  start(script) {
    if (script.state !== "new") return;
    script.state = "running";
    script.result = this.vm.patiently(script.body, script.scope);
    if (this.vm.refusedLive) script.sites = [];
    script.state = "done";
  }
  /** Many games connect inside a Start or Init that something else calls. This gets there without that something. */
  driveAll(script) {
    for (const site of script.sites) {
      if (this.reached(script, site)) continue;
      const statement = script.body.find((stmt) => contains(stmt, site));
      if (statement) this.drive(script, statement, script.scope, site);
    }
  }
  seen = /* @__PURE__ */ new Set();
  reached(script, site) {
    const { path } = script.context;
    return this.seen.has(`${path}:${site}`) || this.vm.registrations.some((found) => found.file === path && found.start === site);
  }
  drive(script, statement, scope, site) {
    const inner = new Scope(scope, scope.file);
    const into = (body2, names = []) => {
      for (const name of names) inner.vars.set(name, { value: new Unknown(name, "global") });
      for (const stmt of body2) {
        if (contains(stmt, site)) return this.drive(script, stmt, inner, site);
        this.vm.patiently([stmt], inner);
        if (this.vm.refusedLive) return;
      }
    };
    switch (statement.kind) {
      case "do":
      case "while":
      case "repeat":
        return into(statement.body);
      case "range":
        return into(statement.body, [statement.name]);
      case "each":
        return into(statement.body, statement.names);
      case "if": {
        const bodies = [...statement.clauses.map((clause) => clause.body), statement.otherwise ?? []];
        const body2 = bodies.find((stmts) => stmts.some((stmt) => contains(stmt, site)));
        if (body2) return into(body2);
      }
    }
    this.vm.patiently([statement], scope);
    if (this.reached(script, site)) return;
    let fn = null;
    visit(statement, (node) => {
      const candidate = node;
      if (node.kind === "function" && !fn && contains(candidate, site)) fn = candidate;
    });
    if (!fn) {
      this.seen.add(`${script.context.path}:${site}`);
      return;
    }
    const found = fn;
    const closure = this.vm.closures.get(found) ?? new Closure(found, scope);
    const body = new Scope(closure.scope, closure.scope.file);
    found.params.forEach((name, i) => {
      const value = name === "self" && i === 0 ? this.selfOf(statement, scope) : PLAYER.test(name) ? this.vm.player : new Unknown(name, "global");
      body.vars.set(name, { value });
    });
    for (const stmt of found.body) {
      if (contains(stmt, site)) return this.drive(script, stmt, body, site);
      this.vm.patiently([stmt], body);
      if (this.vm.refusedLive) return;
    }
  }
  /** An object made from the class that the method belongs to. */
  selfOf(statement, scope) {
    const self = this.vm.table();
    self.name = "self";
    self.open = true;
    if (statement.kind === "assign" && statement.targets[0]?.kind === "index") {
      const owner = statement.targets[0].object;
      const found = owner.kind === "name" ? scope.find(owner.name)?.value : null;
      if (found instanceof Table) {
        for (const [key, value] of found.map) self.map.set(key, value);
      }
    }
    return self;
  }
  /** Someone joins, so that the tables with one entry for each player have theirs. */
  join() {
    const { vm } = this;
    for (const callback of vm.joined) {
      vm.world.steps = 0;
      try {
        vm.call(callback, [vm.player], 0);
      } catch (error) {
        if (!(error instanceof Fault || error instanceof Stop)) throw error;
      }
    }
    const seen = /* @__PURE__ */ new Set();
    const soften = (container, path, depth) => {
      if (seen.has(container) || depth > 4) return;
      seen.add(container);
      for (const [key, value] of container) {
        const name = typeof key === "string" || typeof key === "number" ? key : "?";
        const inner = `${path}.${name}`;
        if (typeof value === "number" && key !== "UserId") container.set(key, new Unknown(inner, "field"));
        else if (value instanceof Table) {
          if (value.map.size === 0) value.open = true;
          soften(value.map, inner, depth + 1);
        } else if (value instanceof Unknown && key !== "Parent") soften(value.children, inner, depth + 1);
      }
    };
    for (const table of vm.tables) {
      for (const key of [vm.player, 4242, "4242"]) {
        const data = table.map.get(key);
        if (data instanceof Table) soften(data.map, data.name || "data", 0);
      }
    }
    soften(vm.player.children, "player", 0);
  }
  collect() {
    const { vm } = this;
    const known = /* @__PURE__ */ new Set();
    for (const found of vm.registrations) {
      if (!(found.handler instanceof Closure)) continue;
      const key = `${found.handler.scope.file.path}:${found.handler.fn.start}`;
      if (known.has(key)) continue;
      known.add(key);
      this.handlers.push(found);
    }
    for (const script of this.scripts.values()) {
      if (script.state !== "done") continue;
      visit(script.body, (node) => {
        if (node.kind !== "assign") return;
        const [target] = node.targets;
        const [fn] = node.values;
        if (fn?.kind !== "function" || keyOf(target?.object) !== "Client" || fn.params[0] !== "self" || !PLAYER.test(fn.params[1] ?? "")) return;
        const handler = vm.closures.get(fn);
        const { path } = script.context;
        if (!handler || known.has(`${path}:${fn.start}`)) return;
        const self = vm.table();
        self.open = true;
        self.name = "self";
        this.handlers.push({ signal: fn.name, handler, self, file: path, line: fn.line, start: fn.start, kind: "RemoteFunction" });
      });
    }
    this.handlers.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }
};
function remoteName(signal) {
  if (typeof signal === "string") return signal;
  if (!(signal instanceof Unknown)) return signal instanceof Table ? signal.name || "Remote" : "Remote";
  const remote = signal.last === "OnServerEvent" && signal.parent ? signal.parent : signal;
  const name = remote.children.get("Name");
  if (typeof name === "string") return name;
  return [...remote.path.matchAll(/"([^"]+)"/g)].at(-1)?.[1] ?? remote.last.replace(/^@/, "");
}

// src/engine/attack.ts
var MAX_RUNS = 600;
var MAX_STEPS = 15e5;
var MAX_WAITING = 24;
var REPEATS = 10;
function luauNumber(n) {
  if (Number.isNaN(n)) return "0/0";
  if (n === Infinity) return "math.huge";
  if (n === -Infinity) return "-math.huge";
  return Math.abs(n) >= 1e6 ? n.toExponential().replace("+", "") : String(n);
}
function literal(value) {
  if (!(value instanceof Hostile)) return "nil";
  const last = value.root.name.split(/[.[]/).pop().replace("]", "");
  switch (value.kind) {
    case "number":
      return luauNumber(value.number ?? 1);
    case "boolean":
      return String(value.boolean ?? true);
    case "string":
      if (value.text !== null) return JSON.stringify(value.text);
      return value.size !== null && value.size > 1e3 ? `string.rep("x", ${value.size})` : '"anything"';
    case "table": {
      const fields = [...value.fields].filter(([name]) => !String(name).startsWith("?"));
      const key = value.fields.get("?key");
      const parts = fields.map(([name, field]) => typeof name === "number" ? literal(field) : `${name} = ${literal(field)}`);
      if (key) parts.push(`[${literal(key)}] = ${literal(value.fields.get("?value") ?? null)}`);
      return parts.length ? `{ ${parts.join(", ")} }` : "{}";
    }
    case "Instance":
      if (value.className === "Player" || value.body?.children.has("Character") || /player|plr/i.test(last)) return "otherPlayer";
      if (["Humanoid", "HumanoidRootPart"].some((part) => value.body?.children.has(part))) return "otherPlayer.Character";
      return `workspace.Any${value.className?.replace(/^BasePart$|^Instance$|^PVInstance$/, "Part") ?? "Part"}`;
    case "Vector3":
      return "Vector3.new(0, 1e6, 0)";
    case "CFrame":
      return "CFrame.new(0, 1e6, 0)";
    case "nil":
      return "nil";
    default:
      return value.present ? '"anything"' : "nil";
  }
}
function payloadOf(args) {
  const parts = args.map(literal);
  while (parts.at(-1) === "nil") parts.pop();
  return parts.join(", ");
}
var isHonest = (args) => [...args].every((arg) => (arg.number === null || arg.number >= 0 && arg.number < 1e9) && isHonest(arg.fields.values()));
var Paths = class {
  waiting = /* @__PURE__ */ new Map([["", [[]]]]);
  tried = /* @__PURE__ */ new Map();
  next() {
    let best = null;
    let fewest = Infinity;
    for (const [site, prefixes] of this.waiting) {
      const times = this.tried.get(site) ?? 0;
      if (prefixes.length > 0 && times < fewest) [best, fewest] = [site, times];
    }
    if (best === null) return null;
    this.tried.set(best, fewest + 1);
    return this.waiting.get(best).shift();
  }
  add(from, made, options, sites) {
    for (let i = from; i < made.length; i++) {
      for (let other = 1; other < options[i]; other++) {
        const site = `${sites[i]}:${options[i]}:${other}`;
        const prefixes = this.waiting.get(site) ?? [];
        if (prefixes.length >= MAX_WAITING) continue;
        prefixes.push([...made.slice(0, i), other]);
        this.waiting.set(site, prefixes);
      }
    }
  }
};
var Attack = class {
  constructor(project, handler) {
    this.project = project;
    this.handler = handler;
    this.fn = handler.handler;
    this.skip = handler.self ? 2 : 1;
  }
  project;
  handler;
  fn;
  skip;
  get params() {
    const names = this.fn.fn.params.slice(this.skip);
    return this.fn.fn.variadic ? [...names, "extra1", "extra2"] : names;
  }
  args() {
    return this.params.map((name) => new Hostile({ name, vetted: null }));
  }
  send(args) {
    const { vm } = this.project;
    const before = this.handler.self ? [this.handler.self, vm.player] : [vm.player];
    try {
      vm.invoke(this.fn, [...before, ...args], this.handler.line);
      while (vm.world.deferred.length > 0) vm.world.deferred.shift()();
    } catch (error) {
      if (error instanceof Fault) return { fault: error.message, stop: null };
      if (error instanceof Stop) return { fault: null, stop: error };
      throw error;
    }
    return { fault: null, stop: null };
  }
  result(args, end) {
    const { world } = this.project.vm;
    return { args, effects: world.effects, conditions: world.conditions, yields: world.yields, answered: world.answered, unlisted: world.unlisted, ...end };
  }
  /** The same message again and again, before the clock moves. */
  flood(prefix) {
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
      for (const arg of args) if (arg.body?.gone) world.set(arg, "kind", "nil");
    }
    const draft = repeated(this.result(args, { fault: null, stop: null }), REPEATS, start);
    world.rewind();
    return draft;
  }
  /** A second message that comes in while the first one waits. When it spends, the player has money for only one. */
  overlap(prefix, target) {
    const { world } = this.project.vm;
    const cost = target.before - target.after;
    world.begin(prefix);
    if (cost > 0) world.overrides.set(target.field, cost);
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
    if (draft && cost <= 0 && this.repeatable(prefix, target)) draft = null;
    return draft;
  }
  repeatable(prefix, target) {
    const { world } = this.project.vm;
    world.begin(prefix);
    const args = this.args();
    const end = this.send(args);
    world.repeating = true;
    for (const arg of args) if (arg.body?.gone) world.set(arg, "kind", "nil");
    this.send(args);
    const again = gainedAgain(this.result(args, end), target);
    world.rewind();
    return again;
  }
  /** The same message from a player who has none of what it takes. */
  broke(prefix, target) {
    const { world } = this.project.vm;
    world.begin(prefix);
    world.overrides.set(target.field, 0);
    const args = this.args();
    const draft = unpaid(this.result(args, this.send(args)), target);
    world.rewind();
    return draft;
  }
  run() {
    const { world } = this.project.vm;
    const drafts = /* @__PURE__ */ new Map();
    const attempts = /* @__PURE__ */ new Map();
    const blind = /* @__PURE__ */ new Set();
    const paths = new Paths();
    const flooded = /* @__PURE__ */ new Set();
    const overlapped = /* @__PURE__ */ new Set();
    const keep = (draft, payload) => {
      const key = `${draft.rule}:${draft.file}:${draft.line}:${draft.label}`;
      const known = drafts.get(key);
      const rank = (one, size) => severityOf(one) * 1e6 + one.order * 1e4 + size;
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
        const gains = effect.kind === "grant" || before !== null && after !== null && after > before;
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
      const outcome = found.length > 0 ? "breach" : result.effects.length > 0 || result.answered ? "accepted" : "refused";
      const known = attempts.get(payload);
      const rank = { breach: 0, accepted: 1, refused: 2 };
      if (!known || rank[outcome] < rank[known.outcome]) {
        attempts.set(payload, { payload, outcome, rules: [...new Set(found.map((draft) => draft.rule))] });
      }
    }
    const remote = remoteName(this.handler.signal);
    const { file, line, kind } = this.handler;
    return {
      remote,
      kind,
      file,
      line,
      params: this.params,
      runs,
      door: { file: this.fn.scope.file.path, above: Math.min(this.fn.fn.line, this.fn.scope.file.path === file ? line : Infinity), inside: this.fn.fn.body[0]?.line ?? line },
      findings: this.settle([...drafts.values()].map(({ draft, payload }) => ({ ...draft, ...this.named(draft), payload, remote, also: [] }))),
      attempts: [...attempts.values()],
      blind: [...blind]
    };
  }
  /** The suggested line with the names this function uses. Without a name to use, it cannot be suggested. */
  named({ code, above }) {
    if (code === null) return { code, above };
    const player = this.fn.fn.params[this.skip - 1];
    if (/\bextra\d\b/.test(code) || !player && /\bplayer\b/.test(code)) return { code: null, above: null };
    return { code: player ? code.replace(/\bplayer\b/g, player) : code, above };
  }
  /** One finding for each mistake: the same hole can be used in several ways. */
  settle(all) {
    const sorted = all.sort((a, b) => severityOf(a) - severityOf(b) || a.order - b.order);
    const kept = [];
    for (const finding of sorted) {
      if (finding.rule === "farm" && kept.some((other) => other.file === finding.file && other.line === finding.line && other.group.startsWith("number:"))) continue;
      const same = kept.find((other) => other.group === finding.group);
      if (!same) kept.push(finding);
      else if (same.payload !== finding.payload && !same.also.includes(finding.payload) && same.also.length < 3) same.also.push(finding.payload);
    }
    return kept;
  }
};
function review(files) {
  const project = new Project(files);
  const handlers = project.handlers.map((handler) => new Attack(project, handler).run());
  const findings = [];
  for (const [path, script] of project.scripts) {
    if (/\.client\.luau?$/i.test(path)) continue;
    visit(script.body, (node) => {
      if (node.kind !== "call" || node.method !== "InvokeClient") return;
      findings.push({
        rule: "invoke-client",
        severity: "low",
        order: 9,
        group: `${path}:${String(node.line)}`,
        label: "InvokeClient",
        title: t("The server waits for an answer that may never come", "O servidor espera uma resposta que pode nunca chegar"),
        detail: t("InvokeClient holds this thread until the player answers. A modified client never does.", "InvokeClient segura esta thread até o jogador responder. Um cliente modificado nunca responde."),
        fix: t("Send a RemoteEvent and let the player answer with another one.", "Envie um RemoteEvent e deixe o jogador responder com outro."),
        code: null,
        above: null,
        before: null,
        after: null,
        also: [],
        payload: "",
        remote: "",
        file: path,
        line: node.line
      });
    });
  }
  return { handlers, findings, problems: project.problems };
}

// src/action/git.ts
import { execFileSync } from "node:child_process";

// src/engine/call.ts
function callOf({ remote, kind }, payload) {
  return `${remote}:${kind === "RemoteFunction" ? "InvokeServer" : "FireServer"}(${payload})`;
}
var isSource = (path) => /(?<!\.d)\.luau?$/.test(path) && !/(^|\/)(node_modules|Packages|ServerPackages|DevPackages|_Index|\.git)\//.test(path);

// src/action/git.ts
var LIMIT = 256 * 1024 * 1024;
var Repository = class {
  constructor(folder) {
    this.folder = folder;
  }
  folder;
  git(args, input) {
    return execFileSync("git", ["-c", `safe.directory=${this.folder.replaceAll("\\", "/")}`, ...args], { cwd: this.folder, input, maxBuffer: LIMIT, stdio: ["pipe", "pipe", "pipe"] });
  }
  /** The commit where both sides were still the same, or null when the history is not here. */
  mergeBase(a, b) {
    try {
      return this.git(["merge-base", a, b]).toString().trim();
    } catch {
      return null;
    }
  }
  /** The Luau files as they are in a commit, whatever is in the working folder. */
  filesAt(commit, folder) {
    const root = folder.replaceAll("\\", "/").replace(/^\.?\/+|^\.$|\/+$/g, "");
    const paths = this.git(["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit, ...root ? ["--", root] : []]).toString().split("\0").filter((path) => isSource(path) && !path.includes("\n"));
    if (paths.length === 0) return [];
    const output = this.git(["cat-file", "--batch"], paths.map((path) => `${commit}:${path}
`).join(""));
    const files = [];
    let at = 0;
    for (const path of paths) {
      const end = output.indexOf(10, at);
      const header = output.toString("utf8", at, end);
      at = end + 1;
      const size = /^\S+ blob (\d+)$/.exec(header)?.[1];
      if (size === void 0) continue;
      files.push({ path, source: output.toString("utf8", at, at + Number(size)) });
      at += Number(size) + 1;
    }
    return files;
  }
  /** The lines that GitHub shows in the pull request, in groups. It only takes comments on those. */
  shown(from, to) {
    const diff = this.git(["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-U3", from, to]).toString();
    const shown = /* @__PURE__ */ new Map();
    let hunks = [];
    let [removed, added] = [0, 0];
    for (const line of diff.split("\n")) {
      if (removed > 0 || added > 0) {
        if (line[0] !== "+" && line[0] !== "\\") removed--;
        if (line[0] !== "-" && line[0] !== "\\") added--;
        continue;
      }
      const path = /^\+\+\+ b\/(.*?)\t?$/.exec(line)?.[1];
      if (path !== void 0) shown.set(path, hunks = []);
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!hunk) continue;
      [removed, added] = [Number(hunk[1] ?? 1), Number(hunk[3] ?? 1)];
      if (added > 0) hunks.push([Number(hunk[2]), Number(hunk[2]) + added - 1]);
    }
    return shown;
  }
};

// src/action/text.ts
import { createHash } from "node:crypto";

// src/engine/fix.ts
var canFix = (finding) => finding.code !== null && finding.above !== null;
function applyFix(source, { door }, { code, above }) {
  const lines = source.split("\n");
  const indent = (line) => /^\s*/.exec(lines[line - 1] ?? "")[0];
  const inner = indent(door.inside);
  if (door.inside === door.above) return source;
  const missing = (above ?? "").split("\n").filter((line) => {
    const name = /^local (\w+)/.exec(line)?.[1];
    return name && !new RegExp(`^local ${name}\\b`, "m").test(source);
  });
  lines.splice(door.inside - 1, 0, ...code.split("\n").map((line) => inner + line));
  if (missing.length > 0) lines.splice(door.above - 1, 0, ...missing.map((line) => indent(door.above) + line), "");
  return lines.join("\n");
}

// src/action/text.ts
function keyOf2({ remote, rule, label, file }) {
  return createHash("sha256").update(JSON.stringify([remote || file, rule, label])).digest("hex").slice(0, 16);
}
var plain = (text) => text.replace(/[\\`*_[\]<>|~#]/g, "\\$&").replaceAll("@", "@​");
function fence(code, language) {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map(([run2]) => run2.length));
  const marks = "`".repeat(longest + 1);
  return `${marks}${language}
${code}
${marks}`;
}
var mark2 = (key) => `<!-- bouncer:${key} -->`;
var marksIn = (text) => [...text.matchAll(/<!-- bouncer:([0-9a-f]{16}) -->/g)].map(([, key]) => key);
function suggestion({ handler, finding }, source, hunks) {
  if (!handler || !canFix(finding) || handler.door.file !== finding.file) return null;
  if (finding.above !== "" && finding.rule !== "farm") return null;
  const start = finding.above === "" ? handler.door.inside : handler.door.above;
  const inside = hunks.some(([from, to]) => from <= start && finding.line <= to);
  if (!inside || start > finding.line || finding.line - start > 20) return null;
  const after = applyFix(source, handler, finding);
  if (after === source) return null;
  const added = after.split("\n").length - source.split("\n").length;
  return { start, text: after.split("\n").slice(start - 1, finding.line + added).join("\n").replaceAll("\r", "") };
}
function describe({ handler, finding, key }, replacement = null) {
  const parts = [`**${plain(finding.title)}**`];
  if (handler) parts.push(fence(callOf(handler, finding.payload), "lua"));
  parts.push(plain(finding.detail), plain(finding.fix));
  if (replacement !== null) parts.push(fence(replacement, "suggestion"));
  else if (finding.code) parts.push(fence(finding.code, "lua"));
  return `${parts.join("\n\n")}

${mark2(key)}`;
}
var ways = (n) => `${n} ${n === 1 ? "way" : "ways"} to get through`;

// src/action/run.ts
var MAX_COMMENTS = 30;
function holesIn(report) {
  const holes = /* @__PURE__ */ new Map();
  const add = (hole) => holes.has(hole.key) || holes.set(hole.key, hole);
  for (const handler of report.handlers) for (const finding of handler.findings) add({ handler, finding, key: keyOf2(finding) });
  for (const finding of report.findings) add({ handler: null, finding, key: keyOf2(finding) });
  return [...holes.values()];
}
var GitHub = class {
  constructor(root, token) {
    this.root = root;
    this.token = token;
  }
  root;
  token;
  async request(method, path, body) {
    const response = await fetch(`${this.root}${path}`, {
      method,
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${this.token}`, "user-agent": "bouncer", "x-github-api-version": "2022-11-28" },
      body: body === void 0 ? void 0 : JSON.stringify(body),
      signal: AbortSignal.timeout(3e4)
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${method} ${path}: ${(await response.text()).slice(0, 300)}`);
    return await response.json();
  }
  async all(path) {
    const found = [];
    for (let page = 1; page <= 20; page++) {
      const some = await this.request("GET", `${path}?per_page=100&page=${page}`);
      found.push(...some);
      if (some.length < 100) break;
    }
    return found;
  }
};
var inMessage = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
var inProperty = (text) => inMessage(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
var annotate = ({ finding }) => `::error file=${inProperty(finding.file)},line=${finding.line},title=${inProperty(finding.title)}::${inMessage(`${finding.detail} ${finding.fix}`)}`;
function summarize(report, holes, where) {
  const lines = [`## ${holes.length === 0 ? "Nobody got through" : ways(holes.length)}`, ""];
  lines.push(`${report.handlers.length} ${report.handlers.length === 1 ? "remote" : "remotes"}, ${report.handlers.reduce((n, { attempts }) => n + attempts.length, 0)} messages sent. ${where}`, "");
  if (holes.length > 0) {
    lines.push("| Remote | What gets through | Where |", "| --- | --- | --- |");
    for (const { finding } of holes) lines.push(`| ${plain(finding.remote || "None")} | ${plain(finding.title)} | ${plain(finding.file)}:${finding.line} |`);
    lines.push("");
  }
  for (const { path, line, message } of report.problems.slice(0, 10)) lines.push(`Could not read ${plain(path)}, line ${line}: ${plain(message)}`, "");
  return `${lines.join("\n")}
`;
}
async function run(env, print) {
  const folder = env.INPUT_PATH || ".";
  const repository = new Repository(env.GITHUB_WORKSPACE || process.cwd());
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {};
  const pull = event.pull_request;
  const head = pull?.head.sha ?? "HEAD";
  const base = pull ? repository.mergeBase(pull.base.sha, head) : null;
  if (pull && !base) {
    print('::error::Bouncer needs the history to compare the pull request with its base. Add "fetch-depth: 0" to actions/checkout.');
    return 1;
  }
  const files = repository.filesAt(head, folder);
  const report = review(files);
  const known = new Set(base ? holesIn(review(repository.filesAt(base, folder))).map(({ key }) => key) : []);
  const everything = holesIn(report);
  const holes = everything.filter(({ key }) => !known.has(key));
  const old = everything.length - holes.length;
  const summary = summarize(report, holes, old > 0 ? `${ways(old)} ${old === 1 ? "was" : "were"} already there before this pull request.` : "");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  print(holes.length === 0 ? "Nobody got through" : ways(holes.length));
  for (const { finding } of holes) print(`  ${finding.file}:${finding.line} ${finding.remote} ${finding.title}`);
  if (holes.length > 0) {
    if (pull && base) {
      try {
        const github = new GitHub(env.GITHUB_API_URL || "https://api.github.com", env.INPUT_TOKEN ?? "");
        await comment(github, `/repos/${env.GITHUB_REPOSITORY}/pulls/${pull.number}`, head, holes, new Map(files.map(({ path, source }) => [path, source])), repository.shown(base, head));
      } catch (error) {
        print(`Could not comment on the pull request. ${error instanceof Error ? error.message : String(error)}`);
        for (const hole of holes) print(annotate(hole));
      }
    } else for (const hole of holes) print(annotate(hole));
  }
  return holes.length > 0 && env.INPUT_FAIL !== "false" ? 1 : 0;
}
async function comment(github, pull, head, holes, sources, shown) {
  const [comments, reviews] = await Promise.all([github.all(`${pull}/comments`), github.all(`${pull}/reviews`)]);
  const said = new Set([...comments, ...reviews].flatMap(({ body }) => marksIn(body ?? "")));
  const fresh = holes.filter(({ key }) => !said.has(key)).slice(0, MAX_COMMENTS);
  if (fresh.length === 0) return;
  const onLines = [];
  const elsewhere = [];
  for (const hole of fresh) {
    const { file: path, line } = hole.finding;
    const hunks = shown.get(path) ?? [];
    if (!hunks.some(([from, to]) => from <= line && line <= to)) {
      elsewhere.push(`${plain(path)}, line ${line}

${describe(hole)}`);
      continue;
    }
    const change = suggestion(hole, sources.get(path) ?? "", hunks);
    onLines.push({
      path,
      line,
      side: "RIGHT",
      body: describe(hole, change?.text ?? null),
      ...change && change.start < line ? { start_line: change.start, start_side: "RIGHT" } : {}
    });
  }
  const intro = `This pull request opens ${ways(fresh.length)}. Bouncer ran the code and sent these messages as a player would.`;
  await github.request("POST", `${pull}/reviews`, { commit_id: head, event: "COMMENT", body: [intro, ...elsewhere].join("\n\n"), comments: onLines });
}

// src/action/main.ts
process.exitCode = await run(process.env, console.log);
