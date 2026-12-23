import { expect, it, vi } from "vitest";
import {
  createCronRegressionState,
  createDueIsolatedJob,
} from "../../../test/helpers/cron/service-regression-fixtures.js";
import { setRuntimeConfigSnapshot } from "../../config/runtime-snapshot.js";
import { setOpenClawIdMemberAccountLookup } from "../../gateway/openclaw-id/tunnel-principal.js";
import { linkUserChannelIdentity } from "../../state/user-channel-identities.js";
import { ensureOpenClawIdUserProfile } from "../../state/user-profile-openclaw-id.worker.js";
import { withOpenClawTestState } from "../../test-utils/openclaw-test-state.js";
import { admitScheduledOccurrence } from "../execution-context-admission.js";
import { loadCronStore, saveCronStore } from "../store.js";
import type { CronStoredJob } from "../types.js";
import { stop } from "./ops-lifecycle.js";
import { update } from "./ops-mutations.js";
import { list, writeScratch } from "./ops-read.js";
import { run } from "./ops-run.js";

it.each(["agentTurn", "command", "empty scratch"] as const)(
  "pauses a removed person's %s automation without deleting it",
  (kind) =>
    withOpenClawTestState({ scenario: "minimal" }, async (fixture) => {
      const cfg = {
        channels: { telegram: { enabled: true } },
        gateway: { openclawId: { enabled: true } },
      };
      setRuntimeConfigSnapshot(cfg);
      const { id: ownerProfileId } = ensureOpenClawIdUserProfile(
        { accountId: "acct", email: "person@id.example.test" },
        {},
      );
      const now = Date.now();
      const storePath = fixture.statePath("cron", "jobs.json");
      const job: CronStoredJob = {
        ...createDueIsolatedJob({ id: "owned", nowMs: now - 2000, nextRunAtMs: now - 1000 }),
        schedule: { kind: "every", everyMs: 60_000 },
        ownerProfileId,
        ...(kind === "command" ? { payload: { kind, argv: ["echo", "synthetic"] } } : {}),
      };
      const runs = kind === "empty scratch" ? 0 : 1;
      if (job.payload.kind === "agentTurn" && kind === "empty scratch") {
        job.payload.skipIfScratchEmpty = true;
      }
      const runner = vi.fn(async () => ({ status: "ok" as const }));
      const state = createCronRegressionState({
        storePath,
        nowMs: () => now,
        defaultAgentId: "main",
        isAgentAvailable: () => true,
        runIsolatedAgentJob: runner,
        runCommandJob: runner,
        admitScheduledOccurrence: ({ job: stored }) =>
          admitScheduledOccurrence({ cfg, job: stored, agentId: "main", trigger: "cron" }),
      });
      await saveCronStore(storePath, { version: 1, jobs: [job] });
      await list(state);
      if (kind === "empty scratch") {
        await writeScratch(state, job.id, { content: "" });
      }
      const attempt = async () => {
        runner.mockClear();
        await run(state, job.id, "force");
        const saved = (await loadCronStore(storePath)).jobs[0];
        return { runs: runner.mock.calls.length, enabled: saved?.enabled, saved };
      };
      try {
        // OpenClaw ID is still starting, so membership is unknown rather than ended.
        expect(await attempt()).toMatchObject({ runs: 0, enabled: true });
        setOpenClawIdMemberAccountLookup((account) => account === "acct");
        expect(await attempt()).toMatchObject({ runs, enabled: true });
        setOpenClawIdMemberAccountLookup(() => false);
        const removed = await attempt();
        expect(removed).toMatchObject({ runs: 0, enabled: false });
        expect(removed.saved?.state.nextRunAtMs).toBeUndefined();
        expect(removed.saved?.state.lastError).toContain(
          "owner's access to this Gateway has ended",
        );

        linkUserChannelIdentity(ownerProfileId, {
          channelId: "telegram",
          accountId: "default",
          senderId: "42",
        });
        await update(state, job.id, { enabled: true });
        expect(await attempt()).toMatchObject({ runs, enabled: true });
      } finally {
        setOpenClawIdMemberAccountLookup(undefined);
        stop(state);
        await state.op;
      }
    }),
);

it("keeps a removed person's one-time automation ready to run once access returns", () =>
  withOpenClawTestState({ scenario: "minimal" }, async (fixture) => {
    const cfg = { gateway: { openclawId: { enabled: true } } };
    setRuntimeConfigSnapshot(cfg);
    const { id: ownerProfileId } = ensureOpenClawIdUserProfile(
      { accountId: "acct", email: "person@id.example.test" },
      {},
    );
    const now = Date.now();
    const storePath = fixture.statePath("cron", "jobs.json");
    const runner = vi.fn(async () => ({ status: "ok" as const }));
    const state = createCronRegressionState({
      storePath,
      nowMs: () => now,
      defaultAgentId: "main",
      isAgentAvailable: () => true,
      runIsolatedAgentJob: runner,
      admitScheduledOccurrence: ({ job }) =>
        admitScheduledOccurrence({ cfg, job, agentId: "main", trigger: "cron" }),
    });
    const job: CronStoredJob = {
      ...createDueIsolatedJob({ id: "once", nowMs: now - 2000, nextRunAtMs: now - 1000 }),
      schedule: { kind: "at", at: new Date(now - 1000).toISOString() },
      deleteAfterRun: true,
      ownerProfileId,
    };
    await saveCronStore(storePath, { version: 1, jobs: [job] });
    await list(state);
    setOpenClawIdMemberAccountLookup(() => false);
    try {
      await run(state, job.id, "due");
      expect((await loadCronStore(storePath)).jobs[0]).toMatchObject({ enabled: false });
      expect(runner).not.toHaveBeenCalled();

      setOpenClawIdMemberAccountLookup((account) => account === "acct");
      await update(state, job.id, { enabled: true });
      await run(state, job.id, "due");
      expect(runner).toHaveBeenCalledOnce();
    } finally {
      setOpenClawIdMemberAccountLookup(undefined);
      stop(state);
      await state.op;
    }
  }));
