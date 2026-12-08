import { describe, expect, it } from "vite-plus/test";

import type { TimelineWorkEntry } from "./timelineRowContext";
import {
  extractCommandDescription,
  extractCommandSegments,
  extractFileChangeDiffCounts,
  extractReadFilePath,
  extractReadLineRange,
  formatStepDuration,
  stripShellCommandWrapper,
} from "./TimelineWorkEntryRow.logic";

function baseEntry(overrides: Partial<TimelineWorkEntry> = {}): TimelineWorkEntry {
  return {
    id: "work-1",
    createdAt: "2026-12-08T10:00:00.000Z",
    label: "Ran command",
    tone: "tool",
    ...overrides,
  };
}

describe("stripShellCommandWrapper", () => {
  it("unwraps bash/sh/zsh -lc single- and double-quoted commands", () => {
    expect(stripShellCommandWrapper("bash -lc 'git status && git diff'")).toBe(
      "git status && git diff",
    );
    expect(stripShellCommandWrapper('/bin/zsh -c "pnpm --filter t3 build"')).toBe(
      "pnpm --filter t3 build",
    );
    expect(stripShellCommandWrapper("git status")).toBe("git status");
  });
});

describe("extractCommandSegments", () => {
  it("extracts concise shell command pipeline tokens", () => {
    const result = extractCommandSegments(
      "bash -lc 'echo checking && git status && git fetch origin && git log -n 5 && git diff --stat'",
    );
    expect(result).toEqual({
      segments: ["echo", "git status", "git fetch", "git log", "git diff"],
      truncated: false,
    });
  });

  it("handles flags before subcommands and env assignments", () => {
    const result = extractCommandSegments(
      "NODE_ENV=test pnpm --filter @t3tools/web build && git -C /repo show HEAD",
    );
    expect(result).toEqual({
      segments: ["pnpm build", "git show"],
      truncated: false,
    });
  });

  it("marks truncated when exceeding maxSegments", () => {
    const result = extractCommandSegments("echo 1; echo 2; echo 3; echo 4", 2);
    expect(result).toEqual({
      segments: ["echo", "echo"],
      truncated: true,
    });
  });
});

describe("extractCommandDescription", () => {
  it("returns descriptive titles and ignores generic or duplicate command labels", () => {
    expect(
      extractCommandDescription(
        baseEntry({
          label: "Check ~/agy-harness git status",
          command: "git status && git diff",
        }),
      ),
    ).toBe("Check ~/agy-harness git status");

    expect(
      extractCommandDescription(
        baseEntry({
          label: "Ran command",
          command: "git status",
        }),
      ),
    ).toBeNull();

    expect(
      extractCommandDescription(
        baseEntry({
          label: "Ran git status",
          command: "git status",
        }),
      ),
    ).toBeNull();
  });
});

describe("extractReadFilePath and extractReadLineRange", () => {
  it("formats workspace-relative paths and line ranges from Read tool inputs", () => {
    const entry = baseEntry({
      label: "Read /repo/package.json",
      toolData: {
        input: {
          file_path: "/repo/package.json",
          start_line: 1,
          end_line: 80,
        },
      },
    });
    expect(extractReadFilePath(entry, "/repo")).toBe("repo/package.json");
    expect(extractReadLineRange(entry)).toBe("lines 1-80");
  });

  it("handles offset and limit style Read inputs", () => {
    const entry = baseEntry({
      label: "Read /repo/src/app.ts",
      toolData: {
        input: {
          path: "/repo/src/app.ts",
          offset: 10,
          limit: 25,
        },
      },
    });
    expect(extractReadFilePath(entry, "/repo")).toBe("repo/src/app.ts");
    expect(extractReadLineRange(entry)).toBe("lines 10-34");
  });
});

describe("extractFileChangeDiffCounts", () => {
  it("counts unified diff additions and deletions when explicit counters are absent", () => {
    const entry = baseEntry({
      projectedItem: {
        sourceThreadId: "thread-1",
        sourceItemId: "item-1",
        visibility: "visible",
        item: {
          type: "file_change",
          fileName: "src/app.ts",
          diffStr: [
            "--- a/src/app.ts",
            "+++ b/src/app.ts",
            "@@ -1,2 +1,3 @@",
            "-const a = 1;",
            "+const a = 2;",
            "+const b = 3;",
          ].join("\n"),
        },
      } as unknown as NonNullable<TimelineWorkEntry["projectedItem"]>,
    });
    expect(extractFileChangeDiffCounts(entry)).toEqual({ additions: 2, deletions: 1 });
  });
});

describe("formatStepDuration", () => {
  it("formats elapsed durations of at least one second", () => {
    expect(formatStepDuration(1000, 1500)).toBeNull();
    expect(formatStepDuration(1000, 3500)).toBe("02s");
    expect(formatStepDuration(0, 126_000)).toBe("02m 06s");
  });
});
