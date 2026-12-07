import {
  scopeProjectRef,
  scopedProjectKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, Var, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  LocateFixedIcon,
  MinusIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "~/env";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { readPreparedConnection, usePreparedConnection } from "../../state/session";
import { buildThreadRouteParams } from "../../threadRoutes";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import {
  buildOrchestratorGraph,
  createInitialGraphPositions,
  stepForceLayout,
  type GraphEdgeKind,
  type GraphNativeSubagent,
  type GraphSimulationNode,
  type OrchestratorGraphNode,
} from "./orchestratorGraph.logic";

interface CameraTransform {
  x: number;
  y: number;
  scale: number;
}

interface PhysicsSettings {
  repelStrength: number;
  linkDistance: number;
  centerStrength: number;
}

const DEFAULT_PHYSICS: PhysicsSettings = {
  repelStrength: 2400,
  linkDistance: 95,
  centerStrength: 0.022,
};

const EDGE_COLOR_IDLE = "rgba(94, 185, 200, 0.32)";
const EDGE_COLOR_DIMMED = "rgba(94, 185, 200, 0.08)";
const EDGE_COLOR_FORK_IDLE = "rgba(148, 163, 184, 0.24)";

function clampScale(value: number): number {
  return Math.max(0.16, Math.min(4.5, value));
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function drawDirectionalChevron(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  targetRadius: number,
  color: string,
  scale: number,
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < targetRadius + 10) return;

  const angle = Math.atan2(dy, dx);
  const tipOffset = targetRadius + 5 / Math.max(0.4, scale);
  const tipX = x2 - Math.cos(angle) * tipOffset;
  const tipY = y2 - Math.sin(angle) * tipOffset;
  const size = Math.max(4, Math.min(8, 6.5 / Math.max(0.55, scale)));

  ctx.save();
  ctx.translate(tipX, tipY);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.58);
  ctx.lineTo(-size * 0.72, 0);
  ctx.lineTo(-size, size * 0.58);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function computeFitCamera(
  simNodes: ReadonlyArray<GraphSimulationNode>,
  width: number,
  height: number,
): CameraTransform {
  if (simNodes.length === 0 || width <= 0 || height <= 0) {
    return { x: 0, y: 0, scale: 1 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const node of simNodes) {
    const pad = node.radius + 36;
    if (node.x - pad < minX) minX = node.x - pad;
    if (node.x + pad > maxX) maxX = node.x + pad;
    if (node.y - pad < minY) minY = node.y - pad;
    if (node.y + pad > maxY) maxY = node.y + pad;
  }

  const spanX = Math.max(120, maxX - minX);
  const spanY = Math.max(120, maxY - minY);
  const scale = clampScale(Math.min((width * 0.82) / spanX, (height * 0.78) / spanY, 1.35));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return {
    x: -cx * scale,
    y: -cy * scale,
    scale,
  };
}

interface ServerGraphSubagentPayload {
  readonly id: string;
  readonly parentThreadId: string;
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

async function fetchNativeSubagentsForEnvironment(
  environmentId: EnvironmentId,
): Promise<ReadonlyArray<GraphNativeSubagent>> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) return [];
  const baseUrl = prepared.httpBaseUrl ? prepared.httpBaseUrl.replace(/\/+$/, "") : "";
  const headers: Record<string, string> = {};
  if (prepared.httpAuthorization?._tag === "Bearer") {
    headers.authorization = `Bearer ${prepared.httpAuthorization.token}`;
  } else if (prepared.httpAuthorization?._tag === "Dpop") {
    headers.authorization = `Bearer ${prepared.httpAuthorization.accessToken}`;
  }
  const response = await fetch(`${baseUrl}/api/agy/graph/subagents`, {
    method: "GET",
    credentials: "include",
    headers,
  });
  if (!response.ok) return [];
  const data = (await response.json().catch(() => null)) as {
    readonly subagents?: ReadonlyArray<ServerGraphSubagentPayload>;
  } | null;
  if (!data || !Array.isArray(data.subagents)) return [];
  return data.subagents.map((item) => ({
    ...item,
    environmentId,
    parentThreadId: item.parentThreadId as ThreadId,
  }));
}

export function OrchestratorGraphPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const threads = useThreadShells();
  const projects = useProjects();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const preparedPrimaryConnection = usePreparedConnection(primaryEnvironmentId);
  const primaryConnectionReady = preparedPrimaryConnection._tag === "Some";

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProjectKey, setSelectedProjectKey] = useState<string>("all");
  const [orchestratedOnly, setOrchestratedOnly] = useState(false);
  const [includeForksAndSideChats, setIncludeForksAndSideChats] = useState(true);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [physics, setPhysics] = useState<PhysicsSettings>(DEFAULT_PHYSICS);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [cursorMode, setCursorMode] = useState<"grab" | "grabbing" | "pointer">("grab");
  const [nativeSubagents, setNativeSubagents] = useState<ReadonlyArray<GraphNativeSubagent>>([]);

  const loadNativeSubagents = useEffectEvent(async () => {
    const ids = new Set<EnvironmentId>();
    if (primaryEnvironmentId !== null) ids.add(primaryEnvironmentId);
    for (const thread of threads) {
      ids.add(thread.environmentId);
    }
    const envIds = [...ids];
    if (envIds.length === 0) return;
    const batches = await Promise.all(
      envIds.map((envId) => fetchNativeSubagentsForEnvironment(envId).catch(() => [])),
    );
    setNativeSubagents(batches.flat());
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads native subagents (e.g. Antigravity invoke_subagent) from connected environments for the graph view
  useEffect(() => {
    if (!primaryConnectionReady && threads.length === 0) return;
    let cancelled = false;
    const ids = new Set<EnvironmentId>();
    if (primaryEnvironmentId !== null) ids.add(primaryEnvironmentId);
    for (const thread of threads) {
      ids.add(thread.environmentId);
    }
    const envIds = [...ids];
    if (envIds.length === 0) return;

    void Promise.all(
      envIds.map((envId) => fetchNativeSubagentsForEnvironment(envId).catch(() => [])),
    ).then((batches) => {
      if (cancelled) return;
      setNativeSubagents(batches.flat());
    });

    return () => {
      cancelled = true;
    };
  }, [primaryConnectionReady, primaryEnvironmentId, threads]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportSizeRef = useRef({ width: 0, height: 0 });
  const cameraRef = useRef<CameraTransform>({ x: 0, y: 0, scale: 1 });
  const hasFittedOnceRef = useRef(false);
  const simNodesRef = useRef<Array<GraphSimulationNode>>([]);
  const alphaRef = useRef(1);
  const hoveredNodeIdRef = useRef<string | null>(null);
  const showLabelsRef = useRef(showLabels);
  const physicsRef = useRef(physics);

  const projectOptions = (() => {
    const entries = new Map<string, string>();
    for (const project of projects) {
      entries.set(
        scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
        project.title,
      );
    }
    return [...entries.entries()]
      .map(([key, name]) => ({ key, name }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  })();

  const effectiveProjectKey =
    selectedProjectKey !== "all" &&
    !projectOptions.some((option) => option.key === selectedProjectKey)
      ? "all"
      : selectedProjectKey;

  const graph = buildOrchestratorGraph({
    threads,
    nativeSubagents,
    projects,
    providersByEnvironment,
    filters: {
      searchQuery,
      projectKey: effectiveProjectKey,
      orchestratedOnly,
      includeForksAndSideChats,
      includeArchived,
    },
  });

  const neighborSetById = (() => {
    const map = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      let srcSet = map.get(edge.sourceId);
      if (!srcSet) {
        srcSet = new Set<string>();
        map.set(edge.sourceId, srcSet);
      }
      srcSet.add(edge.targetId);

      let dstSet = map.get(edge.targetId);
      if (!dstSet) {
        dstSet = new Set<string>();
        map.set(edge.targetId, dstSet);
      }
      dstSet.add(edge.sourceId);
    }
    return map;
  })();

  const graphRef = useRef(graph);
  const neighborSetRef = useRef(neighborSetById);

  const pointerDragRef = useRef<{
    kind: "none" | "pan" | "node";
    nodeId: string | null;
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    lastClientY: number;
    movedDistance: number;
  }>({
    kind: "none",
    nodeId: null,
    startClientX: 0,
    startClientY: 0,
    lastClientX: 0,
    lastClientY: 0,
    movedDistance: 0,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors reactive render settings into refs read inside the requestAnimationFrame loop
  useEffect(() => {
    showLabelsRef.current = showLabels;
    physicsRef.current = physics;
    graphRef.current = graph;
    neighborSetRef.current = neighborSetById;
  }, [showLabels, physics, graph, neighborSetById]);

  // Sync simulation nodes cleanly whenever the graph structure changes, preserving existing positions.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the mutable physics simulation nodes synchronized with the reactive thread graph while preserving coordinates
  useEffect(() => {
    const previous = new Map(
      simNodesRef.current.map((node) => [
        node.id,
        { x: node.x, y: node.y, vx: node.vx, vy: node.vy },
      ]),
    );
    const nextSimNodes = createInitialGraphPositions(graph, previous);
    simNodesRef.current = nextSimNodes;
    alphaRef.current = Math.max(alphaRef.current, previous.size === 0 ? 1 : 0.45);

    if (
      !hasFittedOnceRef.current &&
      nextSimNodes.length > 0 &&
      viewportSizeRef.current.width > 0 &&
      viewportSizeRef.current.height > 0
    ) {
      cameraRef.current = computeFitCamera(
        nextSimNodes,
        viewportSizeRef.current.width,
        viewportSizeRef.current.height,
      );
      hasFittedOnceRef.current = true;
    }

    if (hoveredNodeIdRef.current !== null && !graph.nodeById.has(hoveredNodeIdRef.current)) {
      hoveredNodeIdRef.current = null;
      setHoveredNodeId(null);
    }
  }, [graph]);

  const screenToWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left - rect.width / 2;
    const sy = clientY - rect.top - rect.height / 2;
    const cam = cameraRef.current;
    return {
      x: (sx - cam.x) / cam.scale,
      y: (sy - cam.y) / cam.scale,
    };
  };

  const hitTestNode = (clientX: number, clientY: number): OrchestratorGraphNode | null => {
    const world = screenToWorld(clientX, clientY);
    const currentGraph = graphRef.current;
    const hitPadding = 7 / Math.max(0.4, cameraRef.current.scale);
    for (let i = simNodesRef.current.length - 1; i >= 0; i -= 1) {
      const simNode = simNodesRef.current[i]!;
      const meta = currentGraph.nodeById.get(simNode.id);
      if (!meta) continue;
      const dist = Math.hypot(world.x - simNode.x, world.y - simNode.y);
      if (dist <= meta.radius + hitPadding) {
        return meta;
      }
    }
    return null;
  };

  const fitView = useEffectEvent(() => {
    const { width, height } = viewportSizeRef.current;
    if (width <= 0 || height <= 0) return;
    cameraRef.current = computeFitCamera(simNodesRef.current, width, height);
  });

  const reheatPhysics = () => {
    alphaRef.current = 1;
    void loadNativeSubagents();
  };

  const zoomBy = (factor: number, anchorClient?: { x: number; y: number }) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    const nextScale = clampScale(cam.scale * factor);
    if (nextScale === cam.scale) return;

    const anchorX = anchorClient ? anchorClient.x - rect.left - rect.width / 2 : 0;
    const anchorY = anchorClient ? anchorClient.y - rect.top - rect.height / 2 : 0;
    const worldX = (anchorX - cam.x) / cam.scale;
    const worldY = (anchorY - cam.y) / cam.scale;

    cameraRef.current = {
      scale: nextScale,
      x: anchorX - worldX * nextScale,
      y: anchorY - worldY * nextScale,
    };
  };

  const handleWheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0014);
    zoomBy(factor, { x: event.clientX, y: event.clientY });
  });

  // Canvas ResizeObserver, non-passive wheel zoom, and 60fps Obsidian force-graph render loop.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages canvas DPR sizing, non-passive wheel zoom, and the requestAnimationFrame physics & rendering loop
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const updateCanvasSize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      viewportSizeRef.current = { width, height };
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      if (!hasFittedOnceRef.current && simNodesRef.current.length > 0) {
        cameraRef.current = computeFitCamera(simNodesRef.current, width, height);
        hasFittedOnceRef.current = true;
      }
    };

    updateCanvasSize();
    const stopResize = observeResize(container, () => {
      updateCanvasSize();
    });
    canvas.addEventListener("wheel", handleWheel, { passive: false });

    let frameId = 0;
    const startMs = performance.now();

    const renderFrame = (nowMs: number) => {
      const elapsedSec = (nowMs - startMs) / 1000;
      const ctx = canvas.getContext("2d");
      const { width, height } = viewportSizeRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

      if (ctx && width > 0 && height > 0) {
        const currentGraph = graphRef.current;
        const simNodes = simNodesRef.current;

        if (simNodes.length > 0 && alphaRef.current > 0.008) {
          stepForceLayout(simNodes, currentGraph.edges, {
            repelStrength: physicsRef.current.repelStrength,
            linkDistance: physicsRef.current.linkDistance,
            centerStrength: physicsRef.current.centerStrength,
            alpha: alphaRef.current,
          });
          const minWarmAlpha = pointerDragRef.current.kind === "node" ? 0.35 : 0.015;
          alphaRef.current = Math.max(minWarmAlpha, alphaRef.current * 0.992);
        }

        ctx.save();
        ctx.scale(dpr, dpr);

        const bgGrad = ctx.createRadialGradient(
          width * 0.5,
          height * 0.48,
          20,
          width * 0.5,
          height * 0.5,
          Math.max(width, height) * 0.72,
        );
        bgGrad.addColorStop(0, "#1a1c24");
        bgGrad.addColorStop(0.6, "#14151a");
        bgGrad.addColorStop(1, "#0f1014");
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, width, height);

        const cam = cameraRef.current;
        ctx.translate(width / 2 + cam.x, height / 2 + cam.y);
        ctx.scale(cam.scale, cam.scale);

        const simById = new Map<string, GraphSimulationNode>();
        for (const simNode of simNodes) {
          simById.set(simNode.id, simNode);
        }

        const hoveredId = hoveredNodeIdRef.current;
        const hoveredNeighbors = hoveredId ? neighborSetRef.current.get(hoveredId) : undefined;
        const isSpotlightActive = hoveredId !== null;

        // 1. Draw edges
        for (const edge of currentGraph.edges) {
          const sourcePos = simById.get(edge.sourceId);
          const targetPos = simById.get(edge.targetId);
          const sourceMeta = currentGraph.nodeById.get(edge.sourceId);
          const targetMeta = currentGraph.nodeById.get(edge.targetId);
          if (!sourcePos || !targetPos || !sourceMeta || !targetMeta) continue;

          const isEdgeHighlighted =
            hoveredId !== null && (edge.sourceId === hoveredId || edge.targetId === hoveredId);
          const isEdgeWorking = sourceMeta.isActive || targetMeta.isActive;

          ctx.save();
          if (edge.kind === "fork") {
            ctx.setLineDash([4 / cam.scale, 4 / cam.scale]);
          }

          ctx.beginPath();
          ctx.moveTo(sourcePos.x, sourcePos.y);
          ctx.lineTo(targetPos.x, targetPos.y);

          if (isEdgeHighlighted) {
            ctx.strokeStyle = sourceMeta.color;
            ctx.globalAlpha = 0.88;
            ctx.lineWidth = 1.9 / Math.max(0.5, cam.scale);
          } else if (isSpotlightActive) {
            ctx.strokeStyle = EDGE_COLOR_DIMMED;
            ctx.lineWidth = 1 / Math.max(0.5, cam.scale);
          } else if (isEdgeWorking) {
            ctx.strokeStyle = "rgba(103, 232, 249, 0.56)";
            ctx.lineWidth = 1.4 / Math.max(0.5, cam.scale);
          } else {
            ctx.strokeStyle = edge.kind === "fork" ? EDGE_COLOR_FORK_IDLE : EDGE_COLOR_IDLE;
            ctx.lineWidth = 1.05 / Math.max(0.5, cam.scale);
          }
          ctx.stroke();
          ctx.setLineDash([]);

          if (isEdgeHighlighted || (isEdgeWorking && !isSpotlightActive)) {
            drawDirectionalChevron(
              ctx,
              sourcePos.x,
              sourcePos.y,
              targetPos.x,
              targetPos.y,
              targetMeta.radius,
              isEdgeHighlighted ? sourceMeta.color : "rgba(103, 232, 249, 0.85)",
              cam.scale,
            );
          }

          if (isEdgeWorking && (!isSpotlightActive || isEdgeHighlighted)) {
            const phaseOffset =
              ((edge.sourceId.charCodeAt(0) + edge.targetId.charCodeAt(0)) % 17) / 17;
            const t = (elapsedSec * 0.65 + phaseOffset) % 1;
            const px = sourcePos.x + (targetPos.x - sourcePos.x) * t;
            const py = sourcePos.y + (targetPos.y - sourcePos.y) * t;
            const packetRadius = Math.max(1.8, 2.5 / Math.max(0.6, cam.scale));

            ctx.beginPath();
            ctx.arc(px, py, packetRadius * 2.2, 0, Math.PI * 2);
            ctx.fillStyle = sourceMeta.glowColor;
            ctx.globalAlpha = 0.5;
            ctx.fill();

            ctx.beginPath();
            ctx.arc(px, py, packetRadius, 0, Math.PI * 2);
            ctx.fillStyle = "#e0f2fe";
            ctx.globalAlpha = 0.95;
            ctx.fill();
          }

          ctx.restore();
        }

        // 2. Draw nodes
        const orderedNodes = [...simNodes].toSorted((a, b) => {
          if (a.id === hoveredId) return 1;
          if (b.id === hoveredId) return -1;
          if (a.isOrchestrator !== b.isOrchestrator) return a.isOrchestrator ? 1 : -1;
          return 0;
        });

        for (const simNode of orderedNodes) {
          const meta = currentGraph.nodeById.get(simNode.id);
          if (!meta) continue;

          const isHovered = simNode.id === hoveredId;
          const isNeighbor = hoveredNeighbors?.has(simNode.id) ?? false;
          const isDimmed = isSpotlightActive && !isHovered && !isNeighbor;

          ctx.save();
          ctx.globalAlpha = isDimmed ? 0.2 : 1;

          if (meta.isActive) {
            const pulse = (Math.sin(elapsedSec * 3.4 + meta.radius) + 1) * 0.5;
            const ringRadius = meta.radius + 4 + pulse * 7;
            ctx.beginPath();
            ctx.arc(simNode.x, simNode.y, ringRadius, 0, Math.PI * 2);
            ctx.strokeStyle = meta.color;
            ctx.globalAlpha = (isDimmed ? 0.12 : 0.55) * (1 - pulse * 0.65);
            ctx.lineWidth = 1.6 / Math.max(0.55, cam.scale);
            ctx.stroke();
            ctx.globalAlpha = isDimmed ? 0.2 : 1;
          }

          if (meta.isOrchestrator || meta.isActive || isHovered) {
            const glowRadius = meta.radius * (isHovered ? 2.8 : meta.isOrchestrator ? 2.3 : 1.9);
            const glow = ctx.createRadialGradient(
              simNode.x,
              simNode.y,
              meta.radius * 0.3,
              simNode.x,
              simNode.y,
              glowRadius,
            );
            glow.addColorStop(0, meta.glowColor);
            glow.addColorStop(1, "rgba(0, 0, 0, 0)");
            ctx.beginPath();
            ctx.arc(simNode.x, simNode.y, glowRadius, 0, Math.PI * 2);
            ctx.fillStyle = glow;
            ctx.fill();
          }

          ctx.beginPath();
          ctx.arc(simNode.x, simNode.y, meta.radius, 0, Math.PI * 2);
          ctx.fillStyle = meta.color;
          ctx.fill();

          ctx.lineWidth =
            (isHovered ? 2.2 : meta.isOrchestrator ? 1.4 : 1) / Math.max(0.55, cam.scale);
          ctx.strokeStyle = isHovered
            ? "rgba(255, 255, 255, 0.95)"
            : isNeighbor
              ? "rgba(255, 255, 255, 0.65)"
              : "rgba(255, 255, 255, 0.24)";
          ctx.stroke();

          if (meta.isOrchestrator) {
            ctx.beginPath();
            ctx.arc(simNode.x, simNode.y, Math.max(2.5, meta.radius * 0.34), 0, Math.PI * 2);
            ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
            ctx.fill();
          }

          ctx.restore();
        }

        // 3. Draw crisp labels beneath nodes
        if (showLabelsRef.current) {
          for (const simNode of orderedNodes) {
            const meta = currentGraph.nodeById.get(simNode.id);
            if (!meta) continue;

            const isHovered = simNode.id === hoveredId;
            const isNeighbor = hoveredNeighbors?.has(simNode.id) ?? false;
            const isDimmed = isSpotlightActive && !isHovered && !isNeighbor;

            const shouldDrawLabel =
              isHovered || isNeighbor || meta.isOrchestrator || cam.scale >= 0.45;
            if (!shouldDrawLabel) continue;

            const fontSize = Math.max(9.5, Math.min(12.5, 11 / Math.pow(cam.scale, 0.35)));
            const subFontSize = fontSize * 0.88;
            const labelY = simNode.y + meta.radius + 5 / Math.max(0.6, cam.scale);

            ctx.save();
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            ctx.globalAlpha = isDimmed ? 0.14 : isHovered ? 1 : 0.92;

            ctx.font = `600 ${fontSize}px Inter, ui-sans-serif, system-ui, sans-serif`;
            const primaryLine = truncateText(
              meta.isNativeSubagent ? meta.title : meta.modelLabel,
              24,
            );
            const secondaryLine = truncateText(
              meta.isNativeSubagent ? meta.modelLabel : meta.title,
              26,
            );

            ctx.lineWidth = 3 / Math.max(0.6, cam.scale);
            ctx.strokeStyle = "rgba(17, 18, 24, 0.92)";
            ctx.strokeText(primaryLine, simNode.x, labelY);
            ctx.fillStyle = isHovered ? "#ffffff" : "rgba(244, 244, 245, 0.94)";
            ctx.fillText(primaryLine, simNode.x, labelY);

            if (
              secondaryLine &&
              (cam.scale >= 0.58 || meta.isOrchestrator || isHovered || isNeighbor)
            ) {
              ctx.font = `400 ${subFontSize}px Inter, ui-sans-serif, system-ui, sans-serif`;
              const titleY = labelY + fontSize * 1.18;
              ctx.strokeText(secondaryLine, simNode.x, titleY);
              ctx.fillStyle = isHovered ? "rgba(228, 228, 231, 0.95)" : "rgba(161, 161, 170, 0.85)";
              ctx.fillText(secondaryLine, simNode.x, titleY);
            }

            ctx.restore();
          }
        }

        ctx.restore();
      }

      frameId = requestAnimationFrame(renderFrame);
    };

    frameId = requestAnimationFrame(renderFrame);
    return () => {
      cancelAnimationFrame(frameId);
      stopResize();
      canvas.removeEventListener("wheel", handleWheel);
    };
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const hit = hitTestNode(event.clientX, event.clientY);

    if (hit) {
      const simNode = simNodesRef.current.find((candidate) => candidate.id === hit.id);
      if (simNode) {
        simNode.pinned = true;
      }
      alphaRef.current = Math.max(alphaRef.current, 0.45);
      pointerDragRef.current = {
        kind: "node",
        nodeId: hit.id,
        startClientX: event.clientX,
        startClientY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        movedDistance: 0,
      };
      setCursorMode("grabbing");
    } else {
      pointerDragRef.current = {
        kind: "pan",
        nodeId: null,
        startClientX: event.clientX,
        startClientY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        movedDistance: 0,
      };
      setCursorMode("grabbing");
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = pointerDragRef.current;
    if (drag.kind === "node" && drag.nodeId !== null) {
      const stepDist = Math.hypot(
        event.clientX - drag.lastClientX,
        event.clientY - drag.lastClientY,
      );
      drag.movedDistance += stepDist;
      drag.lastClientX = event.clientX;
      drag.lastClientY = event.clientY;

      const world = screenToWorld(event.clientX, event.clientY);
      const simNode = simNodesRef.current.find((candidate) => candidate.id === drag.nodeId);
      if (simNode) {
        simNode.x = world.x;
        simNode.y = world.y;
        simNode.vx = 0;
        simNode.vy = 0;
      }
      alphaRef.current = Math.max(alphaRef.current, 0.4);
      return;
    }

    if (drag.kind === "pan") {
      const dx = event.clientX - drag.lastClientX;
      const dy = event.clientY - drag.lastClientY;
      drag.movedDistance += Math.hypot(dx, dy);
      drag.lastClientX = event.clientX;
      drag.lastClientY = event.clientY;
      cameraRef.current = {
        ...cameraRef.current,
        x: cameraRef.current.x + dx,
        y: cameraRef.current.y + dy,
      };
      return;
    }

    const hit = hitTestNode(event.clientX, event.clientY);
    const nextHoverId = hit?.id ?? null;
    if (nextHoverId !== hoveredNodeIdRef.current) {
      hoveredNodeIdRef.current = nextHoverId;
      setHoveredNodeId(nextHoverId);
    }
    setCursorMode(nextHoverId ? "pointer" : "grab");
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = pointerDragRef.current;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (drag.kind === "node" && drag.nodeId !== null) {
      const simNode = simNodesRef.current.find((candidate) => candidate.id === drag.nodeId);
      if (simNode) {
        simNode.pinned = false;
      }
      const totalTravel = Math.hypot(
        event.clientX - drag.startClientX,
        event.clientY - drag.startClientY,
      );
      if (totalTravel < 5) {
        const node = graphRef.current.nodeById.get(drag.nodeId);
        if (node) {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(node.environmentId, node.threadId)),
          });
        }
      }
    }

    pointerDragRef.current = {
      kind: "none",
      nodeId: null,
      startClientX: 0,
      startClientY: 0,
      lastClientX: 0,
      lastClientY: 0,
      movedDistance: 0,
    };
    const hit = hitTestNode(event.clientX, event.clientY);
    setCursorMode(hit ? "pointer" : "grab");
  };

  const handlePointerLeave = () => {
    if (pointerDragRef.current.kind === "none") {
      hoveredNodeIdRef.current = null;
      setHoveredNodeId(null);
      setCursorMode("grab");
    }
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (hitTestNode(event.clientX, event.clientY) === null) {
      fitView();
    }
  };

  const hoveredNode = hoveredNodeId ? (graph.nodeById.get(hoveredNodeId) ?? null) : null;
  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    effectiveProjectKey !== "all" ||
    orchestratedOnly ||
    !includeForksAndSideChats ||
    includeArchived;

  const resetFilters = () => {
    setSearchQuery("");
    setSelectedProjectKey("all");
    setOrchestratedOnly(false);
    setIncludeForksAndSideChats(true);
    setIncludeArchived(false);
  };

  const edgeRelationLabel = (kind: GraphEdgeKind | null): string => {
    switch (kind) {
      case "fork":
        return gt`Forked from`;
      case "sideChat":
        return gt`Side chat of`;
      case "workflow":
        return gt`Workflow step of`;
      case "subagent":
        return gt`Subagent of`;
      case "delegated":
      default:
        return gt`Delegated by`;
    }
  };

  const statusBadgeLabel = (status: string, isActive: boolean): string => {
    if (!isActive && status === "idle") return gt`Idle`;
    switch (status) {
      case "running":
        return gt`Running`;
      case "starting":
        return gt`Starting`;
      case "preparing":
        return gt`Preparing`;
      case "waiting":
        return gt`Waiting`;
      case "completed":
        return gt`Completed`;
      case "failed":
        return gt`Failed`;
      case "interrupted":
        return gt`Interrupted`;
      default:
        return isActive ? gt`Working` : gt`Idle`;
    }
  };

  return (
    <SidebarInset className="dark relative h-dvh min-h-0 overflow-hidden select-none">
      {/* Top Electron drag region strip that does not intercept interactive controls */}
      {isElectron ? (
        <div
          aria-hidden="true"
          className="drag-region pointer-events-none absolute inset-x-0 top-0 z-10 h-[var(--workspace-topbar-height)]"
        />
      ) : null}

      {/* Full-bleed interactive canvas */}
      <div
        ref={containerRef}
        className="relative size-full overflow-hidden bg-background text-foreground"
      >
        <canvas
          ref={canvasRef}
          aria-label={gt`Orchestrator agent graph`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onDoubleClick={handleDoubleClick}
          className={cn(
            "block size-full touch-none",
            cursorMode === "pointer"
              ? "cursor-pointer"
              : cursorMode === "grabbing"
                ? "cursor-grabbing"
                : "cursor-grab",
          )}
        />
      </div>

      {/* Top-left floating Settings/Filter trigger & Obsidian collapsible panel */}
      <div
        className={cn(
          "pointer-events-none absolute top-[var(--workspace-controls-top)] left-3 z-20 flex flex-col items-start gap-2 pt-1.5",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
      >
        <div className="pointer-events-auto flex items-center gap-2 [-webkit-app-region:no-drag]">
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant={settingsOpen ? "secondary" : "outline"}
                aria-label={gt`Graph settings and filters`}
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen((open) => !open)}
              >
                <SlidersHorizontalIcon className="size-3.5" />
              </Button>
            }
            label={gt`Graph settings and filters`}
            side="bottom"
          />
          <div className="hidden items-center gap-2 rounded-lg border border-border bg-popover/85 px-2.5 py-1 text-xs font-medium text-foreground shadow-md backdrop-blur-md sm:flex">
            <NetworkIcon className="size-3.5 text-info" />
            <span>
              <T>Orchestrator Graph</T>
            </span>
          </div>
        </div>

        {settingsOpen ? (
          <div className="pointer-events-auto w-72 rounded-xl border border-border bg-popover/95 p-3.5 text-xs text-popover-foreground shadow-2xl backdrop-blur-xl [-webkit-app-region:no-drag]">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-semibold tracking-wide text-foreground">
                <T>Filters &amp; Physics</T>
              </span>
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="cursor-pointer text-2xs text-info hover:underline"
                >
                  <T>Reset</T>
                </button>
              ) : null}
            </div>

            <div className="space-y-3">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" />
                </InputGroupAddon>
                <InputGroupInput
                  size="sm"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={gt`Filter by agent, model, provider…`}
                  aria-label={gt`Filter graph nodes`}
                />
                {searchQuery.length > 0 ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Clear search`}
                      onClick={() => setSearchQuery("")}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>

              {/* Project selector */}
              <div className="space-y-1">
                <span className="block text-2xs font-medium text-muted-foreground">
                  <T>Project</T>
                </span>
                <Select
                  value={effectiveProjectKey}
                  onValueChange={(value) => {
                    if (value !== null) setSelectedProjectKey(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Filter by project`}>
                    <SelectValue>
                      {effectiveProjectKey === "all"
                        ? gt`All projects`
                        : (projectOptions.find((p) => p.key === effectiveProjectKey)?.name ??
                          gt`All projects`)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="all">{gt`All projects`}</SelectItem>
                    {projectOptions.map((project) => (
                      <SelectItem key={project.key} value={project.key}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              {/* Toggles */}
              <div className="space-y-2 border-t border-border pt-2.5">
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span className="text-foreground">
                    <T>Orchestrated only</T>
                  </span>
                  <Switch
                    size="sm"
                    checked={orchestratedOnly}
                    onCheckedChange={setOrchestratedOnly}
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span className="text-foreground">
                    <T>Include forks &amp; side chats</T>
                  </span>
                  <Switch
                    size="sm"
                    checked={includeForksAndSideChats}
                    onCheckedChange={setIncludeForksAndSideChats}
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span className="text-foreground">
                    <T>Include archived</T>
                  </span>
                  <Switch
                    size="sm"
                    checked={includeArchived}
                    onCheckedChange={setIncludeArchived}
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span className="text-foreground">
                    <T>Show labels</T>
                  </span>
                  <Switch size="sm" checked={showLabels} onCheckedChange={setShowLabels} />
                </label>
              </div>

              {/* Physics sliders */}
              <div className="space-y-2.5 border-t border-border pt-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-2xs font-medium text-muted-foreground">
                    <T>Forces</T>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPhysics(DEFAULT_PHYSICS);
                      reheatPhysics();
                    }}
                    className="cursor-pointer text-2xs text-muted-foreground hover:text-foreground"
                  >
                    <T>Default</T>
                  </button>
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between text-2xs text-muted-foreground">
                    <span>
                      <T>Repel force</T>
                    </span>
                    <span className="tabular-nums text-foreground">{physics.repelStrength}</span>
                  </div>
                  <input
                    type="range"
                    min={800}
                    max={6000}
                    step={100}
                    value={physics.repelStrength}
                    onChange={(event) => {
                      const repelStrength = Number(event.target.value);
                      setPhysics((prev) => ({ ...prev, repelStrength }));
                      reheatPhysics();
                    }}
                    className="h-1.5 w-full cursor-pointer accent-info"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-2xs text-muted-foreground">
                    <span>
                      <T>Link distance</T>
                    </span>
                    <span className="tabular-nums text-foreground">{physics.linkDistance}</span>
                  </div>
                  <input
                    type="range"
                    min={45}
                    max={220}
                    step={5}
                    value={physics.linkDistance}
                    onChange={(event) => {
                      const linkDistance = Number(event.target.value);
                      setPhysics((prev) => ({ ...prev, linkDistance }));
                      reheatPhysics();
                    }}
                    className="h-1.5 w-full cursor-pointer accent-info"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-2xs text-muted-foreground">
                    <span>
                      <T>Center force</T>
                    </span>
                    <span className="tabular-nums text-foreground">
                      {physics.centerStrength.toFixed(3)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.005}
                    max={0.08}
                    step={0.005}
                    value={physics.centerStrength}
                    onChange={(event) => {
                      const centerStrength = Number(event.target.value);
                      setPhysics((prev) => ({ ...prev, centerStrength }));
                      reheatPhysics();
                    }}
                    className="h-1.5 w-full cursor-pointer accent-info"
                  />
                </label>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Top-right quick controls */}
      <div className="pointer-events-auto absolute top-[var(--workspace-controls-top)] right-3 z-20 mt-1.5 flex items-center gap-1 rounded-xl border border-border bg-popover/90 p-1 shadow-lg backdrop-blur-md [-webkit-app-region:no-drag] wco:mr-(--workspace-native-controls-inset)">
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Fit graph to view`}
              onClick={fitView}
            >
              <LocateFixedIcon className="size-3.5" />
            </Button>
          }
          label={gt`Fit to view`}
          side="bottom"
        />
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Re-heat physics simulation`}
              onClick={reheatPhysics}
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
          }
          label={gt`Re-heat physics`}
          side="bottom"
        />
        <div className="mx-0.5 h-4 w-px bg-border" />
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Zoom in`}
              onClick={() => zoomBy(1.25)}
            >
              <PlusIcon className="size-3.5" />
            </Button>
          }
          label={gt`Zoom in`}
          side="bottom"
        />
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Zoom out`}
              onClick={() => zoomBy(0.8)}
            >
              <MinusIcon className="size-3.5" />
            </Button>
          }
          label={gt`Zoom out`}
          side="bottom"
        />
        <div className="mx-0.5 h-4 w-px bg-border" />
        <Button type="button" size="xs" variant="ghost" onClick={() => void navigateToMainApp()}>
          <ArrowLeftIcon className="size-3.5" />
          <span className="hidden sm:inline">
            <T>Back</T>
          </span>
        </Button>
      </div>

      {/* Bottom-left compact Legend & Stats pill */}
      <div className="pointer-events-auto absolute bottom-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-x-3.5 gap-y-1.5 rounded-xl border border-border bg-popover/88 px-3 py-2 text-2xs text-muted-foreground shadow-xl backdrop-blur-md">
        <div className="flex items-center gap-2.5 border-r border-border pr-3 font-medium text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                "size-2 rounded-full",
                graph.stats.activeAgents > 0 ? "animate-pulse bg-info" : "bg-muted-foreground",
              )}
            />
            <T>
              <Var>{graph.stats.activeAgents}</Var> active
            </T>
          </span>
          <span className="text-muted-foreground">·</span>
          <span>
            <T>
              <Var>{graph.stats.orchestrators}</Var> orchestrators
            </T>
          </span>
          <span className="text-muted-foreground">·</span>
          <span>
            <T>
              <Var>{graph.stats.totalAgents}</Var> agents
            </T>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ backgroundColor: "#e838f5" }} />
            <span>
              <T>Gemini Neon / Pro</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ backgroundColor: "#38bdf8" }} />
            <span>
              <T>Gemini Hydrogen</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ backgroundColor: "#22c55e" }} />
            <span>
              <T>GPT / Codex</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ backgroundColor: "#f59e0b" }} />
            <span>
              <T>Claude</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ backgroundColor: "#2dd4bf" }} />
            <span>
              <T>Other</T>
            </span>
          </span>
        </div>
      </div>

      {/* Bottom-right hovered node spotlight detail card */}
      {hoveredNode ? (
        <div className="pointer-events-none absolute right-3 bottom-3 z-20 w-72 rounded-xl border border-border bg-popover/95 p-3.5 text-xs text-popover-foreground shadow-2xl backdrop-blur-xl">
          <div className="flex items-start justify-between gap-2">
            <h2 className="line-clamp-2 text-sm font-semibold text-foreground">
              {hoveredNode.title}
            </h2>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-background/60 px-2 py-0.5 text-3xs font-medium text-foreground">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  hoveredNode.isActive ? "animate-pulse bg-info" : "bg-muted-foreground",
                )}
              />
              {statusBadgeLabel(hoveredNode.status, hoveredNode.isActive)}
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-2xs font-medium text-foreground">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: hoveredNode.color }}
              />
              {hoveredNode.modelLabel}
            </span>
            {hoveredNode.subagentType ? (
              <span className="rounded-md border border-info/30 bg-info/10 px-1.5 py-0.5 font-mono text-2xs text-info">
                {hoveredNode.subagentType}
              </span>
            ) : null}
            <span className="rounded-md bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground">
              {hoveredNode.providerName}
            </span>
            <span className="rounded-md bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground">
              {hoveredNode.projectName}
            </span>
          </div>

          {hoveredNode.promptPreview ? (
            <p className="mt-2 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
              {hoveredNode.promptPreview}
            </p>
          ) : null}

          {hoveredNode.childCount > 0 || hoveredNode.parentTitle ? (
            <div className="mt-2.5 space-y-1 border-t border-border pt-2 text-2xs text-muted-foreground">
              {hoveredNode.childCount > 0 ? (
                <div className="text-foreground">
                  {hoveredNode.descendantCount > hoveredNode.childCount ? (
                    <T>
                      Orchestrating <Var>{hoveredNode.childCount}</Var> direct (
                      <Var>{hoveredNode.descendantCount}</Var> total) agents
                    </T>
                  ) : (
                    <T>
                      Orchestrating <Var>{hoveredNode.childCount}</Var> agents
                    </T>
                  )}
                </div>
              ) : null}
              {hoveredNode.parentTitle ? (
                <div className="truncate">
                  {edgeRelationLabel(hoveredNode.edgeKindFromParent)}{" "}
                  <span className="text-foreground">{hoveredNode.parentTitle}</span>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="mt-2.5 border-t border-border pt-2 text-2xs font-medium text-info">
            {hoveredNode.isNativeSubagent ? (
              <T>Click node to open parent chat</T>
            ) : (
              <T>Click node to open chat</T>
            )}
          </div>
        </div>
      ) : null}

      {/* Empty state */}
      {graph.nodes.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
          <div className="pointer-events-auto max-w-sm rounded-2xl border border-border bg-popover/92 p-6 text-center shadow-2xl backdrop-blur-xl">
            <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full border border-info/30 bg-info/10 text-info">
              <NetworkIcon className="size-5" />
            </div>
            <h2 className="text-sm font-semibold text-foreground">
              {hasActiveFilters ? <T>No matching agents in graph</T> : <T>No agent network yet</T>}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {hasActiveFilters ? (
                <T>
                  No threads match your current filters. Adjust the filters or reset them to view
                  your agent graph.
                </T>
              ) : (
                <T>
                  Chats and delegated subagents across your providers will appear here as an
                  interactive network.
                </T>
              )}
            </p>
            {hasActiveFilters ? (
              <div className="mt-4">
                <Button type="button" size="sm" variant="outline" onClick={resetFilters}>
                  <T>Reset filters</T>
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </SidebarInset>
  );
}
