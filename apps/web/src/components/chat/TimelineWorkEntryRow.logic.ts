import { msg } from "gt-react";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import {
  resolveWorkEntryToolPresentation,
  toolGroupAction,
} from "@t3tools/client-runtime/work-log/presentation";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { isJavaScriptReplTool } from "@t3tools/shared/toolActivity";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { m, type MessageResolver } from "../../i18n/messages";
import { type TimelineWorkEntry, type TimelineRow } from "./timelineRowContext";
import { type WorkEntryIconName } from "./TimelineToolActivityIcon";

export function toolGroupSummaryIconName(
  kind: Extract<TimelineRow, { kind: "work-toggle" }>["summaryKind"],
): WorkEntryIconName {
  switch (kind) {
    case "pull-request":
    case "link-pr":
    case "unlink-pr":
    case "list-prs":
    case "watch-pr":
    case "unwatch-pr":
      return "pull-request";
    case "read":
      return "eye";
    case "edit":
      return "square-pen";
    case "command":
      return "terminal";
    case "thread-create":
      return "t3-code";
    case "browser":
      return "browser";
    case "device":
      return "device";
    case "search":
      return "globe";
    case "file-search":
    case "code-search":
      return "search";
    case "other":
      return "wrench";
    case "dynamic-tool":
      return "hammer";
    case "reasoning":
      return "brain";
    case "agent-tool":
      return "bot";
    case "tone-tool":
      return "zap";
    case "update":
    case "mixed":
      return "hammer";
  }
}

export function workToneIcon(tone: TimelineWorkEntry["tone"]): {
  iconName: WorkEntryIconName;
  className: string;
} {
  if (tone === "error") {
    return {
      iconName: "circle-alert",
      className: "text-foreground/92",
    };
  }
  if (tone === "thinking") {
    return {
      iconName: "brain",
      className: "text-icon-muted",
    };
  }
  if (tone === "info") {
    return {
      iconName: "check",
      className: "text-muted-foreground",
    };
  }
  return {
    iconName: "zap",
    className: "text-foreground/92",
  };
}

export function workEntryRawCommand(
  workEntry: Pick<TimelineWorkEntry, "command" | "rawCommand">,
): string | null {
  const rawCommand = workEntry.rawCommand?.trim();
  if (!rawCommand || !workEntry.command) {
    return null;
  }
  return rawCommand === workEntry.command.trim() ? null : rawCommand;
}

