// Reviews many projects and prints one line for each finding. Usage: tsx scripts/survey.ts <folder> [part] [parts]
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readFiles } from '../src/files.js';
import { review } from '../src/engine/attack.js';

const [root, part = '0', parts = '1'] = process.argv.slice(2);
const projects = readdirSync(root!, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
for (const [i, name] of projects.entries()) {
  if (i % Number(parts) !== Number(part)) continue;
  const start = performance.now();
  try {
    const { handlers, findings, problems } = review(readFiles(join(root!, name)));
    for (const handler of handlers) {
      for (const f of handler.findings) console.log(`F ${name} ${f.severity} ${f.rule} ${f.file}:${f.line} ${f.remote}(${f.payload}) ${f.label} ${f.before} -> ${f.after}`);
    }
    for (const p of problems) console.log(`P ${name} ${p.path}:${p.line} ${p.message}`);
    const blind = handlers.filter((handler) => handler.blind.length > 0).length;
    console.log(`S ${name} handlers=${handlers.length} found=${handlers.flatMap((h) => h.findings).length} invoke=${findings.length} blind=${blind} runs=${handlers.reduce((n, h) => n + h.runs, 0)} ${Math.round(performance.now() - start)}ms`);
  } catch (error) {
    console.log(`X ${name} ${(error as Error).stack?.split('\n').slice(0, 4).join(' ')}`);
  }
}
