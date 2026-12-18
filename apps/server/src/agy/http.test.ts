import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import {
  ProviderSessionId,
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type UsageSummary,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "vite-plus/test";

import { parseAgyFailoverOutput } from "./failover.ts";
import {
  aggregateAgySpendSummary,
  buildAgyCommandInvocation,
  extractGraphNativeSubagents,
} from "./http.ts";
import {
  clearAgyThreadAccountCacheForTests,
  makePinnedCodexSessionId,
  makeSharedCodexAccountSessionId,
  parsePinnedCodexProfile,
  prepareAgyCodexShadowHome,
  readCodexAuthAccountId,
  readPinnedCodexAccountForThread,
  readSharedCodexAccountIdForSession,
} from "./threadAccounts.ts";

describe("extractGraphNativeSubagents", () => {
  it("extracts Antigravity invoke_subagent batches and deduplicates against projected subagents", () => {
    const threadId = "b9de4163-2848-4688-9e6a-ca727a1e7d78";
    const result = extractGraphNativeSubagents({
      projectedRows: [
        {
          subagent_id: "proj-sub-1",
          thread_id: "other-thread",
          status: "running",
          started_at: "2026-12-07T14:00:00.000Z",
          completed_at: null,
          updated_at: "2026-12-07T14:01:00.000Z",
          payload_json: JSON.stringify({
            role: "Codebase Researcher",
            agentType: "research",
            model: "gemini-4-hydrogen",
            prompt: "Inspect the server routes",
          }),
        },
      ],
      toolRows: [
        {
          turn_item_id: "turn-item-1",
          thread_id: threadId,
          status: "completed",
          updated_at: "2026-12-07T14:40:31.255Z",
          payload_json: JSON.stringify({
            title: "Running invoke_subagent",
            toolName: "Running invoke_subagent",
            startedAt: "2026-12-07T14:40:31.185Z",
            completedAt: "2026-12-07T14:40:31.255Z",
            input: {
              Subagents: [
                {
                  Model: "inherit",
                  Role: "Viral TikTok Scenarist",
                  TypeName: "tiktok_scenarist",
                  Prompt: "Design a viral 9:16 TikTok scenario for geni4.",
                },
              ],
            },
          }),
        },
        {
          turn_item_id: "turn-item-2",
          thread_id: threadId,
          status: "completed",
          updated_at: "2026-12-07T14:50:20.281Z",
          payload_json: JSON.stringify({
            title: "Running invoke_subagent",
            toolName: "Running invoke_subagent",
            startedAt: "2026-12-07T14:50:20.159Z",
            completedAt: "2026-12-07T14:50:20.281Z",
            input: {
              Subagents: [
                {
                  Model: "flash",
                  Role: "Voxel Video & Banner Compositor",
                  TypeName: "voxel_video_producer",
                  Prompt: "Build and render the 9:16 vertical voxel video.",
                },
                {
                  Model: "inherit",
                  Role: "Audio SFX & ElevenLabs Designer",
                  TypeName: "audio_sfx_designer",
                  Prompt: "Synthesize synchronized soundtrack & SFX.",
                },
              ],
            },
          }),
        },
        {
          // Duplicate of projected subagent on other-thread should be ignored
          turn_item_id: "turn-item-dup",
          thread_id: "other-thread",
          status: "completed",
          updated_at: "2026-12-07T14:02:00.000Z",
          payload_json: JSON.stringify({
            title: "Running invoke_subagent",
            toolName: "Running invoke_subagent",
            input: {
              Subagents: [{ Role: "Codebase Researcher", TypeName: "research", Model: "inherit" }],
            },
          }),
        },
      ],
    });

    expect(result).toHaveLength(4);
    expect(result[0]).toMatchObject({
      id: "proj-sub-1",
      parentThreadId: "other-thread",
      role: "Codebase Researcher",
      model: "gemini-4-hydrogen",
      source: "projection",
    });

    const promoSubs = result.filter((entry) => entry.parentThreadId === threadId);
    expect(promoSubs.map((entry) => entry.role)).toEqual([
      "Viral TikTok Scenarist",
      "Voxel Video & Banner Compositor",
      "Audio SFX & ElevenLabs Designer",
    ]);
    expect(promoSubs[0]?.model).toBeNull();
    expect(promoSubs[1]?.model).toBe("flash");
    expect(promoSubs[2]?.typeName).toBe("audio_sfx_designer");
  });

  it("propagates active run_status, prefers the latest invocation per role, and marks killed subagents cancelled", () => {
    const threadId = "voxel-thread";
    const result = extractGraphNativeSubagents({
      projectedRows: [],
      toolRows: [
        {
          turn_item_id: "old-run-item",
          thread_id: threadId,
          run_id: "run-1",
          run_status: "cancelled",
          status: "completed",
          updated_at: "2026-12-07T15:05:00.000Z",
          payload_json: JSON.stringify({
            title: "Running invoke_subagent",
            input: {
              Subagents: [{ Role: "Video Producer", TypeName: "video", Model: "inherit" }],
            },
          }),
        },
        {
          turn_item_id: "active-run-item",
          thread_id: threadId,
          run_id: "run-2",
          run_status: "running",
          status: "completed",
          updated_at: "2026-12-07T15:20:00.000Z",
          payload_json: JSON.stringify({
            title: "Running invoke_subagent",
            input: {
              Subagents: [{ Role: "Video Producer", TypeName: "video", Model: "flash" }],
            },
          }),
        },
        {
          turn_item_id: "killed-run-item",
          thread_id: "killed-thread",
          run_id: "run-k",
          run_status: "running",
          status: "completed",
          updated_at: "2026-12-07T15:21:00.000Z",
          payload_json: JSON.stringify({
            title: "Running invoke_subagent",
            input: {
              Subagents: [{ Role: "Stopped Helper", TypeName: "research", Model: "inherit" }],
            },
          }),
        },
        {
          turn_item_id: "kill-all-item",
          thread_id: "killed-thread",
          run_id: "run-k",
          run_status: "running",
          status: "completed",
          updated_at: "2026-12-07T15:22:00.000Z",
          payload_json: JSON.stringify({
            title: "Running manage_subagents",
            input: { Action: "kill_all" },
          }),
        },
      ],
    });

    const videoSub = result.find((entry) => entry.role === "Video Producer");
    expect(videoSub).toMatchObject({
      id: "active-run-item:subagent:0",
      status: "running",
      model: "flash",
      completedAt: null,
    });

    const killedSub = result.find((entry) => entry.role === "Stopped Helper");
    expect(killedSub?.status).toBe("cancelled");
  });
});

describe("buildAgyCommandInvocation", () => {
  it("runs directly on Linux/macOS", () => {
    expect(
      buildAgyCommandInvocation({
        bin: "/home/user/.local/bin/agy",
        args: ["--no-color", "t3", "status"],
        platform: "linux",
      }),
    ).toEqual({
      command: "/home/user/.local/bin/agy",
      args: ["--no-color", "t3", "status"],
    });
  });

  it("invokes extensionless agy script via AGY_PYTHON on Windows", () => {
    expect(
      buildAgyCommandInvocation({
        bin: "C:\\Users\\me\\agy-harness\\agy",
        args: ["acp-bridge"],
        platform: "win32",
        env: { AGY_PYTHON: "C:\\Python312\\python.exe" },
      }),
    ).toEqual({
      command: "C:\\Python312\\python.exe",
      args: ["C:\\Users\\me\\agy-harness\\agy", "acp-bridge"],
    });
  });

  it("wraps .cmd shims and bare agy fallback via ComSpec on Windows", () => {
    expect(
      buildAgyCommandInvocation({
        bin: "C:\\Users\\me\\.local\\bin\\agy.cmd",
        args: ["--no-color", "t3", "status"],
        platform: "win32",
        env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      }),
    ).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", "C:\\Users\\me\\.local\\bin\\agy.cmd", "--no-color", "t3", "status"],
    });

    expect(
      buildAgyCommandInvocation({
        bin: "agy",
        args: ["status"],
        platform: "win32",
        env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      }),
    ).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", "agy", "status"],
    });
  });

  it("invokes .exe binaries directly on Windows", () => {
    expect(
      buildAgyCommandInvocation({
        bin: "C:\\Tools\\agy.exe",
        args: ["acp-bridge"],
        platform: "win32",
      }),
    ).toEqual({
      command: "C:\\Tools\\agy.exe",
      args: ["acp-bridge"],
    });
  });
});

