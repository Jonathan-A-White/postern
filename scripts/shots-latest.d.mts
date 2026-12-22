export type ShotsLatestDeps = {
  git: (...args: string[]) => string;
  run: (command: string, args: string[]) => number;
  log: (line: string) => void;
};
export declare function readBaseline(git: ShotsLatestDeps['git']): string | null;
export declare function runShotsLatest(deps: ShotsLatestDeps): number;
