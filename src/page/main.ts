import '@fontsource-variable/big-shoulders';
import '@fontsource-variable/red-hat-text';
import '@fontsource-variable/red-hat-mono';
import './style.css';
import { onLanguage } from './switch.js';
import { language, t } from '../language.js';
import type { Attempt, HandlerReport, Report, SourceFile } from '../engine/attack.js';
import { callOf, isSource } from '../engine/call.js';
import { applyFix, canFix } from '../engine/fix.js';
import { show, type Finding } from '../engine/judge.js';
import { EXAMPLES } from './examples.js';
import { paint } from './paint.js';
import { pack, unpack } from './share.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const source = $<HTMLTextAreaElement>('source');
const picker = $<HTMLSelectElement>('files');

/** How long to wait after the last key before reviewing again. */
const PAUSE = 350;
/** A project can have hundreds of messages; more than this in one remote says nothing new. */
const MAX_STUBS = 24;

let files: SourceFile[] = [];
let open = 0;
let report: Report | null = null;
/** A project was just opened, and nobody chose which file to look at. */
let arriving = false;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...content: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...content);
  return node;
}

function button(text: string, action: () => void): HTMLButtonElement {
  const node = element('button', '', text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Reviewing

let worker: Worker | null = null;
let asked = 0;
let timer = 0;

function check(wait = 0): void {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    // An answer about code that already changed is not worth waiting for.
    if (asked !== 0) worker?.terminate();
    if (asked !== 0 || !worker) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<{ id: number; report: Report }>) => {
        if (data.id !== asked) return;
        asked = 0;
        report = data.report;
        if (arriving) {
          const [first] = everyFinding();
          const index = files.findIndex(({ path }) => path === first?.finding.file);
          if (index > 0) view(index);
          arriving = false;
        }
        render(report);
      };
      worker.onerror = () => {
        asked = 0;
        worker = null;
        $('verdict').textContent = t('Bouncer broke on this code. Remove the last part you pasted and try again.', 'O Bouncer quebrou com este código. Remova a última parte que você colou e tente de novo.');
      };
    }
    asked = Date.now();
    worker.postMessage({ id: asked, files, language: language() });
    const id = asked;
    setTimeout(() => {
      if (asked === id) $('verdict').textContent = t(`Checking ${count(files.length, 'file')}…`, `Verificando ${count(files.length, 'arquivo')}…`);
    }, 300);
  }, wait);
}

// The editor

function draw(): void {
  // A last empty line only takes up space when something is on it.
  $('paint').innerHTML = `${paint(source.value)}\n`;
  const marks = new Map<number, Finding>();
  for (const { finding } of everyFinding()) if (finding.file === files[open]?.path && !marks.has(finding.line)) marks.set(finding.line, finding);
  $('gutter').replaceChildren(
    ...source.value.split('\n').map((_, i) => element('span', marks.has(i + 1) ? 'marked' : '', String(i + 1))),
  );
}

function* everyFinding(): Generator<{ handler: HandlerReport | null; finding: Finding }> {
  for (const handler of report?.handlers ?? []) for (const finding of handler.findings) yield { handler, finding };
  for (const finding of report?.findings ?? []) yield { handler: null, finding };
}

function load(next: SourceFile[], index = 0): void {
  files = next;
  report = null;
  arriving = files.length > 1;
  picker.hidden = files.length < 2;
  picker.replaceChildren(...files.map(({ path }, i) => new Option(path, String(i))));
  view(index);
  check();
}

function view(index: number): void {
  open = index;
  picker.value = String(index);
  source.value = files[index]?.source ?? '';
  $('editor').scrollTo(0, 0);
  draw();
}

function edit(text: string): void {
  files[open] = { ...files[open]!, source: text };
  [...$('examples').children].forEach((example, i) => example.setAttribute('aria-pressed', String(files.length === 1 && EXAMPLES[i]!.source === text)));
}

function goTo(file: string, line: number): void {
  const index = files.findIndex(({ path }) => path === file);
  if (index >= 0 && index !== open) view(index);
  const mark = $('gutter').children[line - 1] as HTMLElement | undefined;
  if (!mark) return;
  const editor = $('editor');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  editor.scrollTo({ top: mark.offsetTop - editor.clientHeight / 3, left: 0, behavior: calm ? 'auto' : 'smooth' });
  editor.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  flash([line]);
}

function flash(lines: number[]): void {
  for (const line of lines) {
    const mark = $('gutter').children[line - 1];
    mark?.classList.remove('flash');
    void (mark as HTMLElement | undefined)?.offsetWidth;
    mark?.classList.add('flash');
  }
}

