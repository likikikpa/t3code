import { describe, expect, it } from "vite-plus/test";

import { extractGraphNativeSubagents } from "./http.ts";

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
