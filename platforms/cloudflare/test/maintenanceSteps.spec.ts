// Step ordering and summary for the maintenance Workflow. A fake step runner
// records each step.do call so the plan can be verified without the
// cloudflare:workers runtime.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BACKFILL_STEP,
  DIGEST_STEP,
  PRUNE_STEP,
  runMaintenanceSteps,
  type MaintenanceDeps,
  type MaintenanceStepConfig,
  type MaintenanceStepRunner,
} from "../src/maintenanceSteps.ts";

interface RecordedStep {
  name: string;
  config: MaintenanceStepConfig;
}

function recordingStep(
  steps: RecordedStep[],
  hooks: Partial<Record<string, () => Promise<unknown>>> = {},
): MaintenanceStepRunner {
  return {
    async do<T>(
      name: string,
      config: MaintenanceStepConfig,
      callback: () => Promise<T>,
    ): Promise<T> {
      steps.push({ name, config });
      const hook = hooks[name];
      if (hook) await hook();
      return callback();
    },
  };
}

function deps(overrides: Partial<MaintenanceDeps> = {}): MaintenanceDeps {
  return {
    prune: async () => 7,
    backfill: async () => ({ attempted: 4, embedded: 3 }),
    digest: async () => "generated",
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runMaintenanceSteps", () => {
  it("runs the weekly plan in order and returns a summary", async () => {
    const steps: RecordedStep[] = [];
    const summary = await runMaintenanceSteps(
      recordingStep(steps),
      { runId: 1_800_000_000_000, prune: true },
      deps(),
    );

    expect(steps.map((step) => step.name)).toEqual([
      PRUNE_STEP,
      BACKFILL_STEP,
      DIGEST_STEP,
    ]);
    expect(summary).toEqual({
      runId: 1_800_000_000_000,
      pruned: 7,
      embedded: 3,
      digest: "generated",
    });
    expect(steps[0]!.config.retries?.limit).toBe(2);
    expect(steps[2]!.config.retries?.limit).toBe(1);
  });

  it("skips the prune step on a non-weekly run", async () => {
    const steps: RecordedStep[] = [];
    const summary = await runMaintenanceSteps(
      recordingStep(steps),
      { runId: 1_800_000_000_000, prune: false },
      deps({ backfill: async () => ({ attempted: 0, embedded: 0 }) }),
    );

    expect(steps.map((step) => step.name)).toEqual([
      BACKFILL_STEP,
      DIGEST_STEP,
    ]);
    expect(summary.pruned).toBeNull();
    expect(summary.embedded).toBe(0);
  });

  it("stops the plan when an earlier step exhausts its retries", async () => {
    const steps: RecordedStep[] = [];
    const backfill = vi.fn(deps().backfill);
    const digest = vi.fn(deps().digest);

    await expect(
      runMaintenanceSteps(
        recordingStep(steps, {
          [PRUNE_STEP]: async () => {
            throw new Error("D1 unavailable");
          },
        }),
        { runId: 1, prune: true },
        deps({ backfill, digest }),
      ),
    ).rejects.toThrow("D1 unavailable");

    expect(steps.map((step) => step.name)).toEqual([PRUNE_STEP]);
    expect(backfill).not.toHaveBeenCalled();
    expect(digest).not.toHaveBeenCalled();
  });

  it("logs a final summary event", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runMaintenanceSteps(
      recordingStep([]),
      { runId: 42, prune: false },
      deps({ digest: async () => "up_to_date" }),
    );

    const payload = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as {
      event: string;
      runId: number;
      digest: string;
    };
    expect(payload).toMatchObject({
      event: "maintenance_workflow_complete",
      runId: 42,
      digest: "up_to_date",
    });
  });
});
