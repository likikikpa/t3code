import { CommandId, MessageId, type OrchestrationV2Command } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;
const AGY_FAST_WAKE_SETTLE_MS = 150;

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const isAgyAccountSwitch = thread.lastErrorCode === "agy_account_switched";
  const effectiveAutoResume = autoResume || isAgyAccountSwitch;
  const effectiveSnooze = snooze && !isAgyAccountSwitch;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!effectiveAutoResume && (!effectiveSnooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume: effectiveAutoResume,
        snooze: effectiveSnooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const isAgyAccountSwitchedEvent = (event: OrchestrationV2DomainEvent) =>
  event.type === "turn-item.updated" &&
  event.payload.type === "error" &&
  event.payload.failure?.code === "agy_account_switched";

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scope = yield* Effect.scope;
  const due = DueHint.make();
  const sweepPermit = yield* Semaphore.make(1);
  let fastWakeAtMs = Infinity;
  let fastWakeFiber: Fiber.Fiber<void, never> | null = null;

  const scheduleFastWake = Effect.fn("UsageLimitRecoveryWorker.scheduleFastWake")(function* (
    delayMs: number,
  ): Effect.fn.Return<void> {
    const now = yield* DateTime.now;
    const boundedDelayMs = Math.max(AGY_FAST_WAKE_SETTLE_MS, Math.min(30_000, delayMs));
    const targetAtMs = DateTime.toEpochMillis(now) + boundedDelayMs;
    if (fastWakeFiber !== null && fastWakeAtMs <= targetAtMs) {
      return;
    }
    const previous = fastWakeFiber;
    fastWakeAtMs = targetAtMs;
    if (previous !== null) {
      yield* Fiber.interrupt(previous).pipe(Effect.ignore);
    }
    const fiber = yield* Effect.sleep(Duration.millis(boundedDelayMs)).pipe(
      Effect.andThen(
        Effect.sync(() => {
          fastWakeAtMs = Infinity;
          fastWakeFiber = null;
        }),
      ),
      Effect.andThen(due.invalidate),
      Effect.andThen(sweep().pipe(Effect.ignoreCause({ log: true }))),
      Effect.forkIn(scope),
    );
    fastWakeFiber = fiber;
  });

  const sweep = Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(
    function* (): Effect.fn.Return<void> {
      return yield* sweepPermit.withPermits(1)(
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const nowMs = DateTime.toEpochMillis(now);
          if (yield* due.isIdle(nowMs)) return;
          const readVersion = yield* due.version;
          const preferences = yield* settings.getSettings;
          const candidates = yield* projections.getLimitRecoveryCandidates({
            now,
            autoResume: preferences.autoResumeLimitedThreads,
            snooze: preferences.snoozeLimitedThreads,
          });
          let acted = false;
          let soonestAgyResumeMs: number | null = null;
          for (const thread of candidates) {
            const command = limitRecoveryCommand(
              thread,
              preferences.autoResumeLimitedThreads,
              nowMs,
              preferences.snoozeLimitedThreads,
            );
            if (command === null) continue;
            acted = true;
            yield* Effect.gen(function* () {
              if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
                yield* orchestrator.autoArmLimitRecovery({
                  commandId: command.commandId,
                  threadId: command.threadId,
                  limitRecovery: command.limitRecovery,
                });
                if (thread.lastErrorCode === "agy_account_switched") {
                  const resetMs = Date.parse(command.limitRecovery.resetAt);
                  if (Number.isFinite(resetMs)) {
                    soonestAgyResumeMs =
                      soonestAgyResumeMs === null ? resetMs : Math.min(soonestAgyResumeMs, resetMs);
                  }
                }
              } else {
                yield* threads.dispatch(command);
              }
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
                  threadId: thread.id,
                  cause,
                }),
              ),
            );
          }
          if (soonestAgyResumeMs !== null) {
            const afterNowMs = DateTime.toEpochMillis(yield* DateTime.now);
            const delayMs = Math.max(
              AGY_FAST_WAKE_SETTLE_MS,
              soonestAgyResumeMs - afterNowMs + AGY_FAST_WAKE_SETTLE_MS,
            );
            yield* scheduleFastWake(delayMs);
          }
          // A sweep that acted, or failed to, re-checks on the next tick.
          if (acted) return;
          const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
          yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.limit-recovery.sweep-failed", { cause }),
          ),
        ),
      );
    },
  );

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      !affectsLimitRecovery(event)
        ? Effect.void
        : due.invalidate.pipe(
            Effect.andThen(
              isAgyAccountSwitchedEvent(event)
                ? scheduleFastWake(AGY_FAST_WAKE_SETTLE_MS)
                : Effect.void,
            ),
          ),
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return sweep;
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
