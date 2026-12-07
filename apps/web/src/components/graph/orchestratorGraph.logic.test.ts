import {
  scopeProjectRef,
  scopedProjectKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { presentThreadShell, type EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import {
  buildOrchestratorGraph,
  createInitialGraphPositions,
  resolveNodeVisualPalette,
  stepForceLayout,
} from "./orchestratorGraph.logic";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJECT_A = ProjectId.make("project-alpha");
const PROJECT_B = ProjectId.make("project-beta");

function makeShell(
  overrides: ThreadFixtureOverrides & {
    readonly environmentId?: EnvironmentId;
    readonly delegatedFrom?: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly title: string;
    };
    readonly runningSubagentCount?: number;
    readonly remoteWorking?: boolean;
  } = {},
) {
  const base = makeThreadFixture(overrides);
  const environmentId = overrides.environmentId ?? ENV_LOCAL;
  const shell = presentThreadShell(environmentId, {
    ...base.source,
    ...(overrides.delegatedFrom !== undefined ? { delegatedFrom: overrides.delegatedFrom } : {}),
    ...(overrides.runningSubagentCount !== undefined
      ? { runningSubagentCount: overrides.runningSubagentCount }
      : {}),
  });
  return overrides.remoteWorking !== undefined
    ? { ...shell, remoteWorking: overrides.remoteWorking }
    : shell;
}

function makeProject(
  environmentId: EnvironmentId,
  id: ProjectId,
  title: string,
): EnvironmentProject {
  return {
    environmentId,
    id,
    title,
    workspaceRoot: `/workspace/${title}`,
    defaultModelSelection: null,
    scripts: [],
  } as unknown as EnvironmentProject;
}

function makeProvider(instanceId: string, driver: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { type: "none", status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as unknown as ServerProvider;
}

describe("resolveNodeVisualPalette", () => {
  it("classifies Gemini Neon/Pro/Carbon/Ultra, Hydrogen/Flash, Codex/GPT, Claude, and other providers", () => {
    expect(
      resolveNodeVisualPalette({ modelSlug: "gemini-4-neon", driver: "antigravity" }),
    ).toMatchObject({
      family: "gemini-neon",
      color: "#e838f5",
    });

    expect(
      resolveNodeVisualPalette({ modelSlug: "gemini-3.1-pro", driver: "antigravity" }),
    ).toMatchObject({
      family: "gemini-neon",
      color: "#c084fc",
    });

    expect(
      resolveNodeVisualPalette({ modelSlug: "gemini-4-hydrogen", driver: "antigravity" }),
    ).toMatchObject({
      family: "gemini-hydrogen",
      color: "#38bdf8",
    });

    expect(
      resolveNodeVisualPalette({ modelSlug: "gemini-exp", driver: "antigravity" }),
    ).toMatchObject({
      family: "gemini-other",
      color: "#818cf8",
    });

    expect(resolveNodeVisualPalette({ modelSlug: "gpt-6.2", driver: "codex" })).toMatchObject({
      family: "openai",
      color: "#22c55e",
    });

    expect(
      resolveNodeVisualPalette({ modelSlug: "claude-sonnet-4-6", driver: "claudeAgent" }),
    ).toMatchObject({
      family: "claude",
      color: "#f59e0b",
    });

    expect(resolveNodeVisualPalette({ modelSlug: "llama-3.3", driver: "ollama" })).toMatchObject({
      family: "other",
      color: "#2dd4bf",
    });
  });

  it("prioritizes explicit model name over wrapper driver such as openrouter", () => {
    expect(
      resolveNodeVisualPalette({ modelSlug: "anthropic/claude-opus-4-6", driver: "openrouter" }),
    ).toMatchObject({
      family: "claude",
      color: "#f59e0b",
    });
  });
});

describe("buildOrchestratorGraph", () => {
  it("builds multi-level hierarchies across mixed providers and scales orchestrator radii", () => {
    const rootId = ThreadId.make("root-neon");
    const subOrchId = ThreadId.make("sub-hydrogen");
    const codexWorkerId = ThreadId.make("worker-codex");
    const claudeLeafId = ThreadId.make("leaf-claude");
    const standaloneId = ThreadId.make("standalone");

    const threads = [
      makeShell({
        id: rootId,
        projectId: PROJECT_A,
        title: "Release Orchestrator",
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
        runningSubagentCount: 2,
      }),
      makeShell({
        id: subOrchId,
        projectId: PROJECT_A,
        title: "Frontend Coordinator",
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-hydrogen",
        },
        lineage: {
          rootThreadId: rootId,
          parentThreadId: rootId,
          relationshipToParent: "subagent",
        },
        runtime: {
          status: "running",
          activeRunId: RunId.make("run-sub"),
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
      makeShell({
        id: codexWorkerId,
        projectId: PROJECT_A,
        title: "Backend Worker",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.2-codex",
        },
        lineage: {
          rootThreadId: rootId,
          parentThreadId: rootId,
          relationshipToParent: "subagent",
        },
      }),
      makeShell({
        id: claudeLeafId,
        projectId: PROJECT_A,
        title: "UI Review Leaf",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        },
        lineage: {
          rootThreadId: rootId,
          parentThreadId: subOrchId,
          relationshipToParent: "subagent",
        },
      }),
      makeShell({
        id: standaloneId,
        projectId: PROJECT_A,
        title: "Standalone Chat",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        },
      }),
    ];

    const providersByEnvironment = new Map([
      [
        ENV_LOCAL,
        [
          makeProvider("antigravity", "antigravity", "Antigravity"),
          makeProvider("codex", "codex", "Codex"),
          makeProvider("claudeAgent", "claudeAgent", "Claude Code"),
        ],
      ],
    ]);

    const graph = buildOrchestratorGraph({
      threads,
      projects: [makeProject(ENV_LOCAL, PROJECT_A, "Alpha Repo")],
      providersByEnvironment,
    });

    expect(graph.nodes).toHaveLength(5);
    expect(graph.edges).toHaveLength(3);
    expect(graph.stats).toEqual({
      totalAgents: 5,
      orchestrators: 2,
      activeAgents: 2,
      edgeCount: 3,
    });

    const rootNode = graph.nodeById.get(scopedThreadKey(scopeThreadRef(ENV_LOCAL, rootId)))!;
    const subOrchNode = graph.nodeById.get(scopedThreadKey(scopeThreadRef(ENV_LOCAL, subOrchId)))!;
    const leafNode = graph.nodeById.get(scopedThreadKey(scopeThreadRef(ENV_LOCAL, claudeLeafId)))!;
    const standaloneNode = graph.nodeById.get(
      scopedThreadKey(scopeThreadRef(ENV_LOCAL, standaloneId)),
    )!;

    expect(rootNode.isOrchestrator).toBe(true);
    expect(rootNode.childCount).toBe(2);
    expect(rootNode.descendantCount).toBe(3);
    expect(rootNode.isActive).toBe(true);
    expect(rootNode.color).toBe("#e838f5");
    expect(rootNode.projectName).toBe("Alpha Repo");

    expect(subOrchNode.isOrchestrator).toBe(true);
    expect(subOrchNode.childCount).toBe(1);
    expect(subOrchNode.descendantCount).toBe(1);
    expect(subOrchNode.degree).toBe(2);
    expect(subOrchNode.isActive).toBe(true);
    expect(subOrchNode.color).toBe("#38bdf8");

    expect(leafNode.isOrchestrator).toBe(false);
    expect(leafNode.color).toBe("#f59e0b");
    expect(leafNode.parentTitle).toBe("Frontend Coordinator");

    expect(rootNode.radius).toBeGreaterThan(subOrchNode.radius);
    expect(subOrchNode.radius).toBeGreaterThan(standaloneNode.radius);
    expect(standaloneNode.radius).toBeGreaterThan(leafNode.radius);
  });

  it("connects cross-environment delegatedFrom subagents and handles forks, sideChats, and workflows", () => {
    const parentId = ThreadId.make("parent-local");
    const remoteChildId = ThreadId.make("remote-worker");
    const forkId = ThreadId.make("fork-child");
    const sideChatId = ThreadId.make("side-chat");
    const workflowId = ThreadId.make("workflow-step");

    const threads = [
      makeShell({
        environmentId: ENV_LOCAL,
        id: parentId,
        title: "Local Coordinator",
      }),
      makeShell({
        environmentId: ENV_REMOTE,
        id: remoteChildId,
        title: "VPS Worker",
        remoteWorking: true,
        delegatedFrom: {
          environmentId: ENV_LOCAL,
          threadId: parentId,
          title: "Local Coordinator",
        },
      }),
      makeShell({
        environmentId: ENV_LOCAL,
        id: forkId,
        title: "Forked Experiment",
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "fork",
        },
        forkedFrom: {
          type: "run",
          threadId: parentId,
          runId: RunId.make("run-1"),
        },
      }),
      makeShell({
        environmentId: ENV_LOCAL,
        id: sideChatId,
        title: "Quick Question",
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: null,
          sideChat: true,
        },
      }),
      makeShell({
        environmentId: ENV_LOCAL,
        id: workflowId,
        title: "Review Step",
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: null,
          workflowStep: true,
        },
      }),
    ];

    const graph = buildOrchestratorGraph({ threads });
    expect(graph.edges).toHaveLength(4);

    const edgeKinds = new Map(graph.edges.map((edge) => [edge.targetId, edge]));
    const remoteEdge = edgeKinds.get(scopedThreadKey(scopeThreadRef(ENV_REMOTE, remoteChildId)))!;
    expect(remoteEdge.kind).toBe("delegated");
    expect(remoteEdge.crossEnvironment).toBe(true);
    expect(
      graph.nodeById.get(scopedThreadKey(scopeThreadRef(ENV_REMOTE, remoteChildId)))?.isActive,
    ).toBe(true);

    expect(edgeKinds.get(scopedThreadKey(scopeThreadRef(ENV_LOCAL, forkId)))?.kind).toBe("fork");
    expect(edgeKinds.get(scopedThreadKey(scopeThreadRef(ENV_LOCAL, sideChatId)))?.kind).toBe(
      "sideChat",
    );
    expect(edgeKinds.get(scopedThreadKey(scopeThreadRef(ENV_LOCAL, workflowId)))?.kind).toBe(
      "workflow",
    );

    const withoutForks = buildOrchestratorGraph({
      threads,
      filters: { includeForksAndSideChats: false },
    });
    expect(withoutForks.nodes).toHaveLength(3);
    expect(withoutForks.edges).toHaveLength(2);
  });

  it("applies orchestratedOnly, includeArchived, projectKey, searchQuery, and excludes deleted threads", () => {
    const orchId = ThreadId.make("orch-1");
    const childId = ThreadId.make("child-1");
    const loneId = ThreadId.make("lone-1");
    const archivedId = ThreadId.make("archived-1");
    const deletedId = ThreadId.make("deleted-1");
    const otherProjId = ThreadId.make("other-proj");

    const threads = [
      makeShell({
        id: orchId,
        projectId: PROJECT_A,
        title: "Alpha Lead",
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
      }),
      makeShell({
        id: childId,
        projectId: PROJECT_A,
        title: "Alpha Subagent",
        lineage: { rootThreadId: orchId, parentThreadId: orchId, relationshipToParent: "subagent" },
      }),
      makeShell({
        id: loneId,
        projectId: PROJECT_A,
        title: "Lone Thread",
      }),
      makeShell({
        id: archivedId,
        projectId: PROJECT_A,
        title: "Archived Thread",
        archivedAt: "2026-01-02T00:00:00.000Z",
      }),
      makeShell({
        id: deletedId,
        projectId: PROJECT_A,
        title: "Deleted Thread",
        deletedAt: "2026-01-02T00:00:00.000Z",
      }),
      makeShell({
        id: otherProjId,
        projectId: PROJECT_B,
        title: "Beta Thread",
      }),
    ];

    const defaultGraph = buildOrchestratorGraph({ threads });
    expect(defaultGraph.nodes.map((n) => n.threadId)).not.toContain(archivedId);
    expect(defaultGraph.nodes.map((n) => n.threadId)).not.toContain(deletedId);
    expect(defaultGraph.nodes).toHaveLength(4);

    const orchestrated = buildOrchestratorGraph({
      threads,
      filters: { orchestratedOnly: true },
    });
    expect(orchestrated.nodes.map((n) => n.threadId).toSorted()).toEqual([childId, orchId]);

    const withArchived = buildOrchestratorGraph({
      threads,
      filters: { includeArchived: true },
    });
    expect(withArchived.nodes.map((n) => n.threadId)).toContain(archivedId);
    expect(withArchived.nodes.map((n) => n.threadId)).not.toContain(deletedId);

    const projectFiltered = buildOrchestratorGraph({
      threads,
      filters: { projectKey: scopedProjectKey(scopeProjectRef(ENV_LOCAL, PROJECT_B)) },
    });
    expect(projectFiltered.nodes.map((n) => n.threadId)).toEqual([otherProjId]);

    const searched = buildOrchestratorGraph({
      threads,
      filters: { searchQuery: "neon" },
    });
    expect(searched.nodes.map((n) => n.threadId)).toEqual([orchId]);
  });
});

