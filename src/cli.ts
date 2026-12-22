import { review } from './engine/attack.js';
import { callOf } from './engine/call.js';
import { readFiles } from './files.js';

const root = process.argv[2] ?? '.';
const report = review(readFiles(root));
for (const { path, line, message } of report.problems) console.log(`${path}:${line} could not be read. ${message}`);
let total = 0;
for (const handler of report.handlers) {
  const counts = `${handler.attempts.length} messages, ${handler.attempts.filter(({ outcome }) => outcome === 'refused').length} refused`;
  console.log(`\n${handler.remote} (${handler.file}:${handler.line}) ${counts}${handler.blind.length ? `, cannot see ${handler.blind.join(', ')}` : ''}`);
  for (const finding of handler.findings) {
    total++;
    console.log(`  ${finding.severity.toUpperCase()} ${finding.title}\n    ${finding.file}:${finding.line}  ${callOf(handler, finding.payload)}\n    ${finding.detail}`);
    if (finding.also.length) console.log(`    also: ${finding.also.join(' | ')}`);
  }
}
for (const finding of report.findings) console.log(`\n${finding.severity.toUpperCase()} ${finding.title} ${finding.file}:${finding.line}`);
console.log(`\n${report.handlers.length} remotes, ${total + report.findings.length} problems`);
process.exitCode = total > 0 ? 1 : 0;
