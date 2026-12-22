import { appendFileSync, readFileSync } from 'node:fs';
import { review, type Report } from '../engine/attack.js';
import { Repository } from './git.js';
import { describe, keyOf, marksIn, plain, suggestion, ways, type Hole } from './text.js';

type Env = Record<string, string | undefined>;

interface Comment {
  path: string;
  line: number;
  side: 'RIGHT';
  start_line?: number;
  start_side?: 'RIGHT';
  body: string;
}

/** GitHub refuses reviews that are too large, and nobody reads that many comments. */
const MAX_COMMENTS = 30;

function holesIn(report: Report): Hole[] {
  const holes = new Map<string, Hole>();
  const add = (hole: Hole) => holes.has(hole.key) || holes.set(hole.key, hole);
  for (const handler of report.handlers) for (const finding of handler.findings) add({ handler, finding, key: keyOf(finding) });
  for (const finding of report.findings) add({ handler: null, finding, key: keyOf(finding) });
  return [...holes.values()];
}

class GitHub {
  constructor(private readonly root: string, private readonly token: string) {}

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.root}${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${this.token}`, 'user-agent': 'bouncer', 'x-github-api-version': '2022-11-28' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${method} ${path}: ${(await response.text()).slice(0, 300)}`);
    return await response.json() as T;
  }

  async all<T>(path: string): Promise<T[]> {
    const found: T[] = [];
    for (let page = 1; page <= 20; page++) {
      const some = await this.request<T[]>('GET', `${path}?per_page=100&page=${page}`);
      found.push(...some);
      if (some.length < 100) break;
    }
    return found;
  }
}

const inMessage = (text: string) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const inProperty = (text: string) => inMessage(text).replaceAll(':', '%3A').replaceAll(',', '%2C');

/** Shows the finding on the line without needing permission to comment. */
const annotate = ({ finding }: Hole) =>
  `::error file=${inProperty(finding.file)},line=${finding.line},title=${inProperty(finding.title)}::${inMessage(`${finding.detail} ${finding.fix}`)}`;

function summarize(report: Report, holes: Hole[], where: string): string {
  const lines = [`## ${holes.length === 0 ? 'Nobody got through' : ways(holes.length)}`, ''];
  lines.push(`${report.handlers.length} ${report.handlers.length === 1 ? 'remote' : 'remotes'}, ${report.handlers.reduce((n, { attempts }) => n + attempts.length, 0)} messages sent. ${where}`, '');
  if (holes.length > 0) {
    lines.push('| Remote | What gets through | Where |', '| --- | --- | --- |');
    for (const { finding } of holes) lines.push(`| ${plain(finding.remote || 'None')} | ${plain(finding.title)} | ${plain(finding.file)}:${finding.line} |`);
    lines.push('');
  }
  for (const { path, line, message } of report.problems.slice(0, 10)) lines.push(`Could not read ${plain(path)}, line ${line}: ${plain(message)}`, '');
  return `${lines.join('\n')}\n`;
}

/** Returns the exit code. */
export async function run(env: Env, print: (line: string) => void): Promise<number> {
  const folder = env.INPUT_PATH || '.';
  const repository = new Repository(env.GITHUB_WORKSPACE || process.cwd());
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : {};
  const pull: { number: number; base: { sha: string }; head: { sha: string } } | undefined = event.pull_request;

  const head = pull?.head.sha ?? 'HEAD';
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
  const summary = summarize(report, holes, old > 0 ? `${ways(old)} ${old === 1 ? 'was' : 'were'} already there before this pull request.` : '');
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  print(holes.length === 0 ? 'Nobody got through' : ways(holes.length));
  for (const { finding } of holes) print(`  ${finding.file}:${finding.line} ${finding.remote} ${finding.title}`);

  if (holes.length > 0) {
    if (pull && base) {
      try {
        const github = new GitHub(env.GITHUB_API_URL || 'https://api.github.com', env.INPUT_TOKEN ?? '');
        await comment(github, `/repos/${env.GITHUB_REPOSITORY}/pulls/${pull.number}`, head, holes, new Map(files.map(({ path, source }) => [path, source])), repository.shown(base, head));
      } catch (error) {
        // Pull requests from forks run with a token that cannot comment.
        print(`Could not comment on the pull request. ${error instanceof Error ? error.message : String(error)}`);
        for (const hole of holes) print(annotate(hole));
      }
    } else for (const hole of holes) print(annotate(hole));
  }
  return holes.length > 0 && env.INPUT_FAIL !== 'false' ? 1 : 0;
}

async function comment(github: GitHub, pull: string, head: string, holes: Hole[], sources: Map<string, string>, shown: Map<string, [number, number][]>): Promise<void> {
  const [comments, reviews] = await Promise.all([github.all<{ body: string | null }>(`${pull}/comments`), github.all<{ body: string | null }>(`${pull}/reviews`)]);
  const said = new Set([...comments, ...reviews].flatMap(({ body }) => marksIn(body ?? '')));
  const fresh = holes.filter(({ key }) => !said.has(key)).slice(0, MAX_COMMENTS);
  if (fresh.length === 0) return;

  const onLines: Comment[] = [];
  const elsewhere: string[] = [];
  for (const hole of fresh) {
    const { file: path, line } = hole.finding;
    const hunks = shown.get(path) ?? [];
    if (!hunks.some(([from, to]) => from <= line && line <= to)) {
      elsewhere.push(`${plain(path)}, line ${line}\n\n${describe(hole)}`);
      continue;
    }
    const change = suggestion(hole, sources.get(path) ?? '', hunks);
    onLines.push({
      path, line, side: 'RIGHT', body: describe(hole, change?.text ?? null),
      ...(change && change.start < line ? { start_line: change.start, start_side: 'RIGHT' } : {}),
    });
  }
  const intro = `This pull request opens ${ways(fresh.length)}. Bouncer ran the code and sent these messages as a player would.`;
  await github.request('POST', `${pull}/reviews`, { commit_id: head, event: 'COMMENT', body: [intro, ...elsewhere].join('\n\n'), comments: onLines });
}