function fix(handler: HandlerReport, finding: Finding): void {
  const index = files.findIndex(({ path }) => path === handler.door.file);
  if (index < 0) return;
  if (index !== open) view(index);
  const before = source.value.split('\n');
  const after = applyFix(source.value, handler, finding);
  // Through the browser's own editing, so that Ctrl+Z takes it back.
  source.focus({ preventScroll: true });
  source.select();
  if (!document.execCommand('insertText', false, after)) {
    source.value = after;
    source.dispatchEvent(new Event('input'));
  }
  const added = after.split('\n').flatMap((line, i) => (line.trim() && !before.includes(line) ? [i + 1] : []));
  source.setSelectionRange(0, 0);
  goTo(handler.door.file, added.at(-1) ?? handler.door.inside);
  flash(added);
  check();
}

// The result

const RANK = { breach: 0, accepted: 1, refused: 2 };

function stub(attempt: Attempt, handler: HandlerReport, i: number): HTMLLIElement {
  const said = { breach: t('Got through', 'Passou'), accepted: t('Did what it should', 'Fez o que devia'), refused: t('Turned away', 'Barrada') }[attempt.outcome];
  const node = element('li', `stub ${attempt.outcome}`, element('code', '', attempt.payload || t('no arguments', 'sem argumentos')), element('span', 'said', said));
  node.title = `${callOf(handler, attempt.payload)}\n${said}`;
  node.style.setProperty('--i', String(i));
  return node;
}

function card(handler: HandlerReport | null, finding: Finding): HTMLElement {
  const { title, detail, before, after, label, fix: advice, code, file, line } = finding;
  const node = element('article', `finding ${finding.severity}`);
  node.append(element('h4', '', title));
  if (handler) node.append(element('pre', 'call', callOf(handler, finding.payload)));
  if (before !== null && after !== null) {
    node.append(element('p', 'change', element('span', 'what', label), element('span', 'from', show(before)), element('span', 'to', show(after))));
  }
  // The numbers are already above, so the sentence that repeats them goes.
  const story = before !== null && after !== null ? detail.split(`${label} ${t('goes from', 'passa de')}`)[0]!.trim().replace(/:$/, '.') : detail;
  node.append(element('p', '', story), element('p', 'advice', advice));
  if (code) node.append(element('pre', 'code', code));
  const actions = element('div', 'actions');
  if (handler && canFix(finding) && handler.door.inside !== handler.door.above) actions.append(button(t('Add this check', 'Adicionar esta verificação'), () => fix(handler, finding)));
  actions.append(button(files.length > 1 ? `${t('Show', 'Mostrar')} ${file.split('/').at(-1)}, ${t('line', 'linha')} ${line}` : `${t('Show line', 'Mostrar linha')} ${line}`, () => goTo(file, line)));
  node.append(actions);
  return node;
}

function remote(handler: HandlerReport): HTMLElement {
  const node = element('section', 'remote');
  const sorted = [...handler.attempts].sort((a, b) => RANK[a.outcome] - RANK[b.outcome]);
  const through = sorted.filter(({ outcome }) => outcome === 'breach').length;
  const tried = count(sorted.length, t('message', 'mensagem'), t('messages', 'mensagens'));
  node.append(element('h3', '', handler.remote), element('p', 'tally', through > 0 ? `${tried}, ${through} ${t('got through', through === 1 ? 'passou' : 'passaram')}` : handler.findings.length > 0 ? tried : `${tried}, ${t('none got through', 'nenhuma passou')}`));
  const queue = element('ol', 'queue');
  queue.append(...sorted.slice(0, MAX_STUBS).map((attempt, i) => stub(attempt, handler, i)));
  if (sorted.length > MAX_STUBS) queue.append(element('li', 'rest', t(`and ${sorted.length - MAX_STUBS} more`, `e mais ${sorted.length - MAX_STUBS}`)));
  node.append(queue);
  if (handler.blind.length > 0) {
    node.append(element('p', 'blind', t(
      `It depends on ${handler.blind.slice(0, 3).join(', ')}, which ${handler.blind.length === 1 ? 'is' : 'are'} not in this code.`,
      `Depende de ${handler.blind.slice(0, 3).join(', ')}, que não ${handler.blind.length === 1 ? 'está' : 'estão'} neste código.`,
    )));
  }
  node.append(...handler.findings.map((finding) => card(handler, finding)));
  return node;
}

let shown = '';

