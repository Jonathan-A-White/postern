export type GateShotsDeps = {
  git: (...args: string[]) => string;
  read: (path: string) => string;
  run: (command: string, args: string[], env?: Record<string, string>) => number;
  log: (line: string) => void;
};
export declare function onlyEntriesAdded(before: string | null, after: string | null): boolean;
export declare function runGateShots(deps: GateShotsDeps): number;
