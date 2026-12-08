import { describe, expect, it } from "vite-plus/test";
import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";

import {
  isAntigravityAcpRegistryTarget,
  normalizeAntigravityRegistryToolCall,
} from "./antigravityAcp.ts";

describe("isAntigravityAcpRegistryTarget", () => {
  it("matches agy-harness instance IDs and local agy binaries", () => {
    expect(
      isAntigravityAcpRegistryTarget("agy-harness", {
        source: "local",
        agentId: "",
        commandPath: "/usr/bin/python3",
        commandArgs: ["/home/user/agy-harness/agy", "acp-bridge"],
      }),
    ).toBe(true);

    expect(
      isAntigravityAcpRegistryTarget("custom-local", {
        source: "local",
        agentId: "",
        commandPath: "C:\\Users\\dev\\.local\\bin\\agy.cmd",
        commandArgs: ["acp-bridge"],
      }),
    ).toBe(true);

    expect(
      isAntigravityAcpRegistryTarget("custom-local", {
        source: "local",
        agentId: "",
        commandPath: "C:\\Python312\\python.exe",
        commandArgs: ["C:\\repo\\agy-harness\\agy", "acp-bridge"],
      }),
    ).toBe(true);
  });

  it("does not match unrelated ACP agents", () => {
    expect(
      isAntigravityAcpRegistryTarget("devin", {
        source: "registry",
        agentId: "devin",
        commandPath: "",
        commandArgs: [],
      }),
    ).toBe(false);

    expect(
      isAntigravityAcpRegistryTarget("local-claude", {
        source: "local",
        agentId: "",
        commandPath: "/usr/local/bin/claude-agent-acp",
        commandArgs: [],
      }),
    ).toBe(false);
  });
});

describe("normalizeAntigravityRegistryToolCall", () => {
  it("extracts CommandLine, Cwd, toolSummary, output, and flips non-zero exit to failed", () => {
    const toolCall: AcpToolCallState = {
      toolCallId: "call-1",
      kind: "execute",
      title: "run_command",
      status: "completed",
      data: {
        rawInput: {
          CommandLine: "git status && git diff --stat",
          Cwd: "/home/dev/project",
          toolSummary: "Check git status and diff",
        },
        rawOutput: {
          exitCode: 1,
          combinedOutput: "fatal: not a git repository",
        },
      },
    };

    const normalized = normalizeAntigravityRegistryToolCall(toolCall);
    expect(normalized.command).toBe("git status && git diff --stat");
    expect(normalized.detail).toBe("git status && git diff --stat");
    expect(normalized.title).toBe("Check git status and diff");
    expect(normalized.status).toBe("failed");
    expect(normalized.data.command).toBe("git status && git diff --stat");
    expect(normalized.data.cwd).toBe("/home/dev/project");
    expect(normalized.data.item).toEqual({
      command: "git status && git diff --stat",
      cwd: "/home/dev/project",
      aggregatedOutput: "fatal: not a git repository",
      exitCode: 1,
    });
  });

  it("preserves non-generic titles and keeps exitCode 0 completed", () => {
    const toolCall: AcpToolCallState = {
      toolCallId: "call-2",
      kind: "execute",
      title: "Build server bundle",
      status: "completed",
      data: {
        rawInput: {
          command_line: "pnpm --filter t3 build:bundle",
        },
        rawOutput: {
          exit_code: 0,
          formatted_output: "Build succeeded",
        },
      },
    };

    const normalized = normalizeAntigravityRegistryToolCall(toolCall);
    expect(normalized.title).toBe("Build server bundle");
    expect(normalized.command).toBe("pnpm --filter t3 build:bundle");
    expect(normalized.status).toBe("completed");
  });
});
