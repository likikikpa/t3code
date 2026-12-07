import {
  scopeProjectRef,
  scopedProjectKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { msg } from "gt-react";
import { m } from "../../i18n/messages";

export type GraphEdgeKind = "delegated" | "subagent" | "fork" | "sideChat" | "workflow";

export type ModelFamilyId =
  | "gemini-neon"
  | "gemini-hydrogen"
  | "gemini-other"
  | "openai"
  | "claude"
  | "other";

export type NodeCompanyBrand = "gemini" | "openai" | "claude" | "other";

export interface GraphNativeSubagent {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId;
  readonly title: string;
  readonly role: string;
  readonly typeName: string | null;
  readonly model: string | null;
  readonly status: string;
  readonly promptPreview: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly updatedAt: string;
  readonly source: "projection" | "tool_call";
}

export interface OrchestratorGraphNode {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly projectKey: string;
  readonly projectName: string;
  readonly title: string;
  readonly modelSlug: string;
  readonly modelLabel: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerName: string;
  readonly driver: string | null;
  readonly color: string;
  readonly glowColor: string;
  readonly family: ModelFamilyId;
  readonly companyBrand: NodeCompanyBrand;
  readonly familyLabel: string;
  readonly parentId: string | null;
  readonly parentTitle: string | null;
  readonly edgeKindFromParent: GraphEdgeKind | null;
  readonly childCount: number;
  readonly descendantCount: number;
  readonly degree: number;
  readonly isOrchestrator: boolean;
  readonly isActive: boolean;
  readonly isNativeSubagent: boolean;
  readonly subagentType: string | null;
  readonly promptPreview: string | null;
  readonly status: string;
  readonly runningSubagentCount: number;
  readonly radius: number;
  readonly archived: boolean;
  readonly updatedAt: string;
}

export interface OrchestratorGraphEdge {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind: GraphEdgeKind;
  readonly crossEnvironment: boolean;
}

export interface OrchestratorGraphFilters {
  readonly searchQuery?: string;
  readonly projectKey?: string | null;
  readonly activeOnly?: boolean;
  readonly orchestratedOnly?: boolean;
  readonly includeForksAndSideChats?: boolean;
  readonly includeArchived?: boolean;
}

export interface OrchestratorGraphStats {
  readonly totalAgents: number;
  readonly orchestrators: number;
  readonly activeAgents: number;
  readonly edgeCount: number;
}

export interface OrchestratorGraphData {
  readonly nodes: ReadonlyArray<OrchestratorGraphNode>;
  readonly edges: ReadonlyArray<OrchestratorGraphEdge>;
  readonly nodeById: ReadonlyMap<string, OrchestratorGraphNode>;
  readonly stats: OrchestratorGraphStats;
}

export interface GraphSimulationNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  isOrchestrator: boolean;
  parentId: string | null;
  pinned?: boolean;
}

export interface GraphForceOptions {
  readonly repelStrength?: number;
  readonly linkDistance?: number;
  readonly centerStrength?: number;
  readonly damping?: number;
  readonly alpha?: number;
}

export interface NodeVisualPalette {
  readonly color: string;
  readonly glowColor: string;
  readonly family: ModelFamilyId;
  readonly companyBrand: NodeCompanyBrand;
  readonly familyLabel: string;
}

const ACTIVE_RUN_STATUSES = new Set([
  "running",
  "starting",
  "preparing",
  "waiting",
  "inProgress",
  "working",
  "queued",
  "active",
]);

