// Cloudflare Workflow for post-refresh maintenance. The Queue consumer starts
// one instance per completed cron run (id = maintenance-<runId>), so prune,
// re-embed backfill, and digest generation run after that run's refreshes
// instead of racing them. The prune step is only present on the weekly
// window; the backfill is small every hour, and the digest step no-ops until
// the 12-hour briefing window has elapsed. Each step keeps its own
// retry/backoff and shows up individually in the Workflow's instance history
// (`cf workflows instances get <instance-id> --workflow-name
// boring-signal-maintenance`).

import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { build } from "../../../core/sources/index.ts";
import { loadConfig } from "./config.ts";
import { generateDigestForCurrentState } from "./digestGenerator.ts";
import { backfillMissingEmbeddings } from "./embeddingBackfill.ts";
import { CloudflareEmbedder } from "./embedder.ts";
import type { Env } from "./env.d.ts";
import {
  runMaintenanceSteps,
  type MaintenanceWorkflowParams,
} from "./maintenanceSteps.ts";
import { D1Repository } from "./repository.ts";

export class MaintenanceWorkflow extends WorkflowEntrypoint<
  Env,
  MaintenanceWorkflowParams
> {
  async run(
    event: WorkflowEvent<MaintenanceWorkflowParams>,
    step: WorkflowStep,
  ): Promise<unknown> {
    const repo = new D1Repository(this.env.DB);
    const sourceKeys = build().map((source) => source.key());
    const { maxItemsPerSource } = loadConfig(this.env);

    return runMaintenanceSteps(
      step,
      event.payload,
      {
        prune: () => repo.pruneOldItems(maxItemsPerSource),
        backfill: () =>
          backfillMissingEmbeddings(repo, new CloudflareEmbedder(this.env.AI)),
        digest: () =>
          generateDigestForCurrentState(this.env, repo, sourceKeys),
      },
    );
  }
}
