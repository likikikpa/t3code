// Triggers automatic AGY Harness account failover when native Codex hits rate limits
// or drops to/below the configured rollover cutoff, so `~/.codex/auth.json` advances
// to the next healthy ChatGPT account and Codex can recycle onto it.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { buildAgyCommandInvocation, resolveAgyBinary } from "./command.ts";

export interface AgyFailoverResult {
  readonly switched: boolean;
  readonly previousProfile: string | null;
  readonly nextProfile: string | null;
  readonly nextEmail: string | null;
  readonly codexSynced: boolean;
  readonly reason: string;
}

export interface TriggerAgyCodexFailoverInput {
  readonly reason: string;
  readonly remainingPct?: number;
  readonly resetAt?: string | null;
  readonly force?: boolean;
  readonly sessionAccountId?: string | null;
}

const FAILOVER_DEDUP_WINDOW_MS = 5_000;
const FAILOVER_TIMEOUT_MS = 20_000;

const failoverGate = Semaphore.makeUnsafe(1);
let lastSwitchAtMs = -Infinity;
let lastSwitchSessionAccountId: string | null = null;
let lastSwitchResult: AgyFailoverResult | null = null;

function makeNoopResult(reason: string): AgyFailoverResult {
  return {
    switched: false,
    previousProfile: null,
    nextProfile: null,
    nextEmail: null,
    codexSynced: false,
    reason,
  };
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseAgyFailoverOutput(raw: unknown): AgyFailoverResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return makeNoopResult("invalid_response");
  }
  const record = raw as Record<string, unknown>;
  return {
    switched: record.switched === true,
    previousProfile: asNullableString(record.previous_profile),
    nextProfile: asNullableString(record.next_profile),
    nextEmail: asNullableString(record.next_email),
    codexSynced: record.codex_synced === true,
    reason:
      asNullableString(record.reason) ?? (record.switched === true ? "switched" : "unchanged"),
  };
}

function runFailoverCli(
  bin: string,
  args: ReadonlyArray<string>,
): Effect.Effect<AgyFailoverResult> {
  return Effect.callback<AgyFailoverResult>((resume) => {
    const invocation = buildAgyCommandInvocation({ bin, args });
    const platform = HostProcess.Platform.defaultValue();
    const child = NodeChildProcess.execFile(
      invocation.command,
      [...invocation.args],
      {
        timeout: FAILOVER_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
          PYTHONUTF8: "1",
        },
      },
      (error, stdout) => {
        if (error) {
          resume(Effect.succeed(makeNoopResult("cli_error")));
          return;
        }
        try {
          const parsed: unknown = JSON.parse(stdout);
          resume(Effect.succeed(parseAgyFailoverOutput(parsed)));
        } catch {
          resume(Effect.succeed(makeNoopResult("invalid_json")));
        }
      },
    );
    return Effect.sync(() => {
      try {
        if (platform === "win32") {
          child.kill();
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        // ignore
      }
    });
  });
}

export const triggerAgyCodexFailover = Effect.fn("agy.triggerCodexFailover")(function* (
  input: TriggerAgyCodexFailoverInput,
): Effect.fn.Return<AgyFailoverResult> {
  const bin = resolveAgyBinary();
  if (bin === null) {
    return makeNoopResult("agy_not_installed");
  }

  return yield* failoverGate.withPermits(1)(
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const incomingAccountId = asNullableString(input.sessionAccountId);
      const sameExhaustedAccount =
        incomingAccountId !== null &&
        lastSwitchSessionAccountId !== null &&
        incomingAccountId === lastSwitchSessionAccountId;
      const dedupNonForced =
        input.force !== true && incomingAccountId === null && lastSwitchSessionAccountId === null;
      if (
        lastSwitchResult !== null &&
        nowMs - lastSwitchAtMs < FAILOVER_DEDUP_WINDOW_MS &&
        (sameExhaustedAccount || dedupNonForced)
      ) {
        return lastSwitchResult;
      }

      const cliArgs: string[] = [
        "--no-color",
        "t3",
        "failover",
        "--family",
        "gpt",
        "--reason",
        input.reason.slice(0, 120) || "usage_limit",
      ];
      if (incomingAccountId !== null) {
        cliArgs.push("--account-id", incomingAccountId);
      }
      if (typeof input.remainingPct === "number" && Number.isFinite(input.remainingPct)) {
        cliArgs.push("--remaining-pct", String(Math.max(0, Math.min(100, input.remainingPct))));
      }
      if (typeof input.resetAt === "string" && input.resetAt.trim().length > 0) {
        cliArgs.push("--reset-at", input.resetAt.trim());
      }
      if (input.force === true) {
        cliArgs.push("--force");
      }

      const result = yield* runFailoverCli(bin, cliArgs);
      if (result.switched) {
        lastSwitchAtMs = yield* Clock.currentTimeMillis;
        lastSwitchSessionAccountId = incomingAccountId;
        lastSwitchResult = result;
      }
      return result;
    }),
  );
});
