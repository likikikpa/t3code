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
import { ClaudeAI, GeminiIcon, OpenAI } from "../Icons";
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
  type NodeCompanyBrand,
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
  repelStrength: 3200,
  linkDistance: 120,
  centerStrength: 0.022,
};

const EDGE_COLOR_IDLE = "rgba(94, 185, 200, 0.32)";
const EDGE_COLOR_DIMMED = "rgba(94, 185, 200, 0.08)";
const EDGE_COLOR_FORK_IDLE = "rgba(148, 163, 184, 0.24)";

const BRAND_LOGO_SVG: Record<NodeCompanyBrand, string> = {
  gemini: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="g" x1="3" y1="21" x2="21" y2="3" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4285F4"/><stop offset="50%" stop-color="#9B72CB"/><stop offset="100%" stop-color="#E25B88"/></linearGradient></defs><path d="M12 24A14.304 14.304 0 0 0 0 12A14.304 14.304 0 0 0 12 0A14.304 14.304 0 0 0 24 12A14.304 14.304 0 0 0 12 24Z" fill="url(#g)"/></svg>`,
  openai: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="100 100 411 411" fill="#ffffff"><path fill-rule="evenodd" clip-rule="evenodd" d="M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z"/></svg>`,
  claude: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 256 257" fill="#d97757"><path d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z"/></svg>`,
  other: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 24 24" fill="none" stroke="#2dd4bf" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="4" r="2"/><circle cx="19" cy="17" r="2"/><circle cx="5" cy="17" r="2"/><line x1="12" y1="6" x2="12" y2="9"/><line x1="14.6" y1="13.5" x2="17.2" y2="15.8"/><line x1="9.4" y1="13.5" x2="6.8" y2="15.8"/></svg>`,
};

const brandLogoImageCache: Partial<Record<NodeCompanyBrand, HTMLImageElement>> = {};

