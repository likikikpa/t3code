import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

export type ContextCategoryId =
  | "system"
  | "compacted"
  | "user"
  | "attachments"
  | "assistant"
  | "reasoning"
  | "tools"
  | "commands"
  | "subagents";

export type ContextHeavyItemKind =
  | "user"
  | "attachments"
  | "assistant"
  | "plan"
  | "reasoning"
  | "command"
  | "tool"
  | "edit"
  | "file_search"
  | "web_search"
  | "subagent"
  | "handoff"
  | "compaction";

export interface ContextCategoryRow {
  readonly id: ContextCategoryId;
  readonly tokens: number;
  /** Share of the total context window (0-100), or null when maxTokens is unknown. */
  readonly windowPct: number | null;
  /** Share of currently used tokens (0-100). */
  readonly usedPct: number;
  readonly itemCount: number;
}

export interface ContextHeavyItem {
  readonly id: string;
  readonly category: ContextCategoryId;
  readonly kind: ContextHeavyItemKind;
  readonly detail: string | null;
  readonly count: number | null;
  readonly tokens: number;
}

export interface ContextBreakdownSummary {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly remainingTokens: number | null;
  readonly usedPercentage: number | null;
  readonly autoCompactThreshold: number | null;
  readonly isEstimated: boolean;
  readonly categories: ReadonlyArray<ContextCategoryRow>;
  readonly topItems: ReadonlyArray<ContextHeavyItem>;
  readonly cachedInputTokens: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningOutputTokens: number | null;
}

const CHARS_PER_TOKEN = 4;
const ESTIMATED_IMAGE_TOKENS = 1_600;
const ESTIMATED_DEFAULT_FILE_TOKENS = 1_200;
const MAX_SINGLE_FILE_ESTIMATE = 40_000;

export function estimateTextTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function estimateUnknownTokens(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return estimateTextTokens(value);
  if (typeof value === "number" || typeof value === "boolean") return 1;
  try {
    const serialized = JSON.stringify(value);
    return serialized ? Math.ceil(serialized.length / CHARS_PER_TOKEN) : 0;
  } catch {
    return 0;
  }
}