describe("aggregateAgySpendSummary", () => {
  it("groups Gemini, GPT, and Antigravity-hosted Claude by family, computes blended/uncached totals, and fills empty days", () => {
    const summary: UsageSummary = {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: "2026-12-14T15:00:00.000Z",
      sinceDay: UsageDay.make("2026-12-12"),
      untilDay: UsageDay.make("2026-12-14"),
      timeZone: "UTC",
      pricing: {
        status: "fresh",
        source: "litellm",
        fetchedAt: "2026-12-14T15:00:00.000Z",
        knownModels: 1800,
      },
      sources: [],
      accessRequests: [],
      scanDurationMs: 42,
      buckets: [
        {
          day: UsageDay.make("2026-12-12"),
          provider: "antigravity",
          model: "gemini-4-neon-xhigh",
          totals: {
            uncachedInputTokens: 100_000,
            cachedInputTokens: 900_000,
            cacheCreationTokens: 0,
            outputTokens: 50_000,
            reasoningTokens: 10_000,
          },
          costUsd: 1.5,
          cacheSavingsUsd: 2.5,
          costSource: "modelPriced",
          records: 10,
          unpricedRecords: 0,
          sessions: 1,
        },
        {
          day: UsageDay.make("2026-12-14"),
          provider: "antigravity",
          model: "claude-opus-5-5",
          totals: {
            uncachedInputTokens: 50_000,
            cachedInputTokens: 450_000,
            cacheCreationTokens: 0,
            outputTokens: 20_000,
            reasoningTokens: 0,
          },
          costUsd: 2.0,
          cacheSavingsUsd: 3.0,
          costSource: "modelPriced",
          records: 5,
          unpricedRecords: 0,
          sessions: 1,
        },
        {
          day: UsageDay.make("2026-12-14"),
          provider: "codex",
          model: "gpt-6.3-astra",
          totals: {
            uncachedInputTokens: 200_000,
            cachedInputTokens: 200_000,
            cacheCreationTokens: 0,
            outputTokens: 30_000,
            reasoningTokens: 5_000,
          },
          costUsd: 1.0,
          cacheSavingsUsd: 0.5,
          costSource: "modelPriced",
          records: 8,
          unpricedRecords: 0,
          sessions: 1,
        },
      ],
    };

    const result = aggregateAgySpendSummary(summary, 3, 1_797_260_000_000);

    expect(result.totals.costUsd).toBeCloseTo(4.5, 6);
    expect(result.totals.cacheSavingsUsd).toBeCloseTo(6.0, 6);
    expect(result.totals.uncachedCostUsd).toBeCloseTo(10.5, 6);
    expect(result.totals.totalTokens).toBe(2_000_000);
    expect(result.totals.blendedPerMillionUsd).toBeCloseTo(2.25, 6);
    expect(result.totals.records).toBe(23);

    expect(result.today).toEqual({
      day: "2026-12-14",
      costUsd: 3.0,
      uncachedCostUsd: 6.5,
      totalTokens: 950_000,
    });

    expect(result.families.map((f) => [f.family, f.costUsd])).toEqual([
      ["claude", 2.0],
      ["gemini", 1.5],
      ["gpt", 1.0],
    ]);

    expect(result.daily.map((d) => d.day)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(result.daily[1]).toEqual({
      day: "2026-12-13",
      totalTokens: 0,
      costUsd: 0,
      uncachedCostUsd: 0,
      byFamily: { gemini: 0, gpt: 0, claude: 0, other: 0 },
    });
    expect(result.daily[2]?.byFamily).toEqual({
      gemini: 0,
      gpt: 1.0,
      claude: 2.0,
      other: 0,
    });
  });
});

describe("parseAgyFailoverOutput", () => {
  it("parses a switched failover response cleanly", () => {
    expect(
      parseAgyFailoverOutput({
        ok: true,
        family: "gpt",
        switched: true,
        previous_profile: "acct-a",
        next_profile: "acct-b",
        next_email: "b@example.com",
        codex_synced: true,
        reason: "switched",
      }),
    ).toEqual({
      switched: true,
      previousProfile: "acct-a",
      nextProfile: "acct-b",
      nextEmail: "b@example.com",
      codexSynced: true,
      reason: "switched",
    });
  });

  it("handles unchanged and malformed responses safely", () => {
    expect(
      parseAgyFailoverOutput({
        ok: true,
        switched: false,
        previous_profile: "acct-a",
        next_profile: "acct-a",
        reason: "above_cutoff",
      }),
    ).toEqual({
      switched: false,
      previousProfile: "acct-a",
      nextProfile: "acct-a",
      nextEmail: null,
      codexSynced: false,
      reason: "above_cutoff",
    });

    expect(parseAgyFailoverOutput(null)).toEqual({
      switched: false,
      previousProfile: null,
      nextProfile: null,
      nextEmail: null,
      codexSynced: false,
      reason: "invalid_response",
    });
  });
});

describe("AGY per-thread Codex account pinning", () => {
  it("encodes and parses pinned Codex providerSessionId values safely", () => {
    const base = ProviderSessionId.make("provider-session:codex");
    const pinned = makePinnedCodexSessionId(base, "acct-2");
    expect(pinned).toBe("provider-session:codex:agy:acct-2");
    expect(parsePinnedCodexProfile(pinned)).toBe("acct-2");
    expect(parsePinnedCodexProfile(base)).toBeNull();
    expect(parsePinnedCodexProfile("provider-session:codex:agy:../escape")).toBeNull();
  });

  effectIt.layer(NodeServices.layer)("pool.json lookup", (it) => {
    it.effect("reads pinned Codex profiles from pool.json only when auth.json exists", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "agy-thread-pin-test-",
        });
        clearAgyThreadAccountCacheForTests();
        const env = { AGY_CONFIG_DIR: tmpDir };
        yield* fileSystem.makeDirectory(path.join(tmpDir, "codex_profiles", "acct-2"), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(
          path.join(tmpDir, "codex_profiles", "acct-2", "auth.json"),
          JSON.stringify({ tokens: { account_id: "acct-2" } }),
        );
        yield* fileSystem.writeFileString(
          path.join(tmpDir, "pool.json"),
          JSON.stringify({
            thread_accounts: {
              "thread-pinned": { codex: "acct-2", google: "g-1" },
              "thread-missing-auth": { codex: "acct-missing" },
              "thread-google-only": { google: "g-1" },
            },
          }),
        );

        expect(
          yield* readPinnedCodexAccountForThread({
            fileSystem,
            path,
            threadId: "thread-pinned",
            env,
          }),
        ).toBe("acct-2");
        expect(
          yield* readPinnedCodexAccountForThread({
            fileSystem,
            path,
            threadId: "thread-missing-auth",
            env,
          }),
        ).toBeNull();
        expect(
          yield* readPinnedCodexAccountForThread({
            fileSystem,
            path,
            threadId: "thread-google-only",
            env,
          }),
        ).toBeNull();
        expect(
          yield* readPinnedCodexAccountForThread({
            fileSystem,
            path,
            threadId: "thread-unpinned",
            env,
          }),
        ).toBeNull();
        clearAgyThreadAccountCacheForTests();
      }),
    );

    it.effect("materializes a shadow home from codex_profiles/<profile>/auth.json", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "agy-codex-shadow-test-",
        });
        const sharedHome = path.join(tmpDir, "shared-codex-home");
        yield* fileSystem.makeDirectory(sharedHome, { recursive: true });
        yield* fileSystem.makeDirectory(path.join(tmpDir, "codex_profiles", "acct-2"), {
          recursive: true,
        });
        const expectedAuth = JSON.stringify({
          tokens: { account_id: "acct-2-live", access_token: "tok-2" },
          last_refresh: "2026-12-16T10:00:00Z",
        });
        yield* fileSystem.writeFileString(
          path.join(tmpDir, "codex_profiles", "acct-2", "auth.json"),
          expectedAuth,
        );

        const layout = yield* prepareAgyCodexShadowHome({
          sharedHomePath: sharedHome,
          continuationKey: "codex:default",
          profile: "acct-2",
          env: { AGY_CONFIG_DIR: tmpDir },
        });
        expect(layout.mode).toBe("authOverlay");
        expect(layout.effectiveHomePath).toBe(path.join(tmpDir, "codex-shadow", "acct-2"));
        const copied = yield* fileSystem.readFileString(
          path.join(layout.effectiveHomePath!, "auth.json"),
        );
        expect(copied).toBe(expectedAuth);
      }),
    );

    it.effect(
      "reads tokens.account_id from auth.json and returns null when missing or malformed",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tmpDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "agy-codex-acct-id-",
          });
          expect(yield* readCodexAuthAccountId({ fileSystem, path, authDir: tmpDir })).toBeNull();

          yield* fileSystem.writeFileString(path.join(tmpDir, "auth.json"), "not-json");
          expect(yield* readCodexAuthAccountId({ fileSystem, path, authDir: tmpDir })).toBeNull();

          yield* fileSystem.writeFileString(
            path.join(tmpDir, "auth.json"),
            JSON.stringify({ tokens: { account_id: "acct-live-123" } }),
          );
          expect(yield* readCodexAuthAccountId({ fileSystem, path, authDir: tmpDir })).toBe(
            "acct-live-123",
          );
        }),
    );

    it.effect(
      "keys shared Codex sessions by active CODEX_HOME account_id only when pool.json exists",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tmpDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "agy-shared-codex-session-",
          });
          const agyDir = path.join(tmpDir, "agy");
          const codexHome = path.join(tmpDir, "codex");
          yield* fileSystem.makeDirectory(agyDir, { recursive: true });
          yield* fileSystem.makeDirectory(codexHome, { recursive: true });
          yield* fileSystem.writeFileString(
            path.join(codexHome, "auth.json"),
            JSON.stringify({ tokens: { account_id: "acct-shared-1" } }),
          );

          const env = { AGY_CONFIG_DIR: agyDir, CODEX_HOME: codexHome };
          // Without pool.json (non-AGY setup), returns null so base session ID stays unchanged.
          expect(yield* readSharedCodexAccountIdForSession({ fileSystem, path, env })).toBeNull();

          // With pool.json present, reads tokens.account_id from CODEX_HOME/auth.json.
          yield* fileSystem.writeFileString(path.join(agyDir, "pool.json"), JSON.stringify({}));
          const accountId = yield* readSharedCodexAccountIdForSession({ fileSystem, path, env });
          expect(accountId).toBe("acct-shared-1");

          const base = ProviderSessionId.make("provider-session:codex");
          const sharedSessionId = makeSharedCodexAccountSessionId(base, accountId!);
          expect(sharedSessionId).toBe("provider-session:codex:acct:acct-shared-1");
          // Must not be misinterpreted as a pinned :agy: profile session.
          expect(parsePinnedCodexProfile(sharedSessionId)).toBeNull();
        }),
    );
  });
});
