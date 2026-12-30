// What Cloudflare gives the Worker. Only the parts it uses.
export interface Statement {
  bind(...values: unknown[]): Statement;
  all<T>(): Promise<{ results: T[] }>;
}

export interface Env {
  DB: { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<unknown> };
  GAME_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

export type CfRequest = Request & { cf?: { asn?: number; asOrganization?: string } };
