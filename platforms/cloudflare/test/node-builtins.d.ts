// The repo does not depend on @types/node. The repository golden tests run
// the real migrations and queries against Node's built-in SQLite, so declare
// only the surface those tests use.

// TypeScript only declares import.meta.url via the DOM or Node lib types.
interface ImportMeta {
  readonly url: string;
}
declare module "node:fs" {
  export function readFileSync(path: string | URL, encoding: "utf8"): string;
  export function readdirSync(path: string | URL): string[];
}

declare module "node:sqlite" {
  export interface StatementSync {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint };
  }
  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
