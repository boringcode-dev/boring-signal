// Step plan for the maintenance Workflow. Kept free of `cloudflare:workers`
// imports so vitest can exercise the ordering and summary in Node;
// maintenanceWorkflow.ts adapts this to the WorkflowEntrypoint runtime.
//
// The Workflow runs once per completed cron refresh run. The prune step is
// present only on the Sunday 16:00 UTC tick; backfill and digest run every
// hour (the backfill is one indexed D1 query when nothing is missing, and the
// digest itself no-ops when the stored briefing already covers the window).
// Workflows bills per step, so the plan stays at 2-3 steps per run.

export interface MaintenanceWorkflowParams {
  /** Epoch milliseconds of the cron tick that produced this run. */
  runId: number;
  /** True only for the weekly prune window. */
  prune: boolean;
}

export interface MaintenanceSummary {
  runId: number;
  pruned: number | null;
  embedded: number;
  digest: string;
}

export interface MaintenanceStepConfig {
  retries?: {
    limit: number;
    delay: `${number} ${string}` | number;
    backoff?: "constant" | "linear" | "exponential";
  };
}

/** Structural subset of WorkflowStep used here. */
export interface MaintenanceStepRunner {
  do<T>(
    name: string,
    config: MaintenanceStepConfig,
    callback: () => Promise<T>,
  ): Promise<T>;
}

export interface MaintenanceDeps {
  prune: () => Promise<number>;
  backfill: () => Promise<{ attempted: number; embedded: number }>;
  digest: () => Promise<string>;
}

export const PRUNE_STEP = "prune old items";
export const BACKFILL_STEP = "backfill missing embeddings";
export const DIGEST_STEP = "generate digest";

export async function runMaintenanceSteps(
  step: MaintenanceStepRunner,
  params: MaintenanceWorkflowParams,
  deps: MaintenanceDeps,
): Promise<MaintenanceSummary> {
  const summary: MaintenanceSummary = {
    runId: params.runId,
    pruned: null,
    embedded: 0,
    digest: "skipped",
  };

  if (params.prune) {
    summary.pruned = await step.do(
      PRUNE_STEP,
      { retries: { limit: 2, delay: "30 seconds", backoff: "exponential" } },
      deps.prune,
    );
  }

  const backfill = await step.do(
    BACKFILL_STEP,
    { retries: { limit: 2, delay: "15 seconds", backoff: "exponential" } },
    deps.backfill,
  );
  summary.embedded = backfill.embedded;

  summary.digest = await step.do(
    DIGEST_STEP,
    { retries: { limit: 1, delay: "30 seconds", backoff: "linear" } },
    deps.digest,
  );

  console.log(
    JSON.stringify({ event: "maintenance_workflow_complete", ...summary }),
  );
  return summary;
}
