import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { computeContextBreakdown } from "./contextBreakdown.logic";

function makeSnapshot(overrides: Partial<ContextWindowSnapshot> = {}): ContextWindowSnapshot {
  const usedTokens = overrides.usedTokens ?? 50_000;
  const maxTokens = overrides.maxTokens === undefined ? 200_000 : overrides.maxTokens;
  const usedPercentage =
    maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
  return {
    usedTokens,
    totalProcessedTokens: null,
    maxTokens,
    remainingTokens: maxTokens !== null ? Math.max(0, maxTokens - usedTokens) : null,
    usedPercentage,
    remainingPercentage: usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: 180_000,
    cost: null,
    updatedAt: "2026-12-08T12:00:00.000Z",
    ...overrides,
  };
}

function wrapItem(item: Record<string, unknown>): { readonly item: OrchestrationV2TurnItem } {
  return {
    item: {
      id: "turn-item:1",
      threadId: "thread:1",
      runId: "run:1",
      nodeId: "node:1",
      providerThreadId: "pt:active",
      providerTurnId: "turn:1",
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: "2026-12-08T12:00:00.000Z",
      completedAt: "2026-12-08T12:00:00.000Z",
      updatedAt: "2026-12-08T12:00:00.000Z",
      ...item,
    } as unknown as OrchestrationV2TurnItem,
  };
}

describe("computeContextBreakdown", () => {
  it("attributes unexplained context tokens to system & tools and reconciles exact totals", () => {
    const result = computeContextBreakdown({
      contextWindow: makeSnapshot({ usedTokens: 40_000, maxTokens: 200_000 }),
      activeProviderThreadId: "pt:active",
      visibleTurnItems: [
        wrapItem({
          id: "u1",
          type: "user_message",
          text: "x".repeat(4_000), // 1,000 tokens
          attachments: [{ type: "image" }], // 1,600 tokens
        }),
        wrapItem({
          id: "a1",
          type: "assistant_message",
          text: "y".repeat(8_000), // 2,000 tokens
          streaming: false,
        }),
        wrapItem({
          id: "c1",
          type: "command_execution",
          input: "pnpm test",
          output: "z".repeat(20_000), // ~5,003 tokens
        }),
        wrapItem({
          id: "t1",
          type: "dynamic_tool",
          toolName: "view_file",
          input: { path: "foo.ts" },
          output: "w".repeat(12_000), // ~3,000 tokens
        }),
      ],
    });

    expect(result).not.toBeNull();
    expect(result!.usedTokens).toBe(40_000);
    expect(result!.remainingTokens).toBe(160_000);
    expect(result!.usedPercentage).toBe(20);

    const sum = result!.categories.reduce((acc, c) => acc + c.tokens, 0);
    expect(sum).toBe(40_000);

    const byId = new Map(result!.categories.map((c) => [c.id, c]));
    expect(byId.get("user")?.tokens).toBe(1_000);
    expect(byId.get("attachments")?.tokens).toBe(1_600);
    expect(byId.get("assistant")?.tokens).toBe(2_000);
    expect(byId.get("commands")?.tokens).toBeGreaterThanOrEqual(5_000);
    expect(byId.get("tools")?.tokens).toBeGreaterThanOrEqual(3_000);
    expect(byId.get("system")?.tokens).toBeGreaterThan(25_000);

    // Heaviest item should be the large command output
    expect(result!.topItems[0]?.id).toBe("c1");
  });

  it("scales visible estimates proportionally when raw estimates exceed provider usedTokens", () => {
    const result = computeContextBreakdown({
      contextWindow: makeSnapshot({ usedTokens: 10_000, maxTokens: 100_000 }),
      activeProviderThreadId: "pt:active",
      visibleTurnItems: [
        wrapItem({
          id: "c1",
          type: "command_execution",
          input: "cat big.log",
          output: "a".repeat(80_000), // 20,000 raw tokens
        }),
        wrapItem({
          id: "a1",
          type: "assistant_message",
          text: "b".repeat(80_000), // 20,000 raw tokens
          streaming: false,
        }),
      ],
    });

    expect(result).not.toBeNull();
    const sum = result!.categories.reduce((acc, c) => acc + c.tokens, 0);
    expect(sum).toBe(10_000);
    expect(result!.categories.find((c) => c.id === "system")).toBeUndefined();
  });

  it("ignores items before the latest completed compaction and items from retired provider threads", () => {
    const result = computeContextBreakdown({
      contextWindow: makeSnapshot({ usedTokens: 12_000, maxTokens: 200_000 }),
      activeProviderThreadId: "pt:active",
      visibleTurnItems: [
        wrapItem({
          id: "old-retired",
          providerThreadId: "pt:old",
          type: "command_execution",
          input: "old cmd",
          output: "q".repeat(40_000),
        }),
        wrapItem({
          id: "pre-compact",
          type: "command_execution",
          input: "before compaction",
          output: "p".repeat(40_000),
        }),
        wrapItem({
          id: "comp1",
          type: "compaction",
          status: "completed",
          summary: "s".repeat(8_000), // 2,000 tokens
          afterTokenCount: 2_000,
        }),
        wrapItem({
          id: "post-compact",
          type: "user_message",
          text: "u".repeat(4_000), // 1,000 tokens
          attachments: [],
        }),
      ],
    });

    expect(result).not.toBeNull();
    const byId = new Map(result!.categories.map((c) => [c.id, c]));
    expect(byId.get("commands")).toBeUndefined();
    expect(byId.get("compacted")?.tokens).toBe(2_000);
    expect(byId.get("user")?.tokens).toBe(1_000);
    expect(byId.get("system")?.tokens).toBe(9_000);
  });
});