export function resolveNodeVisualPalette(input: {
  readonly modelSlug: string;
  readonly providerInstanceId?: string | null | undefined;
  readonly driver?: string | null | undefined;
}): NodeVisualPalette {
  const model = input.modelSlug.toLowerCase();
  const instanceId = (input.providerInstanceId ?? "").toLowerCase();
  const driver = (input.driver ?? "").toLowerCase();

  if (/\bgemini\b|gemini[-_]/.test(model)) {
    if (/(?:^|[-_./\s])(neon|carbon|ultra)(?:$|[-_./\s\d])/.test(model)) {
      return {
        color: "#e838f5",
        glowColor: "rgba(232, 56, 245, 0.58)",
        family: "gemini-neon",
        companyBrand: "gemini",
        familyLabel: m(msg("Gemini Neon / Pro")),
      };
    }
    if (/(?:^|[-_./\s])pro(?:$|[-_./\s\d])/.test(model)) {
      return {
        color: "#c084fc",
        glowColor: "rgba(192, 132, 252, 0.56)",
        family: "gemini-neon",
        companyBrand: "gemini",
        familyLabel: m(msg("Gemini Neon / Pro")),
      };
    }
    if (/(?:^|[-_./\s])(hydrogen|flash|lite)(?:$|[-_./\s\d])/.test(model)) {
      return {
        color: "#38bdf8",
        glowColor: "rgba(56, 189, 248, 0.56)",
        family: "gemini-hydrogen",
        companyBrand: "gemini",
        familyLabel: m(msg("Gemini Hydrogen / Flash")),
      };
    }
    return {
      color: "#818cf8",
      glowColor: "rgba(129, 140, 248, 0.54)",
      family: "gemini-other",
      companyBrand: "gemini",
      familyLabel: m(msg("Gemini / AGY")),
    };
  }

  if (/\b(?:claude|opus|sonnet|haiku|fable)\b|claude[-_]/i.test(model)) {
    return {
      color: "#f59e0b",
      glowColor: "rgba(245, 158, 11, 0.55)",
      family: "claude",
      companyBrand: "claude",
      familyLabel: m(msg("Claude")),
    };
  }

  if (/\b(?:gpt|codex|openai)\b|gpt[-_]|(?:^|\/)o[134](?:-|$)/.test(model)) {
    return {
      color: "#22c55e",
      glowColor: "rgba(34, 197, 94, 0.55)",
      family: "openai",
      companyBrand: "openai",
      familyLabel: m(msg("GPT / Codex")),
    };
  }

  if (driver === "claudeagent" || driver === "anthropic" || /claude|anthropic/.test(instanceId)) {
    return {
      color: "#f59e0b",
      glowColor: "rgba(245, 158, 11, 0.55)",
      family: "claude",
      companyBrand: "claude",
      familyLabel: m(msg("Claude")),
    };
  }

  if (driver === "codex" || driver === "openai" || /codex|openai|gpt/.test(instanceId)) {
    return {
      color: "#22c55e",
      glowColor: "rgba(34, 197, 94, 0.55)",
      family: "openai",
      companyBrand: "openai",
      familyLabel: m(msg("GPT / Codex")),
    };
  }

  if (driver === "antigravity" || /antigravity|gemini|\bagy\b/.test(instanceId)) {
    if (/hydrogen|flash/.test(instanceId)) {
      return {
        color: "#38bdf8",
        glowColor: "rgba(56, 189, 248, 0.56)",
        family: "gemini-hydrogen",
        companyBrand: "gemini",
        familyLabel: m(msg("Gemini Hydrogen / Flash")),
      };
    }
    if (/neon|carbon|pro|ultra/.test(instanceId)) {
      return {
        color: "#e838f5",
        glowColor: "rgba(232, 56, 245, 0.56)",
        family: "gemini-neon",
        companyBrand: "gemini",
        familyLabel: m(msg("Gemini Neon / Pro")),
      };
    }
    return {
      color: "#818cf8",
      glowColor: "rgba(129, 140, 248, 0.54)",
      family: "gemini-other",
      companyBrand: "gemini",
      familyLabel: m(msg("Gemini / AGY")),
    };
  }

  if (/\b(?:grok|mistral|qwen|deepseek)\b/.test(model)) {
    return {
      color: "#fb7185",
      glowColor: "rgba(251, 113, 133, 0.52)",
      family: "other",
      companyBrand: "other",
      familyLabel: m(msg("Other")),
    };
  }

  return {
    color: "#2dd4bf",
    glowColor: "rgba(45, 212, 191, 0.52)",
    family: "other",
    companyBrand: "other",
    familyLabel: m(msg("Other")),
  };
}

export function isThreadShellActive(thread: EnvironmentThreadShell): boolean {
  if (thread.runtime?.activeRunId !== null && thread.runtime?.activeRunId !== undefined) {
    return true;
  }
  if (thread.runtime?.status !== undefined && ACTIVE_RUN_STATUSES.has(thread.runtime.status)) {
    return true;
  }
  if (ACTIVE_RUN_STATUSES.has(thread.source.status)) {
    return true;
  }
  if ((thread.runningSubagentCount ?? 0) > 0) {
    return true;
  }
  return thread.remoteWorking === true;
}

interface ParentLinkResolution {
  readonly parentId: string;
  readonly edgeKind: GraphEdgeKind;
  readonly parentTitleHint: string | null;
  readonly crossEnvironment: boolean;
}