export function buildToolCallExpandedBody(
  workEntry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
  visibleLabel: string,
  viewedImagePath: string | null,
  resolve: MessageResolver = m,
): string | null {
  const blocks: string[] = [];
  const seen = new Set<string>([visibleLabel.trim()]);
  const addBlock = (value: string | null | undefined) => {
    const text = value?.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    blocks.push(text);
  };
  if (workEntry.itemType === "dynamic_tool" && workEntry.toolData !== undefined) {
    const input =
      workEntry.structuredPayload?.type === "dynamic_tool"
        ? workEntry.structuredPayload.input
        : workEntry.toolData !== null &&
            typeof workEntry.toolData === "object" &&
            "input" in workEntry.toolData
          ? workEntry.toolData.input
          : undefined;
    if (input !== undefined) {
      addBlock(
        resolve(msg`Tool input
${{ input: JSON.stringify(input, null, 2) }}`),
      );
    }
  }
  const command = workEntry.command?.trim();
  const raw = workEntryRawCommand(workEntry);
  if (command === visibleLabel.trim()) {
    seen.add(command);
  } else {
    addBlock(raw ?? command);
  }
  const detail = workEntry.detail?.trim();
  if (detail !== viewedImagePath?.trim()) {
    addBlock(detail);
  }
  const viewedImagePaths = new Set(
    viewedImagePath
      ? [viewedImagePath.trim(), formatWorkspaceRelativePath(viewedImagePath, workspaceRoot)]
      : [],
  );
  const changedFiles = (workEntry.changedFiles ?? []).flatMap((filePath) => {
    const formattedPath = formatWorkspaceRelativePath(filePath, workspaceRoot);
    return viewedImagePaths.has(filePath) ||
      viewedImagePaths.has(formattedPath) ||
      filePath.trim() === detail ||
      formattedPath === detail
      ? []
      : [formattedPath];
  });
  if (changedFiles.length > 0) {
    addBlock([...new Set(changedFiles)].join("\n"));
  }
  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

export function workEntryIconName(workEntry: TimelineWorkEntry): WorkEntryIconName {
  if (workEntry.structuredPayload?.type === "notification") {
    if (workEntry.structuredPayload.outcome === "failed") return "circle-alert";
    const source = workEntry.structuredPayload.source;
    switch (source.kind) {
      case "subagent":
      case "delegated_task":
        return "bot";
      case "command":
        return "terminal";
      case "monitor":
        return "eye";
      case "background_task":
        return "zap";
      case "system":
        return "t3-code";
      default:
        source satisfies never;
        return "zap";
    }
  }
  if (workEntry.itemType === "system_notice") {
    return workEntry.structuredPayload?.type === "system_notice" &&
      workEntry.structuredPayload.level === "info"
      ? "zap"
      : "circle-alert";
  }
  if (workEntry.itemType === "user_input_request" || workEntry.itemType === "approval_request") {
    return "message-circle";
  }
  if (workEntry.itemType === "todo_list") return "list-todo";
  if (workEntry.toolSurface) return workEntry.toolSurface;
  if (
    workEntry.structuredPayload?.type === "dynamic_tool" &&
    isJavaScriptReplTool(workEntry.structuredPayload.toolName)
  )
    return "code";
  const toolPresentation = resolveWorkEntryToolPresentation(workEntry, undefined, m);
  if (toolPresentation) return toolPresentation.icon;
  const action = toolGroupAction(workEntry);
  if (action !== "other") return toolGroupSummaryIconName(action);

  switch (workEntry.itemType) {
    case "dynamic_tool":
      return "wrench";
    case "subagent":
      return "bot";
  }

  return workToneIcon(workEntry.tone).iconName;
}

// Look past the visible label so long destinations and inline delimiters can close.
// This is bounded lookahead, not document-wide Markdown parity: a closing delimiter
// or reference definition beyond this prefix remains unresolved by the parser.
const THOUGHT_PREVIEW_SOURCE_MAX_LENGTH = 8_192;
const THOUGHT_PREVIEW_MAX_LENGTH = 2_048;

export function sliceThoughtPreviewSource(text: string): string {
  return text.slice(
    0,
    splitsSurrogatePair(text, THOUGHT_PREVIEW_SOURCE_MAX_LENGTH)
      ? THOUGHT_PREVIEW_SOURCE_MAX_LENGTH - 1
      : THOUGHT_PREVIEW_SOURCE_MAX_LENGTH,
  );
}

const thoughtPreviews = new Map<string, MarkdownExtensions>();

/** Compact reasoning keeps formulas while flattening other Markdown into label text. */
export function thoughtPreviewMarkdown(fallback: string): MarkdownExtensions {
  let extensions = thoughtPreviews.get(fallback);
  if (!extensions) {
    extensions = { preview: { fallback, maxLength: THOUGHT_PREVIEW_MAX_LENGTH } };
    thoughtPreviews.set(fallback, extensions);
  }
  return extensions;
}

const TWO_WORD_COMMANDS = new Set([
  "git",
  "pnpm",
  "npm",
  "npx",
  "yarn",
  "bun",
  "cargo",
  "docker",
  "kubectl",
  "helm",
  "uv",
  "pip",
  "pip3",
  "brew",
  "systemctl",
  "service",
  "agy",
  "gh",
  "vp",
  "vitest",
  "go",
  "dotnet",
  "terraform",
]);

const GENERIC_COMMAND_TITLES = new Set([
  "ran command",
  "run command",
  "running command",
  "run_command",
  "running run_command",
  "run run_command",
  "command",
  "execute",
  "bash",
  "shell",
  "terminal",
  "command execution",
]);

export function stripShellCommandWrapper(command: string): string {
  let trimmed = command.trim();
  const shellMatch =
    /^(?:(?:\/[\w./-]+)?(?:ba|z|da|a)?sh|pwsh|powershell|cmd(?:\.exe)?)\s+(?:-[a-z]*c|-Command|\/c)\s+([\s\S]+)$/i.exec(
      trimmed,
    );
  if (shellMatch?.[1]) {
    let inner = shellMatch[1].trim();
    if (
      (inner.startsWith("'") && inner.endsWith("'")) ||
      (inner.startsWith('"') && inner.endsWith('"'))
    ) {
      inner = inner.slice(1, -1).trim();
    }
    if (inner.length > 0) {
      trimmed = inner;
    }
  }
  return trimmed;
}

function splitShellClauses(command: string): string[] {
  const clauses: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    const next = command[i + 1];
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      clauses.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "\n") {
      clauses.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) clauses.push(current);
  return clauses;
}

