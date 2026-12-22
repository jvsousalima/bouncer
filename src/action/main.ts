import { run } from './run.js';

process.exitCode = await run(process.env, console.log);
