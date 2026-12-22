export type PackageTexts = Record<string, { before: string | null; after: string | null }>;
export declare function decideShots(input: { baseline: string | null; files: string[] | null; texts?: PackageTexts }): {
  action: 'skip' | 'run';
  reason: string;
};
export declare function onlyVersionChanged(before: string | null, after: string | null): boolean;
export declare function isUnpicturedPath(file: string): boolean;
export declare function skipLine(baseline: string, fileCount: number): string;