function truncateDetail(raw: string | null | undefined, maxLen = 40): string | null {
  if (!raw) return null;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.length <= maxLen ? collapsed : `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function estimateAttachmentTokens(
  attachments: ReadonlyArray<{ readonly type?: string; readonly sizeBytes?: number }> | undefined,
): number {
  if (!attachments || attachments.length === 0) return 0;
  let total = 0;
  for (const attachment of attachments) {
    if (attachment.type === "image") {
      total += ESTIMATED_IMAGE_TOKENS;
    } else if (typeof attachment.sizeBytes === "number" && attachment.sizeBytes > 0) {
      total += Math.min(
        MAX_SINGLE_FILE_ESTIMATE,
        Math.max(100, Math.ceil(attachment.sizeBytes / CHARS_PER_TOKEN)),
      );
    } else {
      total += ESTIMATED_DEFAULT_FILE_TOKENS;
    }
  }
  return total;
}

const CATEGORY_ORDER: ReadonlyArray<ContextCategoryId> = [
  "system",
  "compacted",
  "user",
  "attachments",
  "assistant",
  "reasoning",
  "tools",
  "commands",
  "subagents",
];

/**
 * Reconciles visible turn-item token estimates against `contextWindow.usedTokens`:
 * excess goes to `system`, and overestimates scale proportionally.
 */
export function computeContextBreakdown(input: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly visibleTurnItems: ReadonlyArray<{ readonly item: OrchestrationV2TurnItem }>;
  readonly activeProviderThreadId?: string | null;
}): ContextBreakdownSummary | null {
  const { contextWindow, visibleTurnItems, activeProviderThreadId } = input;

  // Filter items belonging to the active provider thread (if known).
  const activeItems = visibleTurnItems
    .map((entry) => entry.item)
    .filter((item) => {
      if (!activeProviderThreadId) return true;
      if (item.providerThreadId === null || item.providerThreadId === undefined) return true;
      return item.providerThreadId === activeProviderThreadId;
    });

  // Items prior to the latest completed compaction are no longer in raw live context.
  let compactionStartIndex = 0;
  for (let i = activeItems.length - 1; i >= 0; i -= 1) {
    const item = activeItems[i];
    if (item?.type === "compaction" && item.status === "completed") {
      compactionStartIndex = i;
      break;
    }
  }
  const liveItems = activeItems.slice(compactionStartIndex);

  const rawTokens: Record<ContextCategoryId, number> = {
    system: 0,
    compacted: 0,
    user: 0,
    attachments: 0,
    assistant: 0,
    reasoning: 0,
    tools: 0,
    commands: 0,
    subagents: 0,
  };
  const itemCounts: Record<ContextCategoryId, number> = {
    system: 0,
    compacted: 0,
    user: 0,
    attachments: 0,
    assistant: 0,
    reasoning: 0,
    tools: 0,
    commands: 0,
    subagents: 0,
  };

  const heavyCandidates: Array<ContextHeavyItem> = [];

  const record = (
    category: ContextCategoryId,
    tokens: number,
    heavy?: {
      readonly id: string;
      readonly kind: ContextHeavyItemKind;
      readonly detail?: string | null;
      readonly count?: number | null;
    },
  ) => {
    if (tokens <= 0) return;
    rawTokens[category] += tokens;
    itemCounts[category] += 1;
    if (heavy && tokens >= 300) {
      heavyCandidates.push({
        id: heavy.id,
        category,
        kind: heavy.kind,
        detail: heavy.detail ?? null,
        count: heavy.count ?? null,
        tokens,
      });
    }
  };

  for (const item of liveItems) {
    switch (item.type) {
      case "user_message": {
        const textTok = estimateTextTokens(item.text);
        if (textTok > 0) {
          record("user", textTok, {
            id: item.id,
            kind: "user",
            detail: truncateDetail(item.text),
          });
        }
        const attachTok =
          estimateAttachmentTokens(item.attachments) + estimateUnknownTokens(item.context);
        if (attachTok > 0) {
          record("attachments", attachTok, {
            id: `${item.id}:att`,
            kind: "attachments",
            count: item.attachments.length > 0 ? item.attachments.length : null,
          });
        }
        break;
      }
      case "assistant_message": {
        const textTok = estimateTextTokens(item.text);
        if (textTok > 0) {
          record("assistant", textTok, {
            id: item.id,
            kind: "assistant",
            detail: truncateDetail(item.text),
          });
        }
        const attachTok = estimateAttachmentTokens(item.attachments);
        if (attachTok > 0) {
          record("attachments", attachTok);
        }
        break;
      }
      case "proposed_plan": {
        const tok = estimateTextTokens(item.markdown);
        if (tok > 0) {
          record("assistant", tok, {
            id: item.id,
            kind: "plan",
            detail: truncateDetail(item.title, 36),
          });
        }
        break;
      }
      case "reasoning": {
        const tok = estimateTextTokens(item.text);
        if (tok > 0) {
          record("reasoning", tok, {
            id: item.id,
            kind: "reasoning",
          });
        }
        break;
      }
      case "command_execution": {
        const tok =
          estimateTextTokens(item.input) +
          estimateTextTokens(item.output) +
          estimateTextTokens(item.title);
        if (tok > 0) {
          record("commands", tok, {
            id: item.id,
            kind: "command",
            detail: truncateDetail(item.input || item.title, 38),
          });
        }
        break;
      }
      case "dynamic_tool": {
        const tok =
          estimateTextTokens(item.toolName) +
          estimateTextTokens(item.title) +
          estimateUnknownTokens(item.input) +
          estimateUnknownTokens(item.output);
        if (tok > 0) {
          record("tools", tok, {
            id: item.id,
            kind: "tool",
            detail: truncateDetail(item.toolName ?? item.title, 38),
          });
        }
        break;
      }
      case "file_change": {
        const tok =
          estimateTextTokens(item.fileName) +
          estimateTextTokens(item.diffStr) +
          estimateTextTokens(item.oldStr) +
          estimateTextTokens(item.newStr) +
          estimateUnknownTokens(item.changes);
        if (tok > 0) {
          record("tools", tok, {
            id: item.id,
            kind: "edit",
            detail: truncateDetail(item.fileName, 34),
          });
        }
        break;
      }
      case "file_search": {
        const tok = estimateTextTokens(item.pattern) + estimateUnknownTokens(item.results);
        if (tok > 0) {
          record("tools", tok, {
            id: item.id,
            kind: "file_search",
            detail: truncateDetail(item.pattern, 32),
          });
        }
        break;
      }
      case "web_search": {
        const tok = estimateUnknownTokens(item.patterns) + estimateUnknownTokens(item.results);
        if (tok > 0) {
          record("tools", tok, {
            id: item.id,
            kind: "web_search",
          });
        }
        break;
      }
      case "subagent": {
        const tok =
          estimateTextTokens(item.prompt) +
          estimateTextTokens(item.result) +
          estimateTextTokens(item.progress);
        if (tok > 0) {
          record("subagents", tok, {
            id: item.id,
            kind: "subagent",
            detail: truncateDetail(item.title, 30),
          });
        }
        break;
      }
      case "handoff": {
        const tok = estimateTextTokens(item.summary);
        if (tok > 0) {
          record("compacted", tok, {
            id: item.id,
            kind: "handoff",
          });
        }
        break;
      }
      case "compaction": {
        const summaryTok = estimateTextTokens(item.summary);
        const reportedAfter =
          typeof item.afterTokenCount === "number" && item.afterTokenCount > 0
            ? item.afterTokenCount
            : 0;
        const tok = summaryTok > 0 ? summaryTok : reportedAfter;
        if (tok > 0) {
          record("compacted", tok, {
            id: item.id,
            kind: "compaction",
          });
        }
        break;
      }
      default:
        break;
    }
  }

  // If no reasoning turn items exist but the provider reported reasoning tokens, surface them.
  if (
    rawTokens.reasoning === 0 &&
    contextWindow?.reasoningOutputTokens !== null &&
    contextWindow?.reasoningOutputTokens !== undefined &&
    contextWindow.reasoningOutputTokens > 0
  ) {
    rawTokens.reasoning = contextWindow.reasoningOutputTokens;
    itemCounts.reasoning = 1;
  }

  const visibleRawSum =
    rawTokens.compacted +
    rawTokens.user +
    rawTokens.attachments +
    rawTokens.assistant +
    rawTokens.reasoning +
    rawTokens.tools +
    rawTokens.commands +
    rawTokens.subagents;

  const reportedUsed =
    contextWindow !== null &&
    Number.isFinite(contextWindow.usedTokens) &&
    contextWindow.usedTokens >= 0
      ? Math.round(contextWindow.usedTokens)
      : null;

  if (reportedUsed === null && visibleRawSum === 0) {
    return null;
  }

  const finalTokens: Record<ContextCategoryId, number> = { ...rawTokens };
  let scale = 1;

  if (reportedUsed !== null) {
    if (reportedUsed === 0) {
      for (const id of CATEGORY_ORDER) {
        finalTokens[id] = 0;
      }
    } else if (visibleRawSum === 0) {
      finalTokens.system = reportedUsed;
      itemCounts.system = 1;
    } else if (reportedUsed >= visibleRawSum) {
      finalTokens.system = reportedUsed - visibleRawSum;
      itemCounts.system = finalTokens.system > 0 ? 1 : 0;
    } else {
      // Scale visible estimates proportionally to fit the provider's exact usedTokens.
      scale = reportedUsed / visibleRawSum;
      let running = 0;
      const nonZeroIds = CATEGORY_ORDER.filter((id) => id !== "system" && rawTokens[id] > 0);
      for (let i = 0; i < nonZeroIds.length; i += 1) {
        const id = nonZeroIds[i]!;
        if (i === nonZeroIds.length - 1) {
          finalTokens[id] = Math.max(0, reportedUsed - running);
        } else {
          const scaled = Math.round(rawTokens[id] * scale);
          finalTokens[id] = scaled;
          running += scaled;
        }
      }
      finalTokens.system = 0;
    }
  }

  const usedTokens = reportedUsed ?? visibleRawSum;
  const maxTokens =
    contextWindow?.maxTokens !== null &&
    contextWindow?.maxTokens !== undefined &&
    contextWindow.maxTokens > 0
      ? Math.round(contextWindow.maxTokens)
      : null;
  const remainingTokens = maxTokens !== null ? Math.max(0, maxTokens - usedTokens) : null;
  const usedPercentage =
    maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;

  const categories: Array<ContextCategoryRow> = [];
  for (const id of CATEGORY_ORDER) {
    const tokens = finalTokens[id];
    if (tokens <= 0) continue;
    categories.push({
      id,
      tokens,
      windowPct: maxTokens !== null && maxTokens > 0 ? (tokens / maxTokens) * 100 : null,
      usedPct: usedTokens > 0 ? (tokens / usedTokens) * 100 : 0,
      itemCount: itemCounts[id],
    });
  }

  categories.sort((a, b) => b.tokens - a.tokens);

  const topItems: ReadonlyArray<ContextHeavyItem> = heavyCandidates
    .map((candidate) => ({
      ...candidate,
      tokens: Math.round(candidate.tokens * scale),
    }))
    .filter((candidate) => candidate.tokens >= 500)
    .toSorted((a, b) => b.tokens - a.tokens)
    .slice(0, 4);

  return {
    usedTokens,
    maxTokens,
    remainingTokens,
    usedPercentage,
    autoCompactThreshold: contextWindow?.autoCompactThreshold ?? null,
    isEstimated: reportedUsed === null,
    categories,
    topItems,
    cachedInputTokens: contextWindow?.cachedInputTokens ?? null,
    inputTokens: contextWindow?.inputTokens ?? null,
    outputTokens: contextWindow?.outputTokens ?? null,
    reasoningOutputTokens: contextWindow?.reasoningOutputTokens ?? null,
  };
}
