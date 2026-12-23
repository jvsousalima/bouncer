import { afterEach, expect, it } from 'vitest';
import { review, type Report } from '../src/engine/attack.js';
import { speak, type Language } from '../src/language.js';
import { EXAMPLES } from '../src/page/examples.js';

const run = (language: Language, source: string): Report => {
  speak(language);
  return review([{ path: 'server.luau', source }]);
};
afterEach(() => speak('en'));

it.each(EXAMPLES.map(({ name, source }) => [name[0], source]))('finds the same in Portuguese: %s', (_, source) => {
  const [en, pt] = [run('en', source), run('pt', source)];
  const words = ['title', 'detail', 'fix'] as const;
  const findings = (report: Report) => report.handlers.flatMap((handler) => handler.findings);
  const without = (report: Report) => findings(report).map((finding) => ({ ...finding, title: '', detail: '', fix: '' }));
  expect(without(pt)).toEqual(without(en));
  expect(pt.handlers.map((handler) => handler.attempts)).toEqual(en.handlers.map((handler) => handler.attempts));
  findings(pt).forEach((finding, i) => {
    for (const word of words) expect(finding[word]).not.toBe(findings(en)[i]![word]);
    expect(words.map((word) => finding[word]).join(' ')).not.toMatch(/\b(the|and|player|goes|receives|server|from)\b(?!\.)/i);
  });
});

it('explains broken code in Portuguese', () => {
  expect(run('pt', 'local x = ').problems[0]?.message).toBe('Não esperava o fim do código aqui.');
});