export function resolveThreadParentLink(
  thread: EnvironmentThreadShell,
): ParentLinkResolution | null {
  if (thread.delegatedFrom != null) {
    const parentId = scopedThreadKey(
      scopeThreadRef(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId),
    );
    return {
      parentId,
      edgeKind: "delegated",
      parentTitleHint: thread.delegatedFrom.title || null,
      crossEnvironment: thread.delegatedFrom.environmentId !== thread.environmentId,
    };
  }

  if (thread.lineage.workflowStep === true && thread.lineage.parentThreadId !== null) {
    return {
      parentId: scopedThreadKey(
        scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId),
      ),
      edgeKind: "workflow",
      parentTitleHint: null,
      crossEnvironment: false,
    };
  }

  if (thread.lineage.sideChat === true && thread.lineage.parentThreadId !== null) {
    return {
      parentId: scopedThreadKey(
        scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId),
      ),
      edgeKind: "sideChat",
      parentTitleHint: null,
      crossEnvironment: false,
    };
  }

  if (
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId !== null
  ) {
    return {
      parentId: scopedThreadKey(
        scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId),
      ),
      edgeKind: "delegated",
      parentTitleHint: null,
      crossEnvironment: false,
    };
  }

  if (thread.lineage.relationshipToParent === "fork" || thread.forkedFrom?.type === "run") {
    const parentThreadId =
      thread.lineage.parentThreadId ??
      (thread.forkedFrom?.type === "run" ? thread.forkedFrom.threadId : null);
    if (parentThreadId !== null) {
      return {
        parentId: scopedThreadKey(scopeThreadRef(thread.environmentId, parentThreadId)),
        edgeKind: "fork",
        parentTitleHint: null,
        crossEnvironment: false,
      };
    }
  }

  return null;
}

export function computeNodeRadius(input: {
  readonly childCount: number;
  readonly descendantCount: number;
  readonly edgeKindFromParent: GraphEdgeKind | null;
}): number {
  if (input.childCount > 0) {
    return Math.min(
      34,
      Math.round(
        (17 + Math.sqrt(Math.max(1, input.descendantCount)) * 4 + input.childCount * 0.9) * 10,
      ) / 10,
    );
  }
  if (
    input.edgeKindFromParent === "delegated" ||
    input.edgeKindFromParent === "subagent" ||
    input.edgeKindFromParent === "workflow" ||
    input.edgeKindFromParent === "sideChat"
  ) {
    return 12;
  }
  return 15;
}

function countDescendants(
  rootId: string,
  childrenMap: ReadonlyMap<string, ReadonlyArray<string>>,
): number {
  const visited = new Set<string>([rootId]);
  const queue: Array<string> = [...(childrenMap.get(rootId) ?? [])];
  let count = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    count += 1;
    const nested = childrenMap.get(current);
    if (nested) {
      for (const childId of nested) {
        if (!visited.has(childId)) {
          queue.push(childId);
        }
      }
    }
  }

  return count;
}

function fallbackProviderLabel(instanceId: string, driver: string | null): string {
  if (driver) {
    switch (driver) {
      case "codex":
        return "Codex";
      case "claudeAgent":
        return "Claude";
      case "antigravity":
        return "Antigravity";
      case "openai":
        return "OpenAI";
      case "anthropic":
        return "Anthropic";
      case "openrouter":
        return "OpenRouter";
      case "ollama":
        return m(msg("Ollama"));
      default:
        break;
    }
  }
  return instanceId || m(msg("Provider"));
}

function resolveModelLabel(provider: ServerProvider | undefined, modelSlug: string): string {
  if (provider) {
    const resolvedSlug = resolveSelectableModel(provider.driver, modelSlug, provider.models);
    const matched = provider.models.find((model) => model.slug === (resolvedSlug ?? modelSlug));
    if (matched) return matched.name;
  }
  return formatModelSlugName(modelSlug);
}

function resolveNativeSubagentModelSlug(rawModel: string | null, parentModelSlug: string): string {
  const trimmed = rawModel?.trim() ?? "";
  if (!trimmed || trimmed.toLowerCase() === "inherit") {
    return parentModelSlug;
  }
  const low = trimmed.toLowerCase();
  if (low === "flash") return "gemini-flash";
  if (low === "flash_lite" || low === "flash-lite") return "gemini-flash-lite";
  if (low === "pro") return "gemini-pro";
  return trimmed;
}

