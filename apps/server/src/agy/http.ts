// Executes the local `agy` CLI (`agy t3 ...`) to expose quota limits, account switching,
// and step-by-step account drain controls to T3 Code.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ProviderDriverKind,
  ProviderInstanceId,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ServerSettings from "../serverSettings.ts";

const NO_STORE = { "cache-control": "no-store" } as const;
const AGY_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("agy-harness");
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");

class AgyCommandError extends Schema.TaggedError<
  AgyCommandError,
  { readonly brand: unique symbol }
>()("AgyCommandError", {
  message: Schema.String,
}) {}

function resolveAgyBinary(): string | null {
  const envBin = process.env.AGY_BIN?.trim();
  const candidates = [
    ...(envBin ? [envBin] : []),
    NodePath.join(NodeOS.homedir(), ".local", "bin", "agy"),
    NodePath.join(NodeOS.homedir(), "agy-harness", "agy"),
    "/usr/local/bin/agy",
  ];
  for (const candidate of candidates) {
    try {
      if (NodeFS.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function runAgyT3Command(
  args: ReadonlyArray<string>,
  timeoutMs = 30_000,
): Effect.Effect<Record<string, unknown>, AgyCommandError> {
  return Effect.callback<Record<string, unknown>, AgyCommandError>((resume) => {
    const bin = resolveAgyBinary() ?? "agy";
    const child = NodeChildProcess.execFile(
      bin,
      ["--no-color", "t3", ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || stdout || error.message).trim();
          resume(
            Effect.fail(
              new AgyCommandError({
                message:
                  detail || `Failed to run ${bin} t3 ${args.join(" ")} (is agy-harness installed?)`,
              }),
            ),
          );
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as Record<string, unknown>;
          resume(Effect.succeed(parsed));
        } catch (parseErr) {
          resume(
            Effect.fail(
              new AgyCommandError({
                message: `Invalid JSON from agy t3 ${args[0] ?? ""}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
              }),
            ),
          );
        }
      },
    );
    return Effect.sync(() => {
      child.kill("SIGTERM");
    });
  });
}

const authenticateAgyRoute = Effect.fn("agy.authenticate")(function* (scope: AuthEnvironmentScope) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(scope)) {
    return yield* failEnvironmentScopeRequired(scope);
  }
});

const enrichWithProviderState = Effect.fn("agy.enrichWithProviderState")(function* (
  payload: Record<string, unknown>,
) {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
  const instance = settings?.providerInstances[AGY_PROVIDER_INSTANCE_ID];
  const providerRegistered = Boolean(
    instance && instance.driver === ACP_REGISTRY_DRIVER && instance.enabled !== false,
  );
  return {
    ...payload,
    provider_registered: providerRegistered,
    provider_instance_id: AGY_PROVIDER_INSTANCE_ID,
  };
});

const jsonOk = (body: unknown) => HttpServerResponse.json(body, { status: 200, headers: NO_STORE });

const jsonError = (error: unknown, fallbackStatus = 502) => {
  const tag =
    typeof error === "object" && error !== null && "_tag" in error
      ? String((error as { readonly _tag?: unknown })._tag)
      : "";
  const status =
    tag === "EnvironmentAuthInvalidError"
      ? 401
      : tag === "EnvironmentScopeRequiredError"
        ? 403
        : tag === "EnvironmentInternalError"
          ? 500
          : fallbackStatus;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
        ? String((error as { readonly message?: unknown }).message)
        : typeof error === "object" && error !== null && "reason" in error
          ? String((error as { readonly reason?: unknown }).reason)
          : String(error);
  return HttpServerResponse.json({ error: message }, { status, headers: NO_STORE });
};

const statusRoute = HttpRouter.add(
  "GET",
  "/api/agy/status",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationReadScope);
    const data = yield* runAgyT3Command(["status"], 15_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const limitsRoute = HttpRouter.add(
  "GET",
  "/api/agy/limits",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationReadScope);
    const data = yield* runAgyT3Command(["limits"], 45_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const switchRoute = HttpRouter.add(
  "POST",
  "/api/agy/switch",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
      string,
      unknown
    >;
    const profile = typeof rawBody.profile === "string" ? rawBody.profile.trim() : "";
    if (!profile) {
      return yield* HttpServerResponse.json(
        { error: "Missing profile name" },
        { status: 400, headers: NO_STORE },
      );
    }
    const family =
      typeof rawBody.family === "string" &&
      ["all", "gemini", "claude", "gpt"].includes(rawBody.family)
        ? rawBody.family
        : "all";
    const cliArgs = ["switch", profile, "--family", family];
    if (rawBody.studio === true) {
      cliArgs.push("--studio");
    }
    const data = yield* runAgyT3Command(cliArgs, 20_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const drainRoute = HttpRouter.add(
  "POST",
  "/api/agy/drain",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
      string,
      unknown
    >;
    const cliArgs = ["drain"];
    if (typeof rawBody.enabled === "boolean") {
      cliArgs.push("--enabled", rawBody.enabled ? "true" : "false");
    }
    if (typeof rawBody.cutoff === "number" && Number.isFinite(rawBody.cutoff)) {
      cliArgs.push("--cutoff", String(Math.max(0, Math.min(95, Math.round(rawBody.cutoff)))));
    }
    if (Array.isArray(rawBody.order) && rawBody.order.length > 0) {
      const provider = rawBody.provider === "codex" ? "codex" : "google";
      const orderList = rawBody.order
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter((item) => item.length > 0);
      if (orderList.length > 0) {
        cliArgs.push("--provider", provider, "--order", orderList.join(","));
      }
    }
    if (rawBody.resetCooldowns === true) {
      cliArgs.push("--reset-cooldowns");
      if (
        typeof rawBody.family === "string" &&
        ["gemini", "claude", "gpt"].includes(rawBody.family)
      ) {
        cliArgs.push("--family", rawBody.family);
      }
    }
    const data = yield* runAgyT3Command(cliArgs, 15_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const ensureProviderRoute = HttpRouter.add(
  "POST",
  "/api/agy/provider/ensure",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const statusData = yield* runAgyT3Command(["status"], 15_000);
    const resolvedBin =
      (typeof statusData.agy_bin === "string" && statusData.agy_bin.trim()) ||
      resolveAgyBinary() ||
      "agy";

    yield* settingsService.updateProviderInstance({
      operation: "upsert",
      instanceId: AGY_PROVIDER_INSTANCE_ID,
      instance: {
        driver: ACP_REGISTRY_DRIVER,
        displayName: "AGY Harness",
        enabled: true,
        config: {
          source: "local",
          commandPath: resolvedBin,
          commandArgs: ["acp-bridge"],
        },
      },
    });

    const enriched = yield* enrichWithProviderState(statusData);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

export const layer = Layer.mergeAll(
  statusRoute,
  limitsRoute,
  switchRoute,
  drainRoute,
  ensureProviderRoute,
);
