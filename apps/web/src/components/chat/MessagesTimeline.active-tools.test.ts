import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { deriveMessagesTimelineRows, liveWorkEntryLabel } from "./MessagesTimeline.logic";

describe("long active tool groups", () => {
  it.each([false, true])(
    "preserves chronological order and the latest activity, expanded=%s",
    (expanded) => {
      const runId = RunId.make("long-active-run");
      const createdAt = "2026-10-12T00:00:00Z";
      const timelineEntries = Array.from({ length: 1_000 }, (_, index) => ({
        id: `work-entry-${index}`,
        kind: "work" as const,
        createdAt,
        entry: {
          id: `work-${index}`,
          createdAt,
          runId,
          label: `Tool ${index}`,
          tone: index % 2 === 0 ? ("thinking" as const) : ("tool" as const),
          itemType: index % 2 === 0 ? ("reasoning" as const) : ("command_execution" as const),
          ...(index % 2 === 0 ? { detail: `Thought ${index}` } : {}),
          toolLifecycleStatus: index === 999 ? ("inProgress" as const) : ("completed" as const),
        },
      }));
      const rows = deriveMessagesTimelineRows({
        timelineEntries,
        isWorking: true,
        runningRunId: runId,
        activeTurnStartedAt: createdAt,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
        expandedWorkGroupIds: new Set(expanded ? ["work-group:work-entry-0"] : []),
      });
      const live = rows.find((row) => row.kind === "work-live");
      expect(live).toBeDefined();
      expect(live?.entry.id).toBe("work-999");
      expect(live && liveWorkEntryLabel(live.entry, undefined, live.active)).toContain("999");
      expect(live?.thought?.id).toBe("work-998");
      expect(live?.groupedEntries.map(({ id }) => id)).toEqual(
        timelineEntries.map(({ entry }) => entry.id),
      );
      expect(live?.groupId).toBe("work-group:work-entry-0");
      const details = rows.filter((row) => row.kind === "work");
      expect(details).toHaveLength(expanded ? 1 : 0);
      if (expanded) {
        expect(details[0]?.groupedEntries).toEqual(live?.groupedEntries);
      }
    },
  );
});

describe("stepByStep mode", () => {
  it("emits individual chronological tool rows live while working and keeps them visible after completion", () => {
    const runId = RunId.make("step-run");
    const createdAt = "2026-12-08T10:00:00Z";
    const timelineEntries = [
      {
        id: "step-1",
        kind: "work" as const,
        createdAt,
        entry: {
          id: "step-1",
          createdAt,
          runId,
          label: "Check git status",
          command: "git status",
          tone: "tool" as const,
          itemType: "command_execution" as const,
          toolLifecycleStatus: "completed" as const,
        },
      },
      {
        id: "step-2",
        kind: "work" as const,
        createdAt,
        entry: {
          id: "step-2",
          createdAt,
          runId,
          label: "Read package.json",
          tone: "tool" as const,
          itemType: "dynamic_tool" as const,
          toolLifecycleStatus: "inProgress" as const,
        },
      },
    ];

    const liveRows = deriveMessagesTimelineRows({
      timelineEntries,
      isWorking: true,
      runningRunId: runId,
      activeTurnStartedAt: createdAt,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      toolCallVisibility: "showAll",
      stepByStep: true,
    });

    expect(liveRows.some((row) => row.kind === "work-live")).toBe(false);
    expect(liveRows.some((row) => row.kind === "work-toggle")).toBe(false);
    const liveWorkRows = liveRows.filter((row) => row.kind === "work");
    expect(liveWorkRows.map((row) => row.id)).toEqual(["step-1", "step-2"]);

    const completedRows = deriveMessagesTimelineRows({
      timelineEntries: [
        timelineEntries[0]!,
        {
          ...timelineEntries[1]!,
          entry: { ...timelineEntries[1]!.entry, toolLifecycleStatus: "completed" as const },
        },
      ],
      isWorking: false,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      toolCallVisibility: "showAll",
      stepByStep: true,
    });

    expect(completedRows.some((row) => row.kind === "turn-fold")).toBe(false);
    expect(completedRows.some((row) => row.kind === "work-toggle")).toBe(false);
    const completedWorkRows = completedRows.filter((row) => row.kind === "work");
    expect(completedWorkRows.map((row) => row.id)).toEqual(["step-1", "step-2"]);
  });
});