function summarizeShellClause(clause: string): string | null {
  const trimmed = clause.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const rawTokens = trimmed.split(/\s+/u).filter(Boolean);
  let index = 0;
  // Skip leading env assignments (FOO=bar) and control keywords (then/do/else/fi/done).
  while (index < rawTokens.length) {
    const token = rawTokens[index]!;
    if (
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(token) ||
      token === "then" ||
      token === "do" ||
      token === "else" ||
      token === "elif" ||
      token === "if" ||
      token === "!" ||
      token === "env" ||
      token === "time" ||
      token === "nohup" ||
      token === "sudo"
    ) {
      index += 1;
      continue;
    }
    break;
  }
  const cmdToken = rawTokens[index];
  if (!cmdToken) return null;
  const cleanCmd = cmdToken.replace(/^['"`(]+|['"`)]+$/g, "");
  if (!cleanCmd || cleanCmd === "fi" || cleanCmd === "done" || cleanCmd === "esac") return null;
  const base =
    cleanCmd.includes("/") || cleanCmd.includes("\\")
      ? (cleanCmd.split(/[\\/]/).pop() ?? cleanCmd)
      : cleanCmd;
  if (!base) return null;
  const lowerBase = base.toLowerCase();
  if (TWO_WORD_COMMANDS.has(lowerBase)) {
    // Look for the first non-flag subcommand token (skipping simple flags like `-C dir` or `--filter pkg`).
    let subIndex = index + 1;
    while (subIndex < rawTokens.length) {
      const candidate = rawTokens[subIndex]!.replace(/^['"`]+|['"`]+$/g, "");
      if (!candidate || /^[<>|&]/.test(candidate)) break;
      if (candidate.startsWith("-")) {
        // Common flag-with-value pairs (e.g. git -C path, pnpm --filter pkg).
        if (
          candidate === "-C" ||
          candidate === "--filter" ||
          candidate === "-F" ||
          candidate === "-c"
        ) {
          subIndex += 2;
          continue;
        }
        subIndex += 1;
        continue;
      }
      if (/^[a-z][a-z0-9:_-]{0,24}$/i.test(candidate)) {
        return `${base} ${candidate}`;
      }
      break;
    }
  }
  return base;
}

export function extractCommandSegments(
  command: string,
  maxSegments = 12,
): { readonly segments: string[]; readonly truncated: boolean } {
  const unwrapped = stripShellCommandWrapper(command);
  const clauses = splitShellClauses(unwrapped);
  const segments: string[] = [];
  for (const clause of clauses) {
    const label = summarizeShellClause(clause);
    if (!label) continue;
    segments.push(label);
    if (segments.length > maxSegments) {
      return { segments: segments.slice(0, maxSegments), truncated: true };
    }
  }
  return { segments, truncated: false };
}

export function extractCommandDescription(workEntry: TimelineWorkEntry): string | null {
  const item = workEntry.projectedItem?.item;
  const rawCommand =
    (item?.type === "command_execution" ? item.input : undefined) ??
    workEntry.rawCommand ??
    workEntry.command ??
    "";
  const normalizedCommand = stripShellCommandWrapper(rawCommand).trim();
  const candidates = [item?.type === "command_execution" ? item.title : undefined, workEntry.label];
  for (const candidate of candidates) {
    const text = candidate?.trim();
    if (!text) continue;
    const lower = text.toLowerCase();
    if (GENERIC_COMMAND_TITLES.has(lower)) continue;
    const strippedVerb = text.replace(/^(?:Ran|Running|Run)\s+/i, "").trim();
    if (
      normalizedCommand &&
      (text === normalizedCommand ||
        text === rawCommand.trim() ||
        strippedVerb === normalizedCommand ||
        strippedVerb === rawCommand.trim() ||
        normalizedCommand.startsWith(strippedVerb.replace(/…$/u, "").trim()))
    ) {
      continue;
    }
    return text;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readToolInputRecord(workEntry: TimelineWorkEntry): Record<string, unknown> | undefined {
  if (workEntry.structuredPayload?.type === "dynamic_tool") {
    return asRecord(workEntry.structuredPayload.input);
  }
  const toolData = asRecord(workEntry.toolData);
  return asRecord(toolData?.input) ?? asRecord(toolData?.rawInput);
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function extractReadLineRange(workEntry: TimelineWorkEntry): string | null {
  const input = readToolInputRecord(workEntry);
  if (!input) return null;
  const start =
    asPositiveInt(input.start_line) ??
    asPositiveInt(input.StartLine) ??
    asPositiveInt(input.startLine);
  const end =
    asPositiveInt(input.end_line) ?? asPositiveInt(input.EndLine) ?? asPositiveInt(input.endLine);
  if (start !== undefined && end !== undefined) {
    return start === end ? `line ${start}` : `lines ${start}-${end}`;
  }
  if (start !== undefined) {
    return `from line ${start}`;
  }
  const offset = asPositiveInt(input.offset);
  const limit = asPositiveInt(input.limit);
  if (offset !== undefined && limit !== undefined && limit > 0) {
    const first = offset > 0 ? offset : 1;
    return `lines ${first}-${first + limit - 1}`;
  }
  return null;
}

export function extractReadFilePath(
  workEntry: TimelineWorkEntry,
  workspaceRoot: string | undefined,
): string | null {
  const input = readToolInputRecord(workEntry);
  const rawPath =
    (typeof input?.file_path === "string" && input.file_path.trim()) ||
    (typeof input?.filePath === "string" && input.filePath.trim()) ||
    (typeof input?.path === "string" && input.path.trim()) ||
    (typeof input?.AbsolutePath === "string" && input.AbsolutePath.trim()) ||
    (typeof input?.TargetFile === "string" && input.TargetFile.trim()) ||
    null;
  if (rawPath) {
    return formatWorkspaceRelativePath(rawPath, workspaceRoot);
  }
  const stripped = workEntry.label
    .trim()
    .replace(/^(?:Reading|Read)\s+(?:file\s+)?/i, "")
    .trim();
  if (!stripped || stripped.toLowerCase() === "file") return null;
  return formatWorkspaceRelativePath(stripped, workspaceRoot);
}

export function extractFileChangeDiffCounts(
  workEntry: TimelineWorkEntry,
): { readonly additions: number; readonly deletions: number } | null {
  const item = workEntry.projectedItem?.item;
  if (item?.type !== "file_change") return null;
  if (typeof item.additions === "number" || typeof item.deletions === "number") {
    const additions = item.additions ?? 0;
    const deletions = item.deletions ?? 0;
    return additions > 0 || deletions > 0 ? { additions, deletions } : null;
  }
  if (typeof item.diffStr === "string" && item.diffStr.length > 0) {
    let additions = 0;
    let deletions = 0;
    for (const line of item.diffStr.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
    }
    return additions > 0 || deletions > 0 ? { additions, deletions } : null;
  }
  if (typeof item.oldStr === "string" || typeof item.newStr === "string") {
    const additions = item.newStr ? item.newStr.split("\n").length : 0;
    const deletions = item.oldStr ? item.oldStr.split("\n").length : 0;
    return additions > 0 || deletions > 0 ? { additions, deletions } : null;
  }
  return null;
}

export function formatStepDuration(
  startedAtMs: number | null,
  completedAtMs: number | null,
): string | null {
  if (startedAtMs === null || completedAtMs === null) return null;
  const elapsedMs = completedAtMs - startedAtMs;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 1_000) return null;
  const totalSeconds = Math.floor(elapsedMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0) {
    return `${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
  }
  return `${String(seconds).padStart(2, "0")}s`;
}
