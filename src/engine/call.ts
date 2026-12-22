import type { HandlerReport } from './attack.js';

/** What an exploiter types to send the message. */
export function callOf({ remote, kind }: Pick<HandlerReport, 'remote' | 'kind'>, payload: string): string {
  return `${remote}:${kind === 'RemoteFunction' ? 'InvokeServer' : 'FireServer'}(${payload})`;
}

/** Luau written by the project itself, leaving out packages written by other people. */
export const isSource = (path: string): boolean =>
  /(?<!\.d)\.luau?$/.test(path) && !/(^|\/)(node_modules|Packages|ServerPackages|DevPackages|_Index|\.git)\//.test(path);
