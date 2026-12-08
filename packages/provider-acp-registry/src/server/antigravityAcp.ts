import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";

import type { AcpRegistrySettings } from "../settings.ts";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

const GENERIC_TITLES = new Set([
  "run_command",
  "ran command",
  "run command",
  "running command",
  "running run_command",
  "run run_command",
  "tool",
  "changed files",
  "execute",
  "bash",
  "shell",
  "terminal",
]);

function isGenericTitle(title: string | undefined): boolean {
  if (!title) return true;
  return GENERIC_TITLES.has(title.trim().toLowerCase());
}

/**
 * Matches local AGY Harness / Antigravity ACP CLI setups, including Windows shims
 * like `python.exe <path>/agy acp-bridge`.
 */
export function isAntigravityAcpRegistryTarget(
  instanceId: string,
  settings: Pick<AcpRegistrySettings, "source" | "agentId" | "commandPath" | "commandArgs">,
): boolean {
  const normalizedInstanceId = instanceId.trim().toLowerCase();
  if (
    normalizedInstanceId === "agy-harness" ||
    normalizedInstanceId === "antigravity-acp" ||
    normalizedInstanceId.startsWith("agy-")
  ) {
    return true;
  }
  const agentId = settings.agentId.trim().toLowerCase();
  if (agentId === "agy-harness" || agentId === "antigravity-acp") {
    return true;
  }
  if (settings.source !== "local") {
    return false;
  }
  const executableName = settings.commandPath.split(/[\\/]/).pop() ?? "";
  if (/^(?:agy|antigravity)(?:\.(?:exe|cmd|bat|ps1))?$/i.test(executableName)) {
    return true;
  }
  return settings.commandArgs.some((arg) => {
    const normalizedArg = arg.trim();
    if (normalizedArg.toLowerCase() === "acp-bridge") return true;
    const base = normalizedArg.split(/[\\/]/).pop() ?? "";
    return /^(?:agy|agy_acp_bridge\.py|antigravity)(?:\.(?:exe|cmd|bat|py))?$/i.test(base);
  });
}

/**
 * Normalizes Antigravity / AGY Harness tool call payloads when routed through the
 * ACP Registry adapter so command lines, descriptive summaries, output, and non-zero
 * exit codes project cleanly onto step-by-step turn items.
 */
export function normalizeAntigravityRegistryToolCall(toolCall: AcpToolCallState): AcpToolCallState {
  const rawInput = asRecord(toolCall.data.rawInput);
  const rawOutput = asRecord(toolCall.data.rawOutput);
  const command =
    asNonEmptyString(rawInput?.CommandLine) ??
    asNonEmptyString(rawInput?.command_line) ??
    asNonEmptyString(rawInput?.commandLine) ??
    asNonEmptyString(rawInput?.command) ??
    asNonEmptyString(rawOutput?.commandLine) ??
    asNonEmptyString(rawOutput?.command_line) ??
    asNonEmptyString(toolCall.command);
  const cwd =
    asNonEmptyString(rawInput?.Cwd) ??
    asNonEmptyString(rawInput?.WorkingDirectory) ??
    asNonEmptyString(rawInput?.working_dir) ??
    asNonEmptyString(rawInput?.workingDir) ??
    asNonEmptyString(rawInput?.cwd) ??
    asNonEmptyString(rawOutput?.workingDir) ??
    asNonEmptyString(rawOutput?.working_dir);
  const aggregatedOutput =
    asNonEmptyString(rawOutput?.combinedOutput) ??
    asNonEmptyString(rawOutput?.combined_output) ??
    asNonEmptyString(rawOutput?.formatted_output);
  const exitCode = asInteger(rawOutput?.exitCode) ?? asInteger(rawOutput?.exit_code);
  const kind = toolCall.kind ?? (command !== undefined ? "execute" : undefined);

  const descriptiveTitle =
    asNonEmptyString(rawInput?.toolSummary) ??
    asNonEmptyString(rawInput?.toolAction) ??
    asNonEmptyString(rawInput?.Description) ??
    asNonEmptyString(rawInput?.description);
  const title = isGenericTitle(toolCall.title)
    ? (descriptiveTitle ?? toolCall.title)
    : toolCall.title;

  const data: Record<string, unknown> = { ...toolCall.data };
  if (kind !== undefined) data.kind = kind;
  if (command !== undefined) data.command = command;
  if (cwd !== undefined) data.cwd = cwd;
  if (kind === "execute") {
    const existingItem = asRecord(data.item);
    data.item = {
      ...existingItem,
      ...(command !== undefined ? { command } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(aggregatedOutput !== undefined ? { aggregatedOutput } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
    };
  }

  // Antigravity reports run_command as completed even when the shell exits non-zero.
  const status =
    kind === "execute" &&
    toolCall.status === "completed" &&
    exitCode !== undefined &&
    exitCode !== 0
      ? "failed"
      : toolCall.status;

  return {
    ...toolCall,
    ...(status !== undefined ? { status } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(command !== undefined ? { detail: command } : {}),
    data,
  };
}