describe("createInitialGraphPositions and stepForceLayout", () => {
  it("produces deterministic, finite coordinates, keeps pinned nodes fixed, and pulls children near parents", () => {
    const parentId = ThreadId.make("parent");
    const childAId = ThreadId.make("child-a");
    const childBId = ThreadId.make("child-b");

    const graph = buildOrchestratorGraph({
      threads: [
        makeShell({
          id: parentId,
          title: "Parent Orchestrator",
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-neon",
          },
        }),
        makeShell({
          id: childAId,
          title: "Worker A",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
        makeShell({
          id: childBId,
          title: "Worker B",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
      ],
    });

    const simA = createInitialGraphPositions(graph);
    const simB = createInitialGraphPositions(graph);
    expect(simA).toEqual(simB);
    expect(simA).toHaveLength(3);

    // Pin the parent and displace a child far away, then step physics
    const parentSim = simA.find((node) => node.isOrchestrator)!;
    const childSim = simA.find((node) => !node.isOrchestrator)!;
    parentSim.pinned = true;
    const pinnedX = parentSim.x;
    const pinnedY = parentSim.y;
    childSim.x = 800;
    childSim.y = 800;
    const initialDistance = Math.hypot(childSim.x - pinnedX, childSim.y - pinnedY);

    for (let step = 0; step < 60; step += 1) {
      stepForceLayout(simA, graph.edges, { alpha: 1 });
    }

    for (const node of simA) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
      expect(Number.isFinite(node.vx)).toBe(true);
      expect(Number.isFinite(node.vy)).toBe(true);
    }

    expect(parentSim.x).toBe(pinnedX);
    expect(parentSim.y).toBe(pinnedY);
    const finalDistance = Math.hypot(childSim.x - pinnedX, childSim.y - pinnedY);
    expect(finalDistance).toBeLessThan(initialDistance);
  });

  it("separates coincident nodes cleanly without NaN", () => {
    const a = ThreadId.make("a");
    const b = ThreadId.make("b");
    const graph = buildOrchestratorGraph({
      threads: [makeShell({ id: a, title: "A" }), makeShell({ id: b, title: "B" })],
    });

    const nodes = createInitialGraphPositions(graph);
    nodes[0]!.x = 0;
    nodes[0]!.y = 0;
    nodes[1]!.x = 0;
    nodes[1]!.y = 0;

    stepForceLayout(nodes, graph.edges);

    for (const node of nodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
    }
    expect(Math.hypot(nodes[1]!.x - nodes[0]!.x, nodes[1]!.y - nodes[0]!.y)).toBeGreaterThan(0);
  });

  it("attaches native subagents to their parent thread and promotes parent to orchestrator", () => {
    const promoId = ThreadId.make("b9de4163-2848-4688-9e6a-ca727a1e7d78");
    const threads = [
      makeShell({
        id: promoId,
        title: "Voxel World TikTok Promo",
        modelSelection: {
          instanceId: ProviderInstanceId.make("agy-harness"),
          model: "gemini-4-neon",
        },
      }),
    ];

    const graph = buildOrchestratorGraph({
      threads,
      nativeSubagents: [
        {
          id: "item-1:subagent:0",
          environmentId: ENV_LOCAL,
          parentThreadId: promoId,
          title: "Viral TikTok Scenarist",
          role: "Viral TikTok Scenarist",
          typeName: "tiktok_scenarist",
          model: null,
          status: "completed",
          promptPreview: "Design a viral 9:16 TikTok scenario...",
          startedAt: "2026-12-07T14:40:31.185Z",
          completedAt: "2026-12-07T14:40:31.255Z",
          updatedAt: "2026-12-07T14:40:31.255Z",
          source: "tool_call",
        },
        {
          id: "item-2:subagent:0",
          environmentId: ENV_LOCAL,
          parentThreadId: promoId,
          title: "Voxel Video & Banner Compositor",
          role: "Voxel Video & Banner Compositor",
          typeName: "voxel_video_producer",
          model: "flash",
          status: "running",
          promptPreview: "Build and render the 9:16 vertical voxel video...",
          startedAt: "2026-12-07T14:50:20.159Z",
          completedAt: null,
          updatedAt: "2026-12-07T14:50:20.281Z",
          source: "tool_call",
        },
        {
          id: "item-2:subagent:1",
          environmentId: ENV_LOCAL,
          parentThreadId: promoId,
          title: "Audio SFX & ElevenLabs Designer",
          role: "Audio SFX & ElevenLabs Designer",
          typeName: "audio_sfx_designer",
          model: null,
          status: "completed",
          promptPreview: "Create synchronized soundtrack & SFX...",
          startedAt: "2026-12-07T14:50:20.159Z",
          completedAt: "2026-12-07T14:50:20.281Z",
          updatedAt: "2026-12-07T14:50:20.281Z",
          source: "tool_call",
        },
      ],
    });

    expect(graph.nodes).toHaveLength(4);
    expect(graph.edges).toHaveLength(3);
    expect(graph.stats.orchestrators).toBe(1);
    expect(graph.stats.activeAgents).toBe(1);

    const parentKey = scopedThreadKey(scopeThreadRef(ENV_LOCAL, promoId));
    const parent = graph.nodeById.get(parentKey)!;
    expect(parent.isOrchestrator).toBe(true);
    expect(parent.childCount).toBe(3);
    expect(parent.descendantCount).toBe(3);
    expect(parent.isNativeSubagent).toBe(false);

    const videoSub = graph.nodes.find((node) => node.title === "Voxel Video & Banner Compositor")!;
    expect(videoSub.isNativeSubagent).toBe(true);
    expect(videoSub.threadId).toBe(promoId);
    expect(videoSub.edgeKindFromParent).toBe("subagent");
    expect(videoSub.family).toBe("gemini-hydrogen");
    expect(videoSub.isActive).toBe(true);
    expect(videoSub.subagentType).toBe("voxel_video_producer");

    const scenaristSub = graph.nodes.find((node) => node.title === "Viral TikTok Scenarist")!;
    expect(scenaristSub.modelSlug).toBe("gemini-4-neon");
    expect(scenaristSub.family).toBe("gemini-neon");

    // Searching by parent title keeps both parent and native subagents connected
    const filtered = buildOrchestratorGraph({
      threads,
      nativeSubagents: [
        {
          id: "item-1:subagent:0",
          environmentId: ENV_LOCAL,
          parentThreadId: promoId,
          title: "Viral TikTok Scenarist",
          role: "Viral TikTok Scenarist",
          typeName: "tiktok_scenarist",
          model: null,
          status: "completed",
          promptPreview: "Design a viral 9:16 TikTok scenario...",
          startedAt: null,
          completedAt: null,
          updatedAt: "2026-12-07T14:40:31.255Z",
          source: "tool_call",
        },
      ],
      filters: { searchQuery: "voxel world", orchestratedOnly: true },
    });
    expect(filtered.nodes).toHaveLength(2);
    expect(filtered.edges).toHaveLength(1);
  });

  it("removes non-working threads and subagents when activeOnly is true while keeping ancestors of active agents", () => {
    const activeParentId = ThreadId.make("active-parent");
    const idleParentWithRunningChildId = ThreadId.make("parent-with-running-child");
    const idleStandaloneId = ThreadId.make("idle-standalone");
    const completedDelegatedId = ThreadId.make("completed-delegated");
    const activeDelegatedId = ThreadId.make("active-delegated");

    const threads = [
      makeShell({
        id: activeParentId,
        title: "Active Gemini Orchestrator",
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
        runtime: {
          status: "running",
          activeRunId: RunId.make("run-1"),
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          providerName: "Antigravity",
          lastError: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
      makeShell({
        id: idleParentWithRunningChildId,
        title: "Parent Waiting On Delegate",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.2-codex",
        },
      }),
      makeShell({
        id: activeDelegatedId,
        title: "Running Claude Worker",
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        },
        lineage: {
          rootThreadId: idleParentWithRunningChildId,
          parentThreadId: idleParentWithRunningChildId,
          relationshipToParent: "subagent",
        },
        runtime: {
          status: "running",
          activeRunId: RunId.make("run-2"),
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          providerName: "Claude",
          lastError: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
      makeShell({
        id: completedDelegatedId,
        title: "Completed Worker",
        lineage: {
          rootThreadId: idleParentWithRunningChildId,
          parentThreadId: idleParentWithRunningChildId,
          relationshipToParent: "subagent",
        },
      }),
      makeShell({
        id: idleStandaloneId,
        title: "Idle Standalone Thread",
      }),
    ];

    const nativeSubagents = [
      {
        id: "sub-running",
        environmentId: ENV_LOCAL,
        parentThreadId: activeParentId,
        title: "Running Researcher",
        role: "Running Researcher",
        typeName: "research",
        model: "flash",
        status: "running",
        promptPreview: "Still working",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: null,
        updatedAt: "2026-01-01T00:00:01.000Z",
        source: "tool_call" as const,
      },
      {
        id: "sub-completed",
        environmentId: ENV_LOCAL,
        parentThreadId: activeParentId,
        title: "Finished Subagent",
        role: "Finished Subagent",
        typeName: "research",
        model: "flash",
        status: "completed",
        promptPreview: "Already done",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:00:01.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z",
        source: "tool_call" as const,
      },
      {
        id: "sub-cancelled",
        environmentId: ENV_LOCAL,
        parentThreadId: idleStandaloneId,
        title: "Cancelled Subagent",
        role: "Cancelled Subagent",
        typeName: "research",
        model: "flash",
        status: "cancelled",
        promptPreview: "Killed",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:00:01.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z",
        source: "tool_call" as const,
      },
    ];

    const graph = buildOrchestratorGraph({
      threads,
      nativeSubagents,
      filters: { activeOnly: true },
    });

    const titles = graph.nodes.map((n) => n.title).toSorted();
    expect(titles).toEqual([
      "Active Gemini Orchestrator",
      "Parent Waiting On Delegate",
      "Running Claude Worker",
      "Running Researcher",
    ]);
    expect(graph.edges).toHaveLength(2);

    const byTitle = new Map(graph.nodes.map((n) => [n.title, n]));
    expect(byTitle.get("Active Gemini Orchestrator")?.companyBrand).toBe("gemini");
    expect(byTitle.get("Running Researcher")?.companyBrand).toBe("gemini");
    expect(byTitle.get("Parent Waiting On Delegate")?.companyBrand).toBe("openai");
    expect(byTitle.get("Running Claude Worker")?.companyBrand).toBe("claude");
  });
});