export function buildOrchestratorGraph(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly nativeSubagents?: ReadonlyArray<GraphNativeSubagent>;
  readonly projects?: ReadonlyArray<EnvironmentProject>;
  readonly providersByEnvironment?: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>;
  readonly filters?: OrchestratorGraphFilters;
}): OrchestratorGraphData {
  const filters = input.filters ?? {};
  const includeArchived = filters.includeArchived ?? false;
  const includeForksAndSideChats = filters.includeForksAndSideChats ?? true;
  const activeOnly = filters.activeOnly ?? false;
  const orchestratedOnly = filters.orchestratedOnly ?? false;
  const projectFilter =
    filters.projectKey && filters.projectKey !== "all" ? filters.projectKey : null;
  const searchQuery = filters.searchQuery?.trim().toLowerCase() ?? "";

  const projectNameByKey = new Map<string, string>();
  for (const project of input.projects ?? []) {
    projectNameByKey.set(
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    );
  }

  const providerByEnvAndInstance = new Map<string, ServerProvider>();
  if (input.providersByEnvironment) {
    for (const [environmentId, providers] of input.providersByEnvironment) {
      for (const provider of providers) {
        providerByEnvAndInstance.set(`${environmentId}:${provider.instanceId}`, provider);
      }
    }
  }

  interface ThreadCandidateEntry {
    readonly kind: "thread";
    readonly id: string;
    readonly thread: EnvironmentThreadShell;
    readonly projectKey: string;
    readonly parentLink: ParentLinkResolution | null;
  }

  interface NativeSubagentCandidateEntry {
    readonly kind: "nativeSubagent";
    readonly id: string;
    readonly subagent: GraphNativeSubagent;
    readonly parentThread: EnvironmentThreadShell;
    readonly parentId: string;
    readonly projectKey: string;
  }

  type CandidateEntry = ThreadCandidateEntry | NativeSubagentCandidateEntry;

  const threadCandidates = new Map<string, ThreadCandidateEntry>();
  const candidates = new Map<string, CandidateEntry>();

  for (const thread of input.threads) {
    if (thread.deletedAt !== null) continue;
    if (!includeArchived && thread.archivedAt !== null) continue;

    const projectKey = scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
    if (projectFilter !== null && projectKey !== projectFilter) continue;

    const parentLink = resolveThreadParentLink(thread);
    if (
      !includeForksAndSideChats &&
      (parentLink?.edgeKind === "fork" || parentLink?.edgeKind === "sideChat")
    ) {
      continue;
    }

    const id = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const entry: ThreadCandidateEntry = {
      kind: "thread",
      id,
      thread,
      projectKey,
      parentLink,
    };
    threadCandidates.set(id, entry);
    candidates.set(id, entry);
  }

  // Attach native subagents (e.g., Antigravity invoke_subagent, Claude Agent, Codex spawn_agent)
  for (const subagent of input.nativeSubagents ?? []) {
    const parentId = scopedThreadKey(
      scopeThreadRef(subagent.environmentId, subagent.parentThreadId),
    );
    const parentEntry = threadCandidates.get(parentId);
    if (!parentEntry) continue;

    const id = `native-subagent:${parentId}:${subagent.id}`;
    if (candidates.has(id)) continue;

    candidates.set(id, {
      kind: "nativeSubagent",
      id,
      subagent,
      parentThread: parentEntry.thread,
      parentId,
      projectKey: parentEntry.projectKey,
    });
  }

  const candidateEdges: Array<OrchestratorGraphEdge> = [];
  const candidateParentMap = new Map<string, string>();

  for (const entry of candidates.values()) {
    if (entry.kind === "nativeSubagent") {
      candidateEdges.push({
        id: `${entry.parentId}->${entry.id}`,
        sourceId: entry.parentId,
        targetId: entry.id,
        kind: "subagent",
        crossEnvironment: false,
      });
      candidateParentMap.set(entry.id, entry.parentId);
      continue;
    }

    const link = entry.parentLink;
    if (!link || link.parentId === entry.id || !candidates.has(link.parentId)) {
      continue;
    }
    candidateEdges.push({
      id: `${link.parentId}->${entry.id}`,
      sourceId: link.parentId,
      targetId: entry.id,
      kind: link.edgeKind,
      crossEnvironment: link.crossEnvironment,
    });
    candidateParentMap.set(entry.id, link.parentId);
  }

  const isCandidateActive = (entry: CandidateEntry): boolean =>
    entry.kind === "thread"
      ? isThreadShellActive(entry.thread)
      : ACTIVE_RUN_STATUSES.has(entry.subagent.status);

  // When activeOnly is enabled, keep only working/active agents plus any parent/ancestor
  // orchestrators needed to keep active subagents connected.
  let activeAllowedIds: Set<string> | null = null;
  if (activeOnly) {
    activeAllowedIds = new Set<string>();
    for (const entry of candidates.values()) {
      if (!isCandidateActive(entry)) continue;
      let cursor: string | undefined = entry.id;
      while (cursor !== undefined && !activeAllowedIds.has(cursor)) {
        activeAllowedIds.add(cursor);
        cursor = candidateParentMap.get(cursor);
      }
    }
  }

  const candidateDegreeMap = new Map<string, number>();
  for (const edge of candidateEdges) {
    if (
      activeAllowedIds !== null &&
      (!activeAllowedIds.has(edge.sourceId) || !activeAllowedIds.has(edge.targetId))
    ) {
      continue;
    }
    candidateDegreeMap.set(edge.sourceId, (candidateDegreeMap.get(edge.sourceId) ?? 0) + 1);
    candidateDegreeMap.set(edge.targetId, (candidateDegreeMap.get(edge.targetId) ?? 0) + 1);
  }

  // Filter by activeOnly, orchestratedOnly, and searchQuery
  const survivingIds = new Set<string>();
  for (const entry of candidates.values()) {
    if (activeAllowedIds !== null && !activeAllowedIds.has(entry.id)) {
      continue;
    }
    if (orchestratedOnly && (candidateDegreeMap.get(entry.id) ?? 0) === 0) {
      continue;
    }

    const thread = entry.kind === "thread" ? entry.thread : entry.parentThread;
    const provider = providerByEnvAndInstance.get(
      `${thread.environmentId}:${thread.modelSelection.instanceId}`,
    );
    const modelSlug =
      entry.kind === "thread"
        ? thread.modelSelection.model
        : resolveNativeSubagentModelSlug(entry.subagent.model, thread.modelSelection.model);
    const modelLabel = resolveModelLabel(provider, modelSlug);
    const driver = provider?.driver ?? null;
    const providerName =
      provider?.displayName ?? fallbackProviderLabel(thread.modelSelection.instanceId, driver);
    const palette = resolveNodeVisualPalette({
      modelSlug,
      providerInstanceId: thread.modelSelection.instanceId,
      driver,
    });
    const projectName = projectNameByKey.get(entry.projectKey) ?? m(msg("Project"));

    if (searchQuery.length > 0) {
      const haystackParts =
        entry.kind === "thread"
          ? [
              entry.thread.title,
              modelSlug,
              modelLabel,
              providerName,
              palette.familyLabel,
              projectName,
            ]
          : [
              entry.subagent.title,
              entry.subagent.role,
              entry.subagent.typeName ?? "",
              entry.subagent.promptPreview ?? "",
              entry.parentThread.title,
              modelSlug,
              modelLabel,
              providerName,
              palette.familyLabel,
              projectName,
            ];
      const haystack = haystackParts.join(" ").toLowerCase();
      if (!haystack.includes(searchQuery)) {
        continue;
      }
    }

    survivingIds.add(entry.id);
  }

  const edges = candidateEdges.filter(
    (edge) => survivingIds.has(edge.sourceId) && survivingIds.has(edge.targetId),
  );

  const childrenMap = new Map<string, Array<string>>();
  const inDegreeMap = new Map<string, number>();
  const parentEdgeByChild = new Map<string, OrchestratorGraphEdge>();

  for (const edge of edges) {
    const list = childrenMap.get(edge.sourceId);
    if (list) {
      list.push(edge.targetId);
    } else {
      childrenMap.set(edge.sourceId, [edge.targetId]);
    }
    inDegreeMap.set(edge.targetId, (inDegreeMap.get(edge.targetId) ?? 0) + 1);
    parentEdgeByChild.set(edge.targetId, edge);
  }

  const nodes: Array<OrchestratorGraphNode> = [];
  const nodeById = new Map<string, OrchestratorGraphNode>();

  for (const id of survivingIds) {
    const entry = candidates.get(id)!;
    const thread = entry.kind === "thread" ? entry.thread : entry.parentThread;
    const projectKey = entry.projectKey;
    const provider = providerByEnvAndInstance.get(
      `${thread.environmentId}:${thread.modelSelection.instanceId}`,
    );
    const modelSlug =
      entry.kind === "thread"
        ? thread.modelSelection.model
        : resolveNativeSubagentModelSlug(entry.subagent.model, thread.modelSelection.model);
    const modelLabel = resolveModelLabel(provider, modelSlug);
    const driver = provider?.driver ?? null;
    const providerName =
      provider?.displayName ?? fallbackProviderLabel(thread.modelSelection.instanceId, driver);
    const palette = resolveNodeVisualPalette({
      modelSlug,
      providerInstanceId: thread.modelSelection.instanceId,
      driver,
    });

    const childCount = childrenMap.get(id)?.length ?? 0;
    const descendantCount = childCount > 0 ? countDescendants(id, childrenMap) : 0;
    const degree = childCount + (inDegreeMap.get(id) ?? 0);
    const parentEdge = parentEdgeByChild.get(id);
    const parentEntry = parentEdge ? candidates.get(parentEdge.sourceId) : undefined;
    const edgeKindFromParent =
      parentEdge?.kind ??
      (entry.kind === "thread" ? (entry.parentLink?.edgeKind ?? null) : "subagent");
    const isActive = isCandidateActive(entry);
    const isOrchestrator = childCount > 0;
    const radius = computeNodeRadius({
      childCount,
      descendantCount,
      edgeKindFromParent,
    });
    const status =
      entry.kind === "thread"
        ? (entry.thread.runtime?.status ?? entry.thread.source.status ?? "idle")
        : entry.subagent.status || "completed";

    const parentTitle =
      parentEntry?.kind === "thread"
        ? parentEntry.thread.title
        : parentEntry?.kind === "nativeSubagent"
          ? parentEntry.subagent.title
          : entry.kind === "thread"
            ? (entry.parentLink?.parentTitleHint ?? null)
            : entry.parentThread.title;

    const node: OrchestratorGraphNode = {
      id,
      environmentId: thread.environmentId,
      threadId: thread.id,
      projectId: thread.projectId,
      projectKey,
      projectName: projectNameByKey.get(projectKey) ?? m(msg("Project")),
      title: entry.kind === "thread" ? entry.thread.title : entry.subagent.title,
      modelSlug,
      modelLabel,
      providerInstanceId: thread.modelSelection.instanceId,
      providerName,
      driver,
      color: palette.color,
      glowColor: palette.glowColor,
      family: palette.family,
      companyBrand: palette.companyBrand,
      familyLabel: palette.familyLabel,
      parentId: parentEdge?.sourceId ?? null,
      parentTitle,
      edgeKindFromParent,
      childCount,
      descendantCount,
      degree,
      isOrchestrator,
      isActive,
      isNativeSubagent: entry.kind === "nativeSubagent",
      subagentType: entry.kind === "nativeSubagent" ? entry.subagent.typeName : null,
      promptPreview: entry.kind === "nativeSubagent" ? entry.subagent.promptPreview : null,
      status,
      runningSubagentCount: entry.kind === "thread" ? (entry.thread.runningSubagentCount ?? 0) : 0,
      radius,
      archived: thread.archivedAt !== null,
      updatedAt: entry.kind === "thread" ? entry.thread.updatedAt : entry.subagent.updatedAt,
    };
    nodes.push(node);
    nodeById.set(id, node);
  }

  let orchestrators = 0;
  let activeAgents = 0;
  for (const node of nodes) {
    if (node.isOrchestrator) orchestrators += 1;
    if (node.isActive) activeAgents += 1;
  }

  return {
    nodes,
    edges,
    nodeById,
    stats: {
      totalAgents: nodes.length,
      orchestrators,
      activeAgents,
      edgeCount: edges.length,
    },
  };
}

