/** Puts the action in one file, because GitHub runs it without installing anything. */
import { pathToFileURL } from 'node:url';
import { build, type BuildOptions } from 'esbuild';

export const bundleOptions: BuildOptions = {
  entryPoints: ['src/action/main.ts'],
  outfile: 'action/index.js',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  charset: 'utf8',
  banner: { js: '// Made from src/action by "npm run bundle". Change it there.' },
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await build(bundleOptions);
