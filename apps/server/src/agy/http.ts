// Executes the local `agy` CLI (`agy t3 ...`) to expose quota limits, account switching,
// and step-by-step account drain controls to T3 Code.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";

import {
  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ProviderDriverKind,
  ProviderInstanceId,
  UsageDay,
  type AuthEnvironmentScope,
  type UsageBucket,
  type UsageSummary,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { enumerateDays } from "@t3tools/shared/usageFormat";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageService from "../usage/UsageService.ts";

import { buildAgyCommandInvocation, resolveAgyBinary } from "./command.ts";

export {
  buildAgyCommandInvocation,
  resolveAgyBinary,
  type ResolvedAgyInvocation,
} from "./command.ts";

const NO_STORE = { "cache-control": "no-store" } as const;
const AGY_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("agy-harness");
const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");

class AgyCommandError extends Schema.TaggedError<
  AgyCommandError,
  { readonly brand: unique symbol }
>()("AgyCommandError", {
  message: Schema.String,
}) {}

function terminateChildProcess(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  try {
    if (platform === "win32") {
      child.kill();
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // ignore
  }
}

function runAgyT3Command(
  args: ReadonlyArray<string>,
  timeoutMs = 30_000,
): Effect.Effect<Record<string, unknown>, AgyCommandError> {
  return Effect.callback<Record<string, unknown>, AgyCommandError>((resume) => {
    const bin = resolveAgyBinary() ?? "agy";
    const invocation = buildAgyCommandInvocation({
      bin,
      args: ["--no-color", "t3", ...args],
    });
    const child = NodeChildProcess.execFile(
      invocation.command,
      [...invocation.args],
      {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
          PYTHONUTF8: "1",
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
      terminateChildProcess(child);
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
      const provider =
        typeof rawBody.provider === "string" &&
        ["google", "codex", "gemini", "claude", "gpt"].includes(rawBody.provider)
          ? rawBody.provider
          : "google";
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
    const agyPython =
      typeof statusData.agy_python === "string" && statusData.agy_python.trim()
        ? statusData.agy_python.trim()
        : undefined;
    const invocation = buildAgyCommandInvocation({
      bin: resolvedBin,
      args: ["acp-bridge"],
      env: agyPython ? { ...process.env, AGY_PYTHON: agyPython } : process.env,
    });

    yield* settingsService.updateProviderInstance({
      operation: "upsert",
      instanceId: AGY_PROVIDER_INSTANCE_ID,
      instance: {
        driver: ACP_REGISTRY_DRIVER,
        displayName: "AGY Harness",
        enabled: true,
        config: {
          source: "local",
          commandPath: invocation.command,
          commandArgs: [...invocation.args],
        },
      },
    });

    const enriched = yield* enrichWithProviderState(statusData);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

export interface GraphNativeSubagentEntry {
  readonly id: string;
  readonly parentThreadId: string;
  readonly title: string;
  readonly role: string;
  readonly typeName: string | null;
  readonly model: string | null;
  readonly status: string;
  readonly promptPreview: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
  readonly source: "projection" | "tool_call";
}

interface ProjectedSubagentSqlRow {
  readonly subagent_id: string;
  readonly thread_id: string;
  readonly status: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly updated_at: string;
  readonly payload_json: string;
}

interface DynamicToolSubagentSqlRow {
  readonly turn_item_id: string;
  readonly thread_id: string;
  readonly run_id?: string | null;
  readonly run_status?: string | null;
  readonly status: string;
  readonly updated_at: string;
  readonly payload_json: string;
}

const ACTIVE_SUBAGENT_STATUSES = new Set([
  "running",
  "starting",
  "preparing",
  "waiting",
  "queued",
  "inProgress",
  "working",
  "active",
]);

const TERMINAL_TOOL_FAILURE_STATUSES = new Set([
  "failed",
  "cancelled",
  "canceled",
  "interrupted",
  "error",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncatePreview(value: string | null, maxLen = 180): string | null {
  if (!value) return null;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.length <= maxLen ? collapsed : `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function normalizeSubagentModel(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "inherit") return null;
  return trimmed;
}

function isNativeSubagentTool(title: string | null, toolName: string | null): boolean {
  const hay = `${title ?? ""} ${toolName ?? ""}`.toLowerCase();
  return (
    hay.includes("invoke_subagent") ||
    hay.includes("start_subagent") ||
    hay.includes("spawn_agent") ||
    /\bswarm\b/.test(hay)
  );
}

function isManageSubagentsTool(title: string | null, toolName: string | null): boolean {
  const hay = `${title ?? ""} ${toolName ?? ""}`.toLowerCase();
  return hay.includes("manage_subagents");
}

function resolveToolCallSubagentStatus(
  itemStatus: string,
  runStatus: string | null | undefined,
): string {
  const normalizedItem = itemStatus.trim();
  if (TERMINAL_TOOL_FAILURE_STATUSES.has(normalizedItem)) {
    return normalizedItem;
  }
  const normalizedRun = runStatus?.trim();
  if (normalizedRun) {
    if (ACTIVE_SUBAGENT_STATUSES.has(normalizedRun)) {
      return "running";
    }
    return normalizedRun;
  }
  return normalizedItem || "completed";
}

export function extractGraphNativeSubagents(input: {
  readonly projectedRows: ReadonlyArray<ProjectedSubagentSqlRow>;
  readonly toolRows: ReadonlyArray<DynamicToolSubagentSqlRow>;
}): ReadonlyArray<GraphNativeSubagentEntry> {
  const results: Array<GraphNativeSubagentEntry> = [];
  const projectedKeys = new Set<string>();

  for (const row of input.projectedRows) {
    let payload: Record<string, unknown> | null = null;
    try {
      payload = asRecord(JSON.parse(row.payload_json));
    } catch {
      payload = null;
    }
    const role =
      asNonEmptyString(payload?.role) ??
      asNonEmptyString(payload?.title) ??
      asNonEmptyString(payload?.name) ??
      asNonEmptyString(payload?.agentType) ??
      asNonEmptyString(payload?.subagentType) ??
      "Subagent";
    const typeName =
      asNonEmptyString(payload?.agentType) ??
      asNonEmptyString(payload?.subagentType) ??
      asNonEmptyString(payload?.typeName) ??
      null;
    const model = normalizeSubagentModel(
      asNonEmptyString(payload?.model) ?? asNonEmptyString(payload?.modelSlug),
    );
    const promptPreview = truncatePreview(
      asNonEmptyString(payload?.prompt) ??
        asNonEmptyString(payload?.summary) ??
        asNonEmptyString(payload?.description),
    );
    const entry: GraphNativeSubagentEntry = {
      id: row.subagent_id,
      parentThreadId: row.thread_id,
      title: role,
      role,
      typeName,
      model,
      status: row.status || "completed",
      promptPreview,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      updatedAt: row.updated_at,
      source: "projection",
    };
    results.push(entry);
    projectedKeys.add(`${row.thread_id}::${role.toLowerCase()}`);
    if (typeName) {
      projectedKeys.add(`${row.thread_id}::${typeName.toLowerCase()}`);
    }
  }

  // Keep latest tool-call invocation per (thread_id, role) so a newer active run
  // is never shadowed by an earlier completed/cancelled run of the same role.
  const toolEntriesByKey = new Map<
    string,
    { entry: GraphNativeSubagentEntry; runId: string | null }
  >();
  const toolKeyOrder: Array<string> = [];

  const upsertToolEntry = (
    dedupKey: string,
    entry: GraphNativeSubagentEntry,
    runId: string | null,
  ) => {
    if (projectedKeys.has(dedupKey)) return;
    if (!toolEntriesByKey.has(dedupKey)) {
      toolKeyOrder.push(dedupKey);
    }
    toolEntriesByKey.set(dedupKey, { entry, runId });
  };

  for (const row of input.toolRows) {
    let payload: Record<string, unknown> | null = null;
    try {
      payload = asRecord(JSON.parse(row.payload_json));
    } catch {
      continue;
    }
    if (!payload) continue;

    const title = asNonEmptyString(payload.title);
    const toolName = asNonEmptyString(payload.toolName);
    const toolInput = asRecord(payload.input);
    const runId = row.run_id ?? asNonEmptyString(payload.runId);

    if (isManageSubagentsTool(title, toolName) && toolInput) {
      const action = (
        asNonEmptyString(toolInput.Action) ??
        asNonEmptyString(toolInput.action) ??
        ""
      ).toLowerCase();
      if (action === "kill_all" || action === "kill") {
        for (const [key, item] of toolEntriesByKey) {
          if (
            item.entry.parentThreadId === row.thread_id &&
            (runId === null || item.runId === runId) &&
            ACTIVE_SUBAGENT_STATUSES.has(item.entry.status)
          ) {
            toolEntriesByKey.set(key, {
              ...item,
              entry: { ...item.entry, status: "cancelled" },
            });
          }
        }
      }
      continue;
    }

    if (!isNativeSubagentTool(title, toolName)) continue;
    if (!toolInput) continue;

    const startedAt = asNonEmptyString(payload.startedAt);
    const completedAt = asNonEmptyString(payload.completedAt);
    const effectiveStatus = resolveToolCallSubagentStatus(
      row.status || "completed",
      row.run_status,
    );

    // Antigravity native `invoke_subagent({ Subagents: [{ Role, TypeName, Model, Prompt }] })`
    const subagentsList = Array.isArray(toolInput.Subagents)
      ? toolInput.Subagents
      : Array.isArray(toolInput.subagents)
        ? toolInput.subagents
        : null;

    if (subagentsList && subagentsList.length > 0) {
      subagentsList.forEach((rawSpec, idx) => {
        const spec = asRecord(rawSpec);
        if (!spec) return;
        const typeName =
          asNonEmptyString(spec.TypeName) ??
          asNonEmptyString(spec.type_name) ??
          asNonEmptyString(spec.typeName) ??
          null;
        const role =
          asNonEmptyString(spec.Role) ??
          asNonEmptyString(spec.role) ??
          asNonEmptyString(spec.name) ??
          typeName ??
          `Subagent #${idx + 1}`;
        const dedupKey = `${row.thread_id}::${role.toLowerCase()}`;

        const model = normalizeSubagentModel(
          asNonEmptyString(spec.Model) ?? asNonEmptyString(spec.model),
        );
        const promptPreview = truncatePreview(
          asNonEmptyString(spec.Prompt) ?? asNonEmptyString(spec.prompt),
        );

        upsertToolEntry(
          dedupKey,
          {
            id: `${row.turn_item_id}:subagent:${idx}`,
            parentThreadId: row.thread_id,
            title: role,
            role,
            typeName,
            model,
            status: effectiveStatus,
            promptPreview,
            startedAt,
            completedAt: ACTIVE_SUBAGENT_STATUSES.has(effectiveStatus) ? null : completedAt,
            updatedAt: row.updated_at,
            source: "tool_call",
          },
          runId,
        );
      });
      continue;
    }

    // Single subagent spawn (start_subagent / spawn_agent / swarm action="add")
    const swarmAction = asNonEmptyString(toolInput.action);
    if (
      `${title ?? ""} ${toolName ?? ""}`.toLowerCase().includes("swarm") &&
      swarmAction &&
      swarmAction.toLowerCase() !== "add"
    ) {
      continue;
    }
    const typeName =
      asNonEmptyString(toolInput.TypeName) ??
      asNonEmptyString(toolInput.type_name) ??
      asNonEmptyString(toolInput.subagent_type) ??
      asNonEmptyString(toolInput.agent_type) ??
      null;
    const role =
      asNonEmptyString(toolInput.Role) ??
      asNonEmptyString(toolInput.role) ??
      asNonEmptyString(toolInput.name) ??
      asNonEmptyString(toolInput.description) ??
      typeName;
    if (!role) continue;

    const dedupKey = `${row.thread_id}::${role.toLowerCase()}`;
    const model = normalizeSubagentModel(
      asNonEmptyString(toolInput.Model) ?? asNonEmptyString(toolInput.model),
    );
    const promptPreview = truncatePreview(
      asNonEmptyString(toolInput.Prompt) ??
        asNonEmptyString(toolInput.prompt) ??
        asNonEmptyString(toolInput.task),
    );

    upsertToolEntry(
      dedupKey,
      {
        id: `${row.turn_item_id}:subagent:0`,
        parentThreadId: row.thread_id,
        title: role,
        role,
        typeName,
        model,
        status: effectiveStatus,
        promptPreview,
        startedAt,
        completedAt: ACTIVE_SUBAGENT_STATUSES.has(effectiveStatus) ? null : completedAt,
        updatedAt: row.updated_at,
        source: "tool_call",
      },
      runId,
    );
  }

  for (const key of toolKeyOrder) {
    const record = toolEntriesByKey.get(key);
    if (record) {
      results.push(record.entry);
    }
  }

  return results;
}

const removeAccountRoute = HttpRouter.add(
  "POST",
  "/api/agy/account/remove",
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
    const provider =
      rawBody.provider === "google" || rawBody.provider === "codex" ? rawBody.provider : "auto";
    const data = yield* runAgyT3Command(["remove", profile, "--provider", provider], 15_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const importCodexRoute = HttpRouter.add(
  "POST",
  "/api/agy/codex/import",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    const data = yield* runAgyT3Command(["import-codex"], 45_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const resetCodexCreditRoute = HttpRouter.add(
  "POST",
  "/api/agy/codex/reset-credit",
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
    const creditId = typeof rawBody.creditId === "string" ? rawBody.creditId.trim() : "";
    const cliArgs = ["reset-credit", profile];
    if (creditId) {
      cliArgs.push("--credit-id", creditId);
    }
    const data = yield* runAgyT3Command(cliArgs, 45_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const threadAccountRoute = HttpRouter.add(
  "POST",
  "/api/agy/thread-account",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
      string,
      unknown
    >;
    const threadId = typeof rawBody.threadId === "string" ? rawBody.threadId.trim() : "";
    if (!threadId) {
      return yield* HttpServerResponse.json(
        { error: "Missing threadId" },
        { status: 400, headers: NO_STORE },
      );
    }
    const rawProvider =
      typeof rawBody.provider === "string" ? rawBody.provider.trim().toLowerCase() : "";
    const provider =
      rawProvider === "codex" ||
      rawProvider === "gpt" ||
      rawProvider === "openai" ||
      rawProvider === "chatgpt"
        ? "codex"
        : rawProvider === "google" ||
            rawProvider === "gemini" ||
            rawProvider === "claude" ||
            rawProvider === "agy"
          ? "google"
          : "";
    if (!provider) {
      return yield* HttpServerResponse.json(
        { error: "Invalid provider (expected 'google' or 'codex')" },
        { status: 400, headers: NO_STORE },
      );
    }
    const profile =
      typeof rawBody.profile === "string" && rawBody.profile.trim().length > 0
        ? rawBody.profile.trim()
        : null;
    const cliArgs = ["thread-account", threadId, "--provider", provider];
    if (profile && profile.toLowerCase() !== "auto") {
      cliArgs.push("--profile", profile);
    } else {
      cliArgs.push("--clear");
    }
    const data = yield* runAgyT3Command(cliArgs, 15_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const graphSubagentsRoute = HttpRouter.add(
  "GET",
  "/api/agy/graph/subagents",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationReadScope);
    const sql = yield* SqlClient.SqlClient;

    const projectedRows = yield* sql<ProjectedSubagentSqlRow>`
      SELECT
        s.subagent_id,
        s.thread_id,
        s.status,
        s.started_at,
        s.completed_at,
        s.updated_at,
        s.payload_json
      FROM orchestration_v2_projection_subagents AS s
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = s.thread_id
      WHERE t.deleted_at IS NULL
        AND s.child_thread_id IS NULL
      ORDER BY s.started_at ASC, s.subagent_id ASC
    `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectedSubagentSqlRow>));

    const toolRows = yield* sql<DynamicToolSubagentSqlRow>`
      SELECT
        i.turn_item_id,
        i.thread_id,
        i.run_id,
        r.status AS run_status,
        i.status,
        i.updated_at,
        i.payload_json
      FROM orchestration_v2_projection_turn_items AS i
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = i.thread_id
      LEFT JOIN orchestration_v2_projection_runs AS r ON r.run_id = i.run_id
      WHERE t.deleted_at IS NULL
        AND i.type = 'dynamic_tool'
        AND (
          i.payload_json LIKE '%invoke_subagent%'
          OR i.payload_json LIKE '%start_subagent%'
          OR i.payload_json LIKE '%spawn_agent%'
          OR i.payload_json LIKE '%"swarm"%'
          OR i.payload_json LIKE '%Running swarm%'
          OR i.payload_json LIKE '%manage_subagents%'
        )
      ORDER BY i.ordinal ASC
    `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<DynamicToolSubagentSqlRow>));

    const subagents = extractGraphNativeSubagents({ projectedRows, toolRows });
    return yield* jsonOk({ subagents });
  }).pipe(Effect.catch((error) => jsonError(error, 500))),
);

interface AgyOAuthProfileInfo {
  readonly name: string;
  readonly email: string;
  readonly tier: string;
}

interface AgyOAuthSession {
  active: boolean;
  provider: "google" | "codex";
  status: "idle" | "waiting_browser" | "done" | "error" | "cancelled";
  url: string | null;
  error: string | null;
  profile: AgyOAuthProfileInfo | null;
  snapshot: Record<string, unknown> | null;
  child: NodeChildProcess.ChildProcess | null;
}

const agyOAuthSession: AgyOAuthSession = {
  active: false,
  provider: "google",
  status: "idle",
  url: null,
  error: null,
  profile: null,
  snapshot: null,
  child: null,
};

function serializeOAuthSession(
  enrichedSnapshot: Record<string, unknown> | null,
): Record<string, unknown> {
  return {
    active: agyOAuthSession.active,
    provider: agyOAuthSession.provider,
    status: agyOAuthSession.status,
    url: agyOAuthSession.url,
    error: agyOAuthSession.error,
    profile: agyOAuthSession.profile,
    snapshot: enrichedSnapshot,
  };
}

function startAgyOAuthLogin(
  provider: "google" | "codex",
  name: string | null,
): Effect.Effect<void, AgyCommandError> {
  return Effect.callback<void, AgyCommandError>((resume) => {
    if (agyOAuthSession.active && agyOAuthSession.child && !agyOAuthSession.child.killed) {
      resume(Effect.void);
      return;
    }

    const bin = resolveAgyBinary() ?? "agy";
    const cliArgs = ["--no-color", "t3", "login", "--provider", provider];
    if (name) {
      cliArgs.push("--name", name);
    }
    const invocation = buildAgyCommandInvocation({ bin, args: cliArgs });

    agyOAuthSession.active = true;
    agyOAuthSession.provider = provider;
    agyOAuthSession.status = "waiting_browser";
    agyOAuthSession.url = null;
    agyOAuthSession.error = null;
    agyOAuthSession.profile = null;
    agyOAuthSession.snapshot = null;

    let settled = false;
    const settleOk = () => {
      if (settled) return;
      settled = true;
      resume(Effect.void);
    };
    const settleErr = (message: string) => {
      if (settled) return;
      settled = true;
      resume(Effect.fail(new AgyCommandError({ message })));
    };

    const child = NodeChildProcess.spawn(invocation.command, [...invocation.args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        NO_COLOR: "1",
        PYTHONUNBUFFERED: "1",
        PYTHONUTF8: "1",
      },
    });
    agyOAuthSession.child = child;

    let stdoutBuf = "";
    let stderrBuf = "";

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = asRecord(JSON.parse(trimmed));
      } catch {
        return;
      }
      if (!parsed) return;
      const event = typeof parsed.event === "string" ? parsed.event : "";
      if (event === "url") {
        const authUrl = typeof parsed.url === "string" ? parsed.url.trim() : "";
        if (authUrl) {
          agyOAuthSession.url = authUrl;
          settleOk();
        }
      } else if (event === "done") {
        const prof = asRecord(parsed.profile);
        agyOAuthSession.profile = prof
          ? {
              name: typeof prof.name === "string" ? prof.name : "",
              email: typeof prof.email === "string" ? prof.email : "",
              tier: typeof prof.tier === "string" ? prof.tier : "",
            }
          : null;
        agyOAuthSession.snapshot = asRecord(parsed.snapshot);
        agyOAuthSession.status = "done";
        agyOAuthSession.error = null;
        agyOAuthSession.active = false;
        settleOk();
      } else if (event === "error") {
        const message =
          typeof parsed.error === "string" && parsed.error.trim()
            ? parsed.error.trim()
            : "OAuth login failed";
        if (agyOAuthSession.status !== "cancelled") {
          agyOAuthSession.status = "error";
          agyOAuthSession.error = message;
        }
        agyOAuthSession.active = false;
        settleOk();
      }
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdoutBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let idx = stdoutBuf.indexOf("\n");
      while (idx !== -1) {
        handleLine(stdoutBuf.slice(0, idx));
        stdoutBuf = stdoutBuf.slice(idx + 1);
        idx = stdoutBuf.indexOf("\n");
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });

    child.on("error", (err) => {
      agyOAuthSession.active = false;
      agyOAuthSession.child = null;
      if (agyOAuthSession.status !== "cancelled") {
        agyOAuthSession.status = "error";
        agyOAuthSession.error = err.message;
      }
      settleErr(err.message);
    });

    child.on("close", (code) => {
      if (stdoutBuf.trim()) {
        handleLine(stdoutBuf);
        stdoutBuf = "";
      }
      agyOAuthSession.child = null;
      agyOAuthSession.active = false;
      if (agyOAuthSession.status === "waiting_browser") {
        agyOAuthSession.status = "error";
        agyOAuthSession.error =
          stderrBuf.trim() || `agy t3 login exited unexpectedly (code ${String(code ?? "?")})`;
      }
      settleOk();
    });
  }).pipe(Effect.timeoutOption("8 seconds"), Effect.asVoid);
}

function cancelActiveOAuthSession(): void {
  if (agyOAuthSession.child && !agyOAuthSession.child.killed) {
    agyOAuthSession.status = "cancelled";
    agyOAuthSession.active = false;
    agyOAuthSession.error = null;
    agyOAuthSession.url = null;
    terminateChildProcess(agyOAuthSession.child);
    agyOAuthSession.child = null;
  } else if (agyOAuthSession.active) {
    agyOAuthSession.status = "cancelled";
    agyOAuthSession.active = false;
    agyOAuthSession.url = null;
  }
}

const startLoginRoute = HttpRouter.add(
  "POST",
  "/api/agy/account/login",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
      string,
      unknown
    >;
    const provider = rawBody.provider === "codex" ? "codex" : "google";
    const name =
      typeof rawBody.name === "string" && rawBody.name.trim().length > 0
        ? rawBody.name.trim()
        : null;
    yield* startAgyOAuthLogin(provider, name);
    const enrichedSnapshot = agyOAuthSession.snapshot
      ? yield* enrichWithProviderState(agyOAuthSession.snapshot)
      : null;
    return yield* jsonOk(serializeOAuthSession(enrichedSnapshot));
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const loginStatusRoute = HttpRouter.add(
  "GET",
  "/api/agy/account/login",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationReadScope);
    const enrichedSnapshot = agyOAuthSession.snapshot
      ? yield* enrichWithProviderState(agyOAuthSession.snapshot)
      : null;
    return yield* jsonOk(serializeOAuthSession(enrichedSnapshot));
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const cancelLoginRoute = HttpRouter.add(
  "POST",
  "/api/agy/account/login/cancel",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    cancelActiveOAuthSession();
    return yield* jsonOk(serializeOAuthSession(null));
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

const warmupRoute = HttpRouter.add(
  "POST",
  "/api/agy/warmup",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
      string,
      unknown
    >;
    const profile = typeof rawBody.profile === "string" ? rawBody.profile.trim() : "";
    const provider =
      rawBody.provider === "google" || rawBody.provider === "codex" ? rawBody.provider : "auto";
    const family =
      typeof rawBody.family === "string" &&
      ["all", "gemini", "claude", "gpt"].includes(rawBody.family)
        ? rawBody.family
        : "all";
    const warmupAll = rawBody.all === true || profile.length === 0;
    const cliArgs = ["warmup"];
    if (profile.length > 0 && !warmupAll) {
      cliArgs.push(profile);
    } else {
      cliArgs.push("--all");
    }
    cliArgs.push("--provider", provider, "--family", family);
    const data = yield* runAgyT3Command(cliArgs, 90_000);
    const enriched = yield* enrichWithProviderState(data);
    return yield* jsonOk(enriched);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

export type AgySpendFamily = "gemini" | "gpt" | "claude" | "other";

export interface AgySpendFamilySummary {
  readonly family: AgySpendFamily;
  readonly label: string;
  readonly costUsd: number;
  readonly uncachedCostUsd: number;
  readonly totalTokens: number;
  readonly blendedPerMillionUsd: number;
  readonly sharePct: number;
}

export interface AgySpendModelSummary {
  readonly model: string;
  readonly provider: string;
  readonly family: AgySpendFamily;
  readonly costUsd: number;
  readonly uncachedCostUsd: number;
  readonly cacheSavingsUsd: number;
  readonly totalTokens: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly blendedPerMillionUsd: number;
  readonly costSource: UsageBucket["costSource"];
  readonly records: number;
}

export interface AgySpendDaySummary {
  readonly day: string;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly uncachedCostUsd: number;
  readonly byFamily: Readonly<Record<AgySpendFamily, number>>;
}

export interface AgySpendResponse {
  readonly windowDays: number;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly timeZone: string;
  readonly updatedAtMs: number;
  readonly scanDurationMs: number;
  readonly pricing: UsageSummary["pricing"];
  readonly today: {
    readonly day: string;
    readonly costUsd: number;
    readonly uncachedCostUsd: number;
    readonly totalTokens: number;
  };
  readonly totals: {
    readonly costUsd: number;
    readonly uncachedCostUsd: number;
    readonly cacheSavingsUsd: number;
    readonly totalTokens: number;
    readonly uncachedInputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheCreationTokens: number;
    readonly outputTokens: number;
    readonly reasoningTokens: number;
    readonly blendedPerMillionUsd: number;
    readonly cacheHitRate: number;
    readonly records: number;
    readonly unpricedRecords: number;
  };
  readonly families: ReadonlyArray<AgySpendFamilySummary>;
  readonly models: ReadonlyArray<AgySpendModelSummary>;
  readonly daily: ReadonlyArray<AgySpendDaySummary>;
}

const SPEND_FAMILY_LABELS: Readonly<Record<AgySpendFamily, string>> = {
  gemini: "Gemini",
  gpt: "OpenAI GPT",
  claude: "Claude",
  other: "Other",
};

function classifySpendFamily(model: string, provider: string): AgySpendFamily {
  const lower = model.trim().toLowerCase();
  if (lower.includes("claude") || provider === "claude") return "claude";
  if (lower.includes("gemini")) return "gemini";
  if (
    lower.startsWith("gpt") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4") ||
    lower.includes("codex") ||
    provider === "codex"
  ) {
    return "gpt";
  }
  return "other";
}

const UTC_DAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "UTC",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function resolveSpendWindow(daysRaw: number, timeZoneRaw: string | null, nowMs: number) {
  const windowDays = Math.min(90, Math.max(1, Math.round(daysRaw)));
  const fallbackTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  let timeZone = timeZoneRaw?.trim() || fallbackTz;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    timeZone = "UTC";
    formatter = UTC_DAY_FORMATTER;
  }
  const untilDayStr = formatter.format(nowMs);
  const untilNoonUtcMs = Date.parse(`${untilDayStr}T12:00:00Z`);
  const sinceDayStr = UTC_DAY_FORMATTER.format(untilNoonUtcMs - (windowDays - 1) * 86_400_000);
  return {
    windowDays,
    timeZone,
    sinceDay: UsageDay.make(sinceDayStr),
    untilDay: UsageDay.make(untilDayStr),
  };
}

export function aggregateAgySpendSummary(
  summary: UsageSummary,
  windowDays: number,
  updatedAtMs: number,
): AgySpendResponse {
  let costUsd = 0;
  let cacheSavingsUsd = 0;
  let uncachedInputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let records = 0;
  let unpricedRecords = 0;

  let todayCostUsd = 0;
  let todayUncachedCostUsd = 0;
  let todayTotalTokens = 0;

  const familyAcc = new Map<
    AgySpendFamily,
    { costUsd: number; uncachedCostUsd: number; totalTokens: number }
  >();
  const modelAcc = new Map<
    string,
    {
      model: string;
      provider: string;
      family: AgySpendFamily;
      costUsd: number;
      uncachedCostUsd: number;
      cacheSavingsUsd: number;
      totalTokens: number;
      uncachedInputTokens: number;
      cachedInputTokens: number;
      cacheCreationTokens: number;
      outputTokens: number;
      costSource: UsageBucket["costSource"];
      records: number;
    }
  >();
  const dayAcc = new Map<
    string,
    {
      totalTokens: number;
      costUsd: number;
      uncachedCostUsd: number;
      byFamily: Record<AgySpendFamily, number>;
    }
  >();

  for (const day of enumerateDays(summary.sinceDay, summary.untilDay)) {
    dayAcc.set(day, {
      totalTokens: 0,
      costUsd: 0,
      uncachedCostUsd: 0,
      byFamily: { gemini: 0, gpt: 0, claude: 0, other: 0 },
    });
  }

  for (const bucket of summary.buckets) {
    const bucketTokens =
      bucket.totals.uncachedInputTokens +
      bucket.totals.cachedInputTokens +
      bucket.totals.cacheCreationTokens +
      bucket.totals.outputTokens;
    const bucketUncachedCost = bucket.costUsd + bucket.cacheSavingsUsd;
    const family = classifySpendFamily(bucket.model, bucket.provider);

    costUsd += bucket.costUsd;
    cacheSavingsUsd += bucket.cacheSavingsUsd;
    uncachedInputTokens += bucket.totals.uncachedInputTokens;
    cachedInputTokens += bucket.totals.cachedInputTokens;
    cacheCreationTokens += bucket.totals.cacheCreationTokens;
    outputTokens += bucket.totals.outputTokens;
    reasoningTokens += bucket.totals.reasoningTokens;
    records += bucket.records;
    unpricedRecords += bucket.unpricedRecords;

    if (bucket.day === summary.untilDay) {
      todayCostUsd += bucket.costUsd;
      todayUncachedCostUsd += bucketUncachedCost;
      todayTotalTokens += bucketTokens;
    }

    const fam = familyAcc.get(family) ?? { costUsd: 0, uncachedCostUsd: 0, totalTokens: 0 };
    fam.costUsd += bucket.costUsd;
    fam.uncachedCostUsd += bucketUncachedCost;
    fam.totalTokens += bucketTokens;
    familyAcc.set(family, fam);

    const modelKey = `${family}:${bucket.model}`;
    const existingModel = modelAcc.get(modelKey);
    if (existingModel === undefined) {
      modelAcc.set(modelKey, {
        model: bucket.model,
        provider: bucket.provider,
        family,
        costUsd: bucket.costUsd,
        uncachedCostUsd: bucketUncachedCost,
        cacheSavingsUsd: bucket.cacheSavingsUsd,
        totalTokens: bucketTokens,
        uncachedInputTokens: bucket.totals.uncachedInputTokens,
        cachedInputTokens: bucket.totals.cachedInputTokens,
        cacheCreationTokens: bucket.totals.cacheCreationTokens,
        outputTokens: bucket.totals.outputTokens,
        costSource: bucket.costSource,
        records: bucket.records,
      });
    } else {
      existingModel.costUsd += bucket.costUsd;
      existingModel.uncachedCostUsd += bucketUncachedCost;
      existingModel.cacheSavingsUsd += bucket.cacheSavingsUsd;
      existingModel.totalTokens += bucketTokens;
      existingModel.uncachedInputTokens += bucket.totals.uncachedInputTokens;
      existingModel.cachedInputTokens += bucket.totals.cachedInputTokens;
      existingModel.cacheCreationTokens += bucket.totals.cacheCreationTokens;
      existingModel.outputTokens += bucket.totals.outputTokens;
      existingModel.records += bucket.records;
      if (existingModel.costSource === "unpriced" && bucket.costSource !== "unpriced") {
        existingModel.costSource = bucket.costSource;
      }
    }

    const dayRow = dayAcc.get(bucket.day) ?? {
      totalTokens: 0,
      costUsd: 0,
      uncachedCostUsd: 0,
      byFamily: { gemini: 0, gpt: 0, claude: 0, other: 0 },
    };
    dayRow.totalTokens += bucketTokens;
    dayRow.costUsd += bucket.costUsd;
    dayRow.uncachedCostUsd += bucketUncachedCost;
    dayRow.byFamily[family] += bucket.costUsd;
    dayAcc.set(bucket.day, dayRow);
  }

  const totalInputTokens = uncachedInputTokens + cachedInputTokens + cacheCreationTokens;
  const totalTokens = totalInputTokens + outputTokens;
  const uncachedCostUsd = costUsd + cacheSavingsUsd;

  const families: AgySpendFamilySummary[] = (["gemini", "gpt", "claude", "other"] as const)
    .flatMap((family) => {
      const entry = familyAcc.get(family);
      if (!entry || (entry.totalTokens === 0 && entry.costUsd === 0)) return [];
      return [
        {
          family,
          label: SPEND_FAMILY_LABELS[family],
          costUsd: entry.costUsd,
          uncachedCostUsd: entry.uncachedCostUsd,
          totalTokens: entry.totalTokens,
          blendedPerMillionUsd:
            entry.totalTokens > 0 ? (entry.costUsd / entry.totalTokens) * 1_000_000 : 0,
          sharePct: costUsd > 0 ? (entry.costUsd / costUsd) * 100 : 0,
        },
      ];
    })
    .toSorted((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  const models: AgySpendModelSummary[] = [...modelAcc.values()]
    .map((entry) => ({
      ...entry,
      blendedPerMillionUsd:
        entry.totalTokens > 0 ? (entry.costUsd / entry.totalTokens) * 1_000_000 : 0,
    }))
    .toSorted((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  const daily: AgySpendDaySummary[] = [...dayAcc.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, row]) => ({
      day,
      totalTokens: row.totalTokens,
      costUsd: row.costUsd,
      uncachedCostUsd: row.uncachedCostUsd,
      byFamily: row.byFamily,
    }));

  return {
    windowDays,
    sinceDay: summary.sinceDay,
    untilDay: summary.untilDay,
    timeZone: summary.timeZone,
    updatedAtMs,
    scanDurationMs: summary.scanDurationMs,
    pricing: summary.pricing,
    today: {
      day: summary.untilDay,
      costUsd: todayCostUsd,
      uncachedCostUsd: todayUncachedCostUsd,
      totalTokens: todayTotalTokens,
    },
    totals: {
      costUsd,
      uncachedCostUsd,
      cacheSavingsUsd,
      totalTokens,
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reasoningTokens,
      blendedPerMillionUsd: totalTokens > 0 ? (costUsd / totalTokens) * 1_000_000 : 0,
      cacheHitRate: totalInputTokens > 0 ? cachedInputTokens / totalInputTokens : 0,
      records,
      unpricedRecords,
    },
    families,
    models,
    daily,
  };
}

const spendRoute = HttpRouter.add(
  "GET",
  "/api/agy/spend",
  Effect.gen(function* () {
    yield* authenticateAgyRoute(AuthDiagnosticsReadScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://localhost");
    const daysParam = Number(url.searchParams.get("days") ?? "7");
    const daysRaw = Number.isFinite(daysParam) && daysParam > 0 ? daysParam : 7;
    const tzParam = url.searchParams.get("tz");
    const forceRefresh =
      url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";

    const usageService = yield* UsageService.UsageService;
    if (forceRefresh) {
      yield* usageService.refreshRates.pipe(Effect.ignoreCause);
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const window = resolveSpendWindow(daysRaw, tzParam, nowMs);
    const summary = yield* usageService.readSummary({
      sinceDay: window.sinceDay,
      untilDay: window.untilDay,
      timeZone: window.timeZone,
      resolution: "day",
      awaitRefresh: true,
      maxStaleMs: forceRefresh ? 0 : 10_000,
    });

    const updatedAtMs = yield* Clock.currentTimeMillis;
    const payload = aggregateAgySpendSummary(summary, window.windowDays, updatedAtMs);
    return yield* jsonOk(payload);
  }).pipe(Effect.catch((error) => jsonError(error, 502))),
);

export const layer = Layer.mergeAll(
  statusRoute,
  limitsRoute,
  spendRoute,
  switchRoute,
  drainRoute,
  warmupRoute,
  removeAccountRoute,
  startLoginRoute,
  loginStatusRoute,
  cancelLoginRoute,
  importCodexRoute,
  resetCodexCreditRoute,
  threadAccountRoute,
  graphSubagentsRoute,
  ensureProviderRoute,
);