function render({ handlers, findings, problems }: Report): void {
  const holes = findings.length + handlers.reduce((n, handler) => n + handler.findings.length, 0);
  const verdict = $('verdict');
  if (problems.length > 0 && handlers.length === 0) verdict.textContent = t('This code cannot be read yet', 'Ainda não dá para ler este código');
  else if (handlers.length === 0) verdict.textContent = t('No remotes here', 'Nenhum remote aqui');
  else verdict.textContent = holes === 0 ? t('Nobody got through', 'Ninguém passou') : t(`${count(holes, 'way')} to get through`, `${count(holes, 'jeito')} de passar`);
  $('door').classList.toggle('open', holes > 0);

  const list = $('remotes');
  // The queue only walks in when the answer is a new one, not at every key.
  const answer = JSON.stringify(handlers.map((handler) => handler.attempts));
  list.classList.toggle('arriving', answer !== shown);
  shown = answer;
  const worst = [...handlers].sort((a, b) => Number(b.findings.length > 0) - Number(a.findings.length > 0));
  list.replaceChildren(
    ...problems.slice(0, 5).map(({ path, line, message }) =>
      element('p', 'problem', button(files.length > 1 ? `${path}, ${t('line', 'linha')} ${line}` : `${t('Line', 'Linha')} ${line}`, () => goTo(path, line)), ` ${message}`)),
    ...(handlers.length === 0 && problems.length === 0
      ? [element('p', 'empty', t('Bouncer looks for OnServerEvent and OnServerInvoke. Paste a script that has one of them, or open your whole project.', 'O Bouncer procura OnServerEvent e OnServerInvoke. Cole um script que tenha um deles, ou abra o projeto inteiro.'))]
      : []),
    ...worst.map(remote),
    ...findings.map((finding) => card(null, finding)),
  );
  draw();
}

// Controls

$('examples').append(...EXAMPLES.map(({ name, source: code }) => button(t(...name), () => {
  load([{ path: 'server.luau', source: code }]);
  edit(code);
  history.replaceState(null, '', location.pathname + location.search);
})));

onLanguage(() => {
  [...$('examples').children].forEach((example, i) => (example.textContent = t(...EXAMPLES[i]!.name)));
  // The findings are written by the worker, so it reviews again.
  check();
});

source.addEventListener('input', () => {
  arriving = false;
  edit(source.value);
  draw();
  check(PAUSE);
});
picker.addEventListener('change', () => {
  arriving = false;
  view(Number(picker.value));
});

$<HTMLInputElement>('folder').addEventListener('change', async ({ target }) => {
  const input = target as HTMLInputElement;
  const chosen = [...input.files ?? []].filter((file) => isSource(file.webkitRelativePath));
  input.value = '';
  if (chosen.length === 0) {
    $('verdict').textContent = t('There are no .lua or .luau files in that folder', 'Não há arquivos .lua ou .luau nessa pasta');
    return;
  }
  const read = await Promise.all(chosen.map(async (file) => ({ path: file.webkitRelativePath.split('/').slice(1).join('/'), source: await file.text() })));
  read.sort((a, b) => (a.path < b.path ? -1 : 1));
  load(read);
  edit(read[0]!.source);
});

function say(control: HTMLElement, text: string): void {
  control.textContent = text;
  setTimeout(() => (control.textContent = t(control.dataset.en!, control.dataset.pt!)), 1800);
}

$('share').addEventListener('click', async ({ currentTarget }) => {
  const control = currentTarget as HTMLElement;
  try {
    const link = `${location.origin}${location.pathname}${location.search}#code=${await pack(source.value)}`;
    history.replaceState(null, '', link);
    await navigator.clipboard.writeText(link);
    say(control, t('Link copied', 'Link copiado'));
  } catch {
    say(control, t('Copy it from the address bar', 'Copie da barra de endereço'));
  }
});

$('copy-workflow').addEventListener('click', async ({ currentTarget }) => {
  const control = currentTarget as HTMLElement;
  try {
    await navigator.clipboard.writeText(`${$('workflow').textContent}\n`);
    say(control, t('Copied', 'Copiado'));
  } catch {
    getSelection()?.selectAllChildren($('workflow'));
    say(control, t('Press Ctrl+C', 'Aperte Ctrl+C'));
  }
});

async function begin(): Promise<void> {
  let code = EXAMPLES[0]!.source;
  const shared = /^#code=(.+)$/.exec(location.hash)?.[1];
  if (shared) {
    try {
      code = await unpack(shared);
    } catch {
      history.replaceState(null, '', location.pathname + location.search);
    }
  }
  load([{ path: 'server.luau', source: code }]);
  edit(code);
}

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#code=')) void begin();
});
void begin();
