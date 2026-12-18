import { assert, describe, it } from "@effect/vitest";
import { RunId, ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("auto-arms agy_account_switched without snoozing even when global autoResume is false", () => {
    const failedAt = DateTime.makeUnsafe(nowMs - 500);
    const resetAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 2_000));
    const thread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      ...failedThread(500, -2_000),
      latestRunCompletedAt: failedAt,
      updatedAt: failedAt,
      usageLimitResetAt: resetAt,
      lastErrorCode: "agy_account_switched",
    };
    const arm = limitRecoveryCommand(thread, false, nowMs, true);
    assert.equal(arm?.type, "thread.metadata.update");
    if (arm?.type === "thread.metadata.update") {
      assert.deepEqual(arm.limitRecovery, {
        runId: thread.latestRunId!,
        resetAt,
        autoResume: true,
        snooze: false,
      });
    }

    const armedThread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      ...thread,
      limitRecovery: {
        runId: thread.latestRunId!,
        resetAt,
        autoResume: true,
      },
    };
    const resume = limitRecoveryCommand(armedThread, false, nowMs + 2_500, true);
    assert.equal(resume?.type, "message.dispatch");
  });

  it.effect(
    "wakes fast for agy_account_switched to arm and resume near resetAt instead of waiting 10s",
    () =>
      Effect.gen(function* () {
        const startMs = Date.parse("2026-07-01T09:00:00.000Z");
        yield* TestClock.setTime(startMs);
        const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
        const dispatched = yield* Queue.unbounded<{
          readonly atMs: number;
          readonly text: string;
        }>();
        let armed = false;
        let activeCandidate: ProjectionStore.ProjectionLimitRecoveryCandidate | null = null;

        const layer = UsageLimitRecoveryWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Scheduler.layer,
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getLimitRecoveryCandidates: () =>
                  Effect.succeed(activeCandidate ? [activeCandidate] : []),
                getLimitRecoveryWakeAt: () => Effect.succeed(null),
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                dispatch: (command) =>
                  Clock.currentTimeMillis.pipe(
                    Effect.flatMap((atMs) =>
                      command.type === "message.dispatch"
                        ? Queue.offer(dispatched, {
                            atMs: atMs - startMs,
                            text: command.text,
                          }).pipe(
                            Effect.tap(() =>
                              Effect.sync(() => {
                                activeCandidate = null;
                              }),
                            ),
                          )
                        : Effect.void,
                    ),
                    Effect.as({} as never),
                  ),
              }),
              Layer.mock(Orchestrator.OrchestratorV2)({
                streamDomainEvents: Stream.fromQueue(events),
                autoArmLimitRecovery: (input) =>
                  Effect.sync(() => {
                    armed = true;
                    if (activeCandidate) {
                      activeCandidate = {
                        ...activeCandidate,
                        limitRecovery: {
                          runId: input.limitRecovery.runId,
                          resetAt: input.limitRecovery.resetAt,
                          autoResume: input.limitRecovery.autoResume ?? false,
                        },
                      };
                    }
                  }),
              }),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed({
                  autoResumeLimitedThreads: false,
                  snoozeLimitedThreads: false,
                } as never),
                streamChanges: Stream.never,
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          // Initial startup sweep runs at t=0 and goes idle.
          yield* TestClock.adjust("1 second");
          const failedAt = DateTime.makeUnsafe(startMs + 1_000);
          const resetAt = DateTime.formatIso(DateTime.makeUnsafe(startMs + 3_000));
          activeCandidate = {
            id: ThreadId.make("thread:agy-switched"),
            status: "failed",
            lastErrorClass: "usage_limit",
            lastErrorCode: "agy_account_switched",
            usageLimitResetAt: resetAt,
            latestRunId: RunId.make("run:agy-switched"),
            latestRunCompletedAt: failedAt,
            updatedAt: failedAt,
            archivedAt: null,
            settledOverride: null,
            pendingRuntimeRequest: null,
            limitRecovery: null,
            snoozedUntil: null,
          };
          yield* Queue.offer(events, {
            type: "turn-item.updated",
            payload: {
              type: "error",
              failure: {
                class: "usage_limit",
                code: "agy_account_switched",
                message: "Switched to acc2.",
                resetAt,
              },
            },
          } as never);

          // Advance 2.5 seconds (well before the 5s Scheduler tick!): fast wakeups arm & resume!
          yield* TestClock.adjust("2500 millis");
          assert.isTrue(armed);
          const resume = yield* Queue.take(dispatched);
          assert.equal(resume.text, "Continue where you left off.");
          assert.isBelow(resume.atMs, 3_500);
        }).pipe(Effect.provide(layer));
      }),
  );
});
