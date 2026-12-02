// Minimal stand-in for workerd's `cloudflare:workers` module so Node-based
// tests can import the Worker entrypoint. Only the class the maintenance
// Workflow extends is needed at import time; the runtime behavior under test
// lives in plain modules.
export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
  constructor(
    protected readonly ctx: unknown,
    protected readonly env: Env,
  ) {
    void ctx;
    void env;
  }
}

export class WorkerEntrypoint {}
export class DurableObject {}
