/**
 * Minimal Vitest stub for the `cloudflare:workers` module so the worker module can be
 * imported in Node tests. Only routes that do not execute a workflow are exercised.
 */
export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
  env: Env;
  ctx: unknown;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