function getBrandLogoImage(brand: NodeCompanyBrand): HTMLImageElement | null {
  if (typeof Image === "undefined") return null;
  const cached = brandLogoImageCache[brand];
  if (cached) return cached;
  const img = new Image();
  img.decoding = "async";
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(BRAND_LOGO_SVG[brand])}`;
  brandLogoImageCache[brand] = img;
  return img;
}

function renderCompanyBrandIcon(brand: NodeCompanyBrand, className = "size-3.5 shrink-0") {
  switch (brand) {
    case "gemini":
      return <GeminiIcon className={className} />;
    case "openai":
      return <OpenAI className={cn("text-success", className)} />;
    case "claude":
      return <ClaudeAI className={className} />;
    default:
      return <NetworkIcon className={cn("text-info", className)} />;
  }
}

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
  const [activeOnly, setActiveOnly] = useState(true);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads and polls native subagents (e.g. Antigravity invoke_subagent) from connected environments so working agents appear and disappear live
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

    const refresh = () => {
      void Promise.all(
        envIds.map((envId) => fetchNativeSubagentsForEnvironment(envId).catch(() => [])),
      ).then((batches) => {
        if (cancelled) return;
        setNativeSubagents(batches.flat());
      });
    };

    refresh();
    const intervalId = window.setInterval(refresh, 3000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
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
      activeOnly,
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

          const medallionGrad = ctx.createRadialGradient(
            simNode.x - meta.radius * 0.22,
            simNode.y - meta.radius * 0.25,
            meta.radius * 0.1,
            simNode.x,
            simNode.y,
            meta.radius,
          );
          medallionGrad.addColorStop(0, "#232638");
          medallionGrad.addColorStop(1, "#11131d");

          ctx.beginPath();
          ctx.arc(simNode.x, simNode.y, meta.radius, 0, Math.PI * 2);
          ctx.fillStyle = medallionGrad;
          ctx.fill();

          ctx.lineWidth =
            (isHovered ? 2.4 : meta.isOrchestrator ? 2.0 : 1.5) / Math.max(0.55, cam.scale);
          ctx.strokeStyle = isHovered ? "#ffffff" : meta.color;
          ctx.stroke();

          if (isHovered || isNeighbor) {
            ctx.beginPath();
            ctx.arc(
              simNode.x,
              simNode.y,
              meta.radius + 1.5 / Math.max(0.55, cam.scale),
              0,
              Math.PI * 2,
            );
            ctx.lineWidth = 1.1 / Math.max(0.55, cam.scale);
            ctx.strokeStyle = isHovered ? meta.color : "rgba(255, 255, 255, 0.45)";
            ctx.stroke();
          }

          const logoImg = getBrandLogoImage(meta.companyBrand);
          if (logoImg && logoImg.complete && logoImg.naturalWidth > 0) {
            const logoScale = meta.companyBrand === "gemini" ? 1.38 : 1.3;
            const logoSize = meta.radius * logoScale;
            ctx.drawImage(
              logoImg,
              simNode.x - logoSize / 2,
              simNode.y - logoSize / 2,
              logoSize,
              logoSize,
            );
          } else {
            ctx.beginPath();
            ctx.arc(simNode.x, simNode.y, meta.radius * 0.48, 0, Math.PI * 2);
            ctx.fillStyle = meta.color;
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
  const hasSecondaryFilters =
    searchQuery.trim().length > 0 ||
    effectiveProjectKey !== "all" ||
    orchestratedOnly ||
    !includeForksAndSideChats ||
    includeArchived;
  const hasActiveFilters = hasSecondaryFilters || !activeOnly;

  const resetFilters = () => {
    setSearchQuery("");
    setSelectedProjectKey("all");
    setActiveOnly(true);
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
      case "inProgress":
      case "active":
        return gt`Running`;
      case "starting":
        return gt`Starting`;
      case "preparing":
        return gt`Preparing`;
      case "waiting":
      case "queued":
        return gt`Waiting`;
      case "completed":
        return gt`Completed`;
      case "cancelled":
        return gt`Cancelled`;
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
                    <T>Working agents only</T>
                  </span>
                  <Switch size="sm" checked={activeOnly} onCheckedChange={setActiveOnly} />
                </label>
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
            <span
              className="inline-flex size-4 items-center justify-center rounded-full bg-background"
              style={{ boxShadow: "0 0 0 1.2px #e838f5" }}
            >
              <GeminiIcon className="size-2.5" />
            </span>
            <span>
              <T>Gemini Neon / Pro</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-flex size-4 items-center justify-center rounded-full bg-background"
              style={{ boxShadow: "0 0 0 1.2px #38bdf8" }}
            >
              <GeminiIcon className="size-2.5" />
            </span>
            <span>
              <T>Gemini Hydrogen</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-flex size-4 items-center justify-center rounded-full bg-background"
              style={{ boxShadow: "0 0 0 1.2px #22c55e" }}
            >
              <OpenAI className="size-2.5 text-foreground" />
            </span>
            <span>
              <T>GPT / Codex</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-flex size-4 items-center justify-center rounded-full bg-background"
              style={{ boxShadow: "0 0 0 1.2px #f59e0b" }}
            >
              <ClaudeAI className="size-2.5" />
            </span>
            <span>
              <T>Claude</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-flex size-4 items-center justify-center rounded-full bg-background"
              style={{ boxShadow: "0 0 0 1.2px #2dd4bf" }}
            >
              <NetworkIcon className="size-2.5 text-info" />
            </span>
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
              {renderCompanyBrandIcon(hoveredNode.companyBrand, "size-3.5 shrink-0")}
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
              {activeOnly ? (
                <T>No agents are currently working</T>
              ) : hasSecondaryFilters ? (
                <T>No matching agents in graph</T>
              ) : (
                <T>No agent network yet</T>
              )}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {activeOnly ? (
                <T>
                  Idle, completed, and stopped agents are hidden. Active agents and their subagents
                  will appear here automatically as soon as they start working.
                </T>
              ) : hasSecondaryFilters ? (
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
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {activeOnly ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setActiveOnly(false)}
                >
                  <T>Show all agents</T>
                </Button>
              ) : null}
              {hasSecondaryFilters ? (
                <Button type="button" size="sm" variant="outline" onClick={resetFilters}>
                  <T>Reset filters</T>
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </SidebarInset>
  );
}
