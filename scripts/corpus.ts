// Parses every Luau file under a folder and lists the ones that fail. Usage: tsx scripts/corpus.ts <folder>
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '../src/luau/parser.js';

const root = process.argv[2]!;
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /\.luau?$/.test(file));
let failed = 0;
for (const file of files) {
  try {
    parse(readFileSync(join(root, file), 'utf8'));
  } catch (error) {
    failed++;
    console.log(file, (error as { line?: number }).line, (error as Error).message);
  }
}
console.log(`${files.length - failed}/${files.length} parsed`);
