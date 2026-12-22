import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';

const SAFE = `local Remotes = game:GetService("ReplicatedStorage").Remotes
local sessions = {}
game.Players.PlayerAdded:Connect(function(player)
	sessions[player] = { Coins = 100, Items = {} }
end)

Remotes.Greet.OnServerEvent:Connect(function(player)
	print(player.Name)
end)
`;
const BUY = `
Remotes.Buy.OnServerEvent:Connect(function(player, quantity)
	local data = sessions[player]
	if not data then return end
	local cost = 10 * quantity
	if data.Coins < cost then return end
	data.Coins -= cost
end)
`;
const OLD_HOLE = `
Remotes.Reward.OnServerEvent:Connect(function(player)
	player.leaderstats.Coins.Value += 50
end)
`;

let folder: string;
let server: Server;
/** What GitHub has, and what it was asked. */
let reviews: { commit_id: string; body: string; event: string; comments: { path: string; line: number; start_line?: number; body: string }[] }[] = [];
let refuse = false;

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: folder, stdio: 'pipe' }).toString().trim();

function commit(files: Record<string, string>): string {
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), source);
  }
  git('add', '-A');
  git('commit', '-qm', 'change', '--allow-empty');
  return git('rev-parse', 'HEAD');
}

async function run(event: object, inputs: Record<string, string> = {}): Promise<{ code: number; output: string; summary: string }> {
  const about = mkdtempSync(join(tmpdir(), 'bouncer-event-'));
  writeFileSync(join(about, 'event.json'), JSON.stringify(event));
  writeFileSync(join(about, 'summary.md'), '');
  const child = spawn(process.execPath, [resolve('action/index.js')], {
    env: {
      ...process.env, GITHUB_WORKSPACE: folder, GITHUB_EVENT_PATH: join(about, 'event.json'), GITHUB_STEP_SUMMARY: join(about, 'summary.md'),
      GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GITHUB_REPOSITORY: 'me/game', INPUT_TOKEN: 'fake', INPUT_PATH: '.', INPUT_FAIL: 'true', ...inputs,
    },
  });
  let output = '';
  child.stdout.on('data', (part) => (output += part));
  child.stderr.on('data', (part) => (output += part));
  const code = await new Promise<number>((done) => child.on('close', done));
  const summary = readFileSync(join(about, 'summary.md'), 'utf8');
  rmSync(about, { recursive: true });
  return { code, output, summary };
}