function fnv1aHash(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function seededUnitFloat(seed: string, salt = 0): number {
  const hash = fnv1aHash(`${seed}#${salt}`);
  return (hash % 100_000) / 100_000;
}

export function createInitialGraphPositions(
  graph: OrchestratorGraphData,
  previousPositions?: ReadonlyMap<
    string,
    { readonly x: number; readonly y: number; readonly vx: number; readonly vy: number }
  >,
): Array<GraphSimulationNode> {
  const positionMap = new Map<string, GraphSimulationNode>();

  // Separate top-level roots (orchestrators first, then standalone threads)
  const roots = graph.nodes
    .filter((node) => node.parentId === null)
    .toSorted((left, right) => {
      if (left.isOrchestrator !== right.isOrchestrator) {
        return left.isOrchestrator ? -1 : 1;
      }
      if (left.descendantCount !== right.descendantCount) {
        return right.descendantCount - left.descendantCount;
      }
      return left.id.localeCompare(right.id);
    });

  const GOLDEN_ANGLE = 2.399963229728653;
  const rootSpacing = 125;

  roots.forEach((node, index) => {
    const existing = previousPositions?.get(node.id);
    if (existing && Number.isFinite(existing.x) && Number.isFinite(existing.y)) {
      positionMap.set(node.id, {
        id: node.id,
        x: existing.x,
        y: existing.y,
        vx: Number.isFinite(existing.vx) ? existing.vx : 0,
        vy: Number.isFinite(existing.vy) ? existing.vy : 0,
        radius: node.radius,
        isOrchestrator: node.isOrchestrator,
        parentId: node.parentId,
      });
      return;
    }

    const angle = index * GOLDEN_ANGLE + seededUnitFloat(node.id, 1) * 0.35;
    const distance = index === 0 && node.isOrchestrator ? 0 : rootSpacing * Math.sqrt(index + 0.5);
    positionMap.set(node.id, {
      id: node.id,
      x: Math.cos(angle) * distance,
      y: Math.sin(angle) * distance,
      vx: 0,
      vy: 0,
      radius: node.radius,
      isOrchestrator: node.isOrchestrator,
      parentId: node.parentId,
    });
  });

  // Place children radially around their parents in BFS order
  const childrenByParent = new Map<string, Array<OrchestratorGraphNode>>();
  for (const node of graph.nodes) {
    if (node.parentId === null) continue;
    const list = childrenByParent.get(node.parentId);
    if (list) {
      list.push(node);
    } else {
      childrenByParent.set(node.parentId, [node]);
    }
  }

  const queue: Array<string> = roots.map((root) => root.id);
  const visited = new Set<string>(queue);

  while (queue.length > 0) {
    const parentId = queue.shift()!;
    const parentPos = positionMap.get(parentId);
    const children = childrenByParent.get(parentId) ?? [];
    if (!parentPos || children.length === 0) continue;

    const sortedChildren = children.toSorted((a, b) => a.id.localeCompare(b.id));
    const baseAngle = seededUnitFloat(parentId, 2) * Math.PI * 2;
    const orbitRadius = 62 + parentPos.radius * 2.1 + Math.min(40, sortedChildren.length * 4);

    sortedChildren.forEach((child, childIndex) => {
      if (!visited.has(child.id)) {
        visited.add(child.id);
        queue.push(child.id);
      }

      const existing = previousPositions?.get(child.id);
      if (existing && Number.isFinite(existing.x) && Number.isFinite(existing.y)) {
        positionMap.set(child.id, {
          id: child.id,
          x: existing.x,
          y: existing.y,
          vx: Number.isFinite(existing.vx) ? existing.vx : 0,
          vy: Number.isFinite(existing.vy) ? existing.vy : 0,
          radius: child.radius,
          isOrchestrator: child.isOrchestrator,
          parentId: child.parentId,
        });
        return;
      }

      const angle = baseAngle + (childIndex / Math.max(1, sortedChildren.length)) * Math.PI * 2;
      const jitter = (seededUnitFloat(child.id, 3) - 0.5) * 14;
      positionMap.set(child.id, {
        id: child.id,
        x: parentPos.x + Math.cos(angle) * (orbitRadius + jitter),
        y: parentPos.y + Math.sin(angle) * (orbitRadius + jitter),
        vx: 0,
        vy: 0,
        radius: child.radius,
        isOrchestrator: child.isOrchestrator,
        parentId: child.parentId,
      });
    });
  }

  // Fallback for any nodes in a cycle not reachable from a root
  for (const node of graph.nodes) {
    if (positionMap.has(node.id)) continue;
    const existing = previousPositions?.get(node.id);
    if (existing && Number.isFinite(existing.x) && Number.isFinite(existing.y)) {
      positionMap.set(node.id, {
        id: node.id,
        x: existing.x,
        y: existing.y,
        vx: Number.isFinite(existing.vx) ? existing.vx : 0,
        vy: Number.isFinite(existing.vy) ? existing.vy : 0,
        radius: node.radius,
        isOrchestrator: node.isOrchestrator,
        parentId: node.parentId,
      });
      continue;
    }
    const angle = seededUnitFloat(node.id, 4) * Math.PI * 2;
    const dist = 120 + seededUnitFloat(node.id, 5) * 100;
    positionMap.set(node.id, {
      id: node.id,
      x: Math.cos(angle) * dist,
      y: Math.sin(angle) * dist,
      vx: 0,
      vy: 0,
      radius: node.radius,
      isOrchestrator: node.isOrchestrator,
      parentId: node.parentId,
    });
  }

  return graph.nodes.map((node) => positionMap.get(node.id)!);
}

export function stepForceLayout(
  nodes: Array<GraphSimulationNode>,
  edges: ReadonlyArray<OrchestratorGraphEdge>,
  options: GraphForceOptions = {},
): void {
  const count = nodes.length;
  if (count === 0) return;

  const repelStrength = options.repelStrength ?? 2400;
  const linkDistance = options.linkDistance ?? 95;
  const centerStrength = options.centerStrength ?? 0.022;
  const damping = options.damping ?? 0.84;
  const alpha = options.alpha ?? 1;
  const maxSpeed = 24;

  const forcesX = new Float64Array(count);
  const forcesY = new Float64Array(count);
  const indexById = new Map<string, number>();

  for (let i = 0; i < count; i += 1) {
    indexById.set(nodes[i]!.id, i);
  }

  // 1. Pairwise Coulomb repulsion + soft collision spacing
  for (let i = 0; i < count; i += 1) {
    const ni = nodes[i]!;
    for (let j = i + 1; j < count; j += 1) {
      const nj = nodes[j]!;
      let dx = nj.x - ni.x;
      let dy = nj.y - ni.y;
      if (dx === 0 && dy === 0) {
        const angle = ((i * 7 + j * 13) % 360) * (Math.PI / 180);
        dx = Math.cos(angle) * 0.5;
        dy = Math.sin(angle) * 0.5;
      }
      const rawDistSq = dx * dx + dy * dy;
      const distSq = Math.max(rawDistSq, 36);
      const dist = Math.sqrt(distSq);
      const ux = dx / dist;
      const uy = dy / dist;

      const radiusScale = 1 + (ni.radius + nj.radius) * 0.028;
      let repel = (repelStrength * radiusScale * alpha) / distSq;

      const minGap = ni.radius + nj.radius + 18;
      if (dist < minGap) {
        repel += (minGap - dist) * 0.25 * alpha;
      }

      const fx = ux * repel;
      const fy = uy * repel;
      forcesX[i] = forcesX[i]! - fx;
      forcesY[i] = forcesY[i]! - fy;
      forcesX[j] = forcesX[j]! + fx;
      forcesY[j] = forcesY[j]! + fy;
    }
  }

  // 2. Hooke spring attraction along directed edges
  for (const edge of edges) {
    const sourceIndex = indexById.get(edge.sourceId);
    const targetIndex = indexById.get(edge.targetId);
    if (sourceIndex === undefined || targetIndex === undefined) continue;

    const source = nodes[sourceIndex]!;
    const target = nodes[targetIndex]!;
    const dx = target.x - source.x;
    const dy = target.y - source.y;
    const dist = Math.max(Math.hypot(dx, dy), 0.001);
    const ux = dx / dist;
    const uy = dy / dist;

    const isOrbitLink =
      edge.kind === "delegated" ||
      edge.kind === "subagent" ||
      edge.kind === "workflow" ||
      edge.kind === "sideChat";
    const desiredDist = isOrbitLink
      ? linkDistance * 0.68 + source.radius + target.radius
      : linkDistance * 1.15 + source.radius + target.radius;
    const stiffness = (isOrbitLink ? 0.095 : 0.045) * alpha;

    const spring = (dist - desiredDist) * stiffness;
    const fx = ux * spring;
    const fy = uy * spring;

    // Orchestrator hubs resist pull slightly more than small leaf agents so leaves orbit around them
    const sourceWeight = source.isOrchestrator && !target.isOrchestrator ? 0.32 : 0.5;
    const targetWeight = 1 - sourceWeight;

    forcesX[sourceIndex] = forcesX[sourceIndex]! + fx * sourceWeight;
    forcesY[sourceIndex] = forcesY[sourceIndex]! + fy * sourceWeight;
    forcesX[targetIndex] = forcesX[targetIndex]! - fx * targetWeight;
    forcesY[targetIndex] = forcesY[targetIndex]! - fy * targetWeight;
  }

  // 3. Gentle center gravity
  for (let i = 0; i < count; i += 1) {
    const node = nodes[i]!;
    const gravityMultiplier = node.parentId === null ? 1 : 0.45;
    forcesX[i] = forcesX[i]! - node.x * centerStrength * gravityMultiplier * alpha;
    forcesY[i] = forcesY[i]! - node.y * centerStrength * gravityMultiplier * alpha;
  }

  // 4. Integrate velocity with damping & clamping
  for (let i = 0; i < count; i += 1) {
    const node = nodes[i]!;
    if (node.pinned) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }

    const nextVx = (node.vx + forcesX[i]!) * damping;
    const nextVy = (node.vy + forcesY[i]!) * damping;

    node.vx = Number.isFinite(nextVx) ? Math.max(-maxSpeed, Math.min(maxSpeed, nextVx)) : 0;
    node.vy = Number.isFinite(nextVy) ? Math.max(-maxSpeed, Math.min(maxSpeed, nextVy)) : 0;
    node.x = Number.isFinite(node.x + node.vx) ? node.x + node.vx : 0;
    node.y = Number.isFinite(node.y + node.vy) ? node.y + node.vy : 0;
  }
}
