// Keep the existing Node 20 types for the rest of the server. These signatures
// cover only the Node 22 SQLite API used when history is enabled.
declare module "node:sqlite" {
  type SqlValue = string | number | null;

  interface StatementSync {
    run(...params: SqlValue[]): unknown;
    get(...params: SqlValue[]): Record<string, unknown> | undefined;
  }

  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
