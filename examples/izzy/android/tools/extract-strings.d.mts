// Types of extract-strings.mjs for the TypeScript tests (test/examples/izzy-android-strings.test.ts, test/support/site-copy.ts).
export declare function androidStringXml(s: string): string;
export declare function filesAt(repo: string, commit: string, needs: string): (file: string) => string;
export declare function extract(site: (file: string) => string, outDir: string): string[];
