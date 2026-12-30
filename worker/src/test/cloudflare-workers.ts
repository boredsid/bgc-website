// Tests only: vitest runs in Node, which has no `cloudflare:workers`.
export class DurableObject<Env = unknown> {
  constructor(protected ctx: DurableObjectState, protected env: Env) {}
}
