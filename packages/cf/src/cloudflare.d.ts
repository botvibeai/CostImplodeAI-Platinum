/**
 * Ambient declarations for the Cloudflare runtime module `cloudflare:workers`.
 * Only the two base classes used by this repo are declared, with the smallest
 * surface the Workers need. Tests never import this module; business logic is
 * kept in plain classes so it runs in Node as well.
 */
declare module "cloudflare:workers" {
  export interface DoStorage {
    get<T = unknown>(key: string): Promise<T | undefined>;
    put<T = unknown>(key: string, value: T): Promise<void>;
    delete(key: string): Promise<boolean>;
  }

  export interface DoState {
    id?: { name?: string };
    storage: DoStorage;
  }

  export class WorkerEntrypoint<Env = unknown> {
    protected ctx: unknown;
    protected env: Env;
    constructor(ctx: unknown, env: Env);
  }

  export class DurableObject<Env = unknown> {
    protected ctx: DoState;
    protected env: Env;
    constructor(ctx: DoState, env: Env);
  }
}