const pull = (base: string, head: string) => ({ pull_request: { number: 7, base: { sha: base }, head: { sha: head } } });

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => (body += part));
    request.on('end', () => {
      const answer = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (request.headers.authorization !== 'Bearer fake') return answer(401, {});
      if (request.method === 'GET' && request.url!.startsWith('/repos/me/game/pulls/7/comments?')) return answer(200, reviews.flatMap(({ comments }) => comments));
      if (request.method === 'GET' && request.url!.startsWith('/repos/me/game/pulls/7/reviews?')) return answer(200, reviews);
      if (request.method !== 'POST' || request.url !== '/repos/me/game/pulls/7/reviews') return answer(404, {});
      if (refuse) return answer(403, { message: 'Resource not accessible by integration' });
      reviews.push(JSON.parse(body));
      answer(200, {});
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
afterAll(() => void server.close());

beforeEach(() => {
  reviews = [];
  refuse = false;
  folder = mkdtempSync(join(tmpdir(), 'bouncer-repo-'));
  execFileSync('git', ['init', '-q', folder]);
  return () => rmSync(folder, { recursive: true, force: true });
});

describe('the action', () => {
  it('is bundled from the current code', async () => {
    const { bundleOptions } = await import('../scripts/bundle.js');
    const { outputFiles } = await build({ ...bundleOptions, write: false });
    expect(outputFiles![0]!.text === readFileSync('action/index.js', 'utf8').replaceAll('\r\n', '\n')).toBe(true);
  });

  it('comments on the line that a pull request opens, with a check that can be accepted', async () => {
    const base = commit({ 'src/server/init.server.luau': SAFE + OLD_HOLE });
    const head = commit({ 'src/server/init.server.luau': SAFE + OLD_HOLE + BUY });
    const { code, output, summary } = await run(pull(base, head));
    expect(output).toContain('1 way to get through');
    expect(code).toBe(1);
    expect(reviews).toHaveLength(1);
    const [review] = reviews;
    expect(review).toMatchObject({ commit_id: head, event: 'COMMENT' });
    expect(review!.comments).toHaveLength(1);
    const [comment] = review!.comments;
    const lines = (SAFE + OLD_HOLE + BUY).split('\n');
    expect(lines[comment!.line - 1]).toContain('data.Coins -= cost');
    expect(lines[comment!.start_line! - 1]).toContain('local data = sessions[player]');
    expect(comment!.body).toContain('Buy:FireServer(-1000)');
    expect(comment!.body).toMatch(/```suggestion\n\tif type\(quantity\)[^\n]*\n\tlocal data = sessions\[player\]\n[\s\S]*\n\tdata\.Coins -= cost\n```/);
    // What was already wrong is only counted.
    expect(summary).toContain('1 way to get through was already there');

    // Accepting the suggestion closes the hole, and nothing else is said.
    const text = /```suggestion\n([\s\S]*?)\n```/.exec(comment!.body)![1]!;
    lines.splice(comment!.start_line! - 1, comment!.line - comment!.start_line! + 1, ...text.split('\n'));
    const fixed = commit({ 'src/server/init.server.luau': lines.join('\n') });
    expect(await run(pull(base, fixed))).toMatchObject({ code: 0 });
    expect(reviews).toHaveLength(1);
  });

  it('does not repeat itself at every push', async () => {
    const base = commit({ 'a.server.luau': SAFE });
    await run(pull(base, commit({ 'a.server.luau': SAFE + BUY })));
    const { code } = await run(pull(base, commit({ 'a.server.luau': `-- moved\n${SAFE}${BUY}` })));
    expect(code).toBe(1);
    expect(reviews).toHaveLength(1);
  });

  it('says it in the review when the line is not in the pull request', async () => {
    const rules = (most: string) => `return { Allows = function(quantity) return ${most} end }`;
    const server = `${SAFE}local Rules = require(game.ServerScriptService.Rules)\n${BUY.replace('if not data then', 'if not data or not Rules.Allows(quantity) then')}`;
    const project = JSON.stringify({ name: 'game', tree: { $className: 'DataModel', ServerScriptService: { $path: 'src' } } });
    const base = commit({ 'default.project.json': project, 'src/main.server.luau': server, 'src/Rules.luau': rules('quantity >= 1 and quantity <= 10') });
    const head = commit({ 'src/Rules.luau': rules('quantity <= 10') });
    expect(await run(pull(base, head))).toMatchObject({ code: 1 });
    expect(reviews[0]!.comments).toEqual([]);
    expect(reviews[0]!.body).toContain('src/main.server.luau, line ');
  });

  it('marks the lines when it is not allowed to comment', async () => {
    refuse = true;
    const base = commit({ 'a.server.luau': SAFE });
    const { code, output } = await run(pull(base, commit({ 'a.server.luau': SAFE + BUY })));
    expect(code).toBe(1);
    expect(output).toMatch(/::error file=a\.server\.luau,line=\d+,title=A negative quantity pays the player::/);
  });

  it('reviews everything outside of a pull request, and can only warn', async () => {
    commit({ 'game/a.server.luau': SAFE + BUY, 'other/b.server.luau': SAFE + OLD_HOLE });
    const { code, output } = await run({}, { INPUT_PATH: './game/', INPUT_FAIL: 'false' });
    expect(code).toBe(0);
    expect(output).toContain('game/a.server.luau');
    expect(output).not.toContain('other/b.server.luau');
  });

  it('asks for the history when it is missing', async () => {
    const { code, output } = await run(pull('0'.repeat(40), commit({ 'a.server.luau': SAFE })));
    expect(code).toBe(1);
    expect(output).toContain('fetch-depth: 0');
  });

  it('keeps text from the code from turning into mentions or commands', async () => {
    const base = commit({ 'a.server.luau': SAFE });
    const code = BUY.replaceAll('data.Coins', 'data["@team ```\\n::error::x"]');
    const { output } = await run(pull(base, commit({ 'a.server.luau': SAFE + code })));
    expect(output).not.toMatch(/^::error::x/m);
    const said = reviews.flatMap(({ body, comments }) => [body, ...comments.map((comment) => comment.body)]).join('\n').replace(/(`{3,})[a-z]*\n[\s\S]*?\n\1/g, '');
    expect(said).not.toContain('@team');
  });
});
