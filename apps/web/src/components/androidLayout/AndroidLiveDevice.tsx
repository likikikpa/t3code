import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BugIcon,
  CircleIcon,
  Columns2Icon,
  CopyIcon,
  CornerDownLeftIcon,
  CrosshairIcon,
  DeleteIcon,
  FileCodeIcon,
  HammerIcon,
  HandIcon,
  ImageIcon,
  LayersIcon,
  MessageSquarePlusIcon,
  MoonIcon,
  PinIcon,
  RefreshCwIcon,
  RotateCwIcon,
  SendHorizontalIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  SquareIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import {
  copyWithToast,
  insertComponentLinkIntoComposer,
  toastAdded,
  toastFailed,
  type ComposerDraftTarget,
} from "./androidLayoutActions";
import {
  fetchAndroidDevices,
  fetchAndroidLogcat,
  fetchAndroidSnapshot,
  resolveAndroidSource,
  runAndroidBuildInstall,
  sendAndroidDeviceAction,
  sendAndroidInput,
  type AndroidBuildInstallResponse,
  type AndroidDeviceActionRequest,
  type AndroidDeviceSummary,
  type AndroidInputRequest,
  type AndroidLogcatResponse,
  type AndroidScreenSnapshot,
  type AndroidSourceMatch,
  type AndroidViewNode,
} from "./androidLayoutApi";
import {
  buildGradleErrorAnnotation,
  buildLiveViewAnnotation,
  buildLogcatCrashAnnotation,
  buildMultiLiveViewAnnotation,
  collectVisibleNodes,
  cropElementImageFromDataUrl,
  cropMultiElementsImageFromDataUrl,
  extractResolveContext,
  filterSystemUiTree,
  findNodeById,
  formatLiveViewAiLink,
  getNodeBreadcrumb,
  hitTestAndroidViewsAll,
} from "./androidLayout.logic";
import { AndroidComponentTree } from "./AndroidComponentTree";
import { AndroidContextMenu, type AndroidContextMenuItem } from "./AndroidContextMenu";
import {
  AttrRow,
  EmptyNotice,
  FlagBadges,
  MatchList,
  SectionCard,
  Segmented,
} from "./AndroidInspectorParts";

export interface AndroidLiveDeviceProps {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly composerDraftTarget: ComposerDraftTarget;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number) => void;
  readonly onAttachFile?: ((readFile: () => Promise<File>) => Promise<void>) | undefined;
}

type InteractionMode = "inspect" | "interact";
type AutoRefresh = "off" | "3s";
type LogcatLevel = "E" | "W" | "I";

interface ContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly items: ReadonlyArray<AndroidContextMenuItem>;
}

interface MatchesState {
  readonly nodeId: string;
  readonly matches: ReadonlyArray<AndroidSourceMatch>;
  readonly loading: boolean;
}

interface DragState {
  readonly startX: number;
  readonly startY: number;
  readonly startedAt: number;
  readonly pointerId: number;
}

interface DragLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

const AUTO_REFRESH_MS = 3000;
const TAP_SLOP_PX = 14;
const POST_INPUT_REFRESH_DELAY_MS = 350;
const MAX_MULTI_SELECT = 8;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deviceLabel(device: AndroidDeviceSummary): string {
  const name = device.model ?? device.device ?? device.product ?? device.serial;
  return device.state === "device" ? `${name} (${device.serial})` : `${name} · ${device.state}`;
}

function nodeLabel(node: AndroidViewNode) {
  return {
    primary: node.shortId ? `${node.shortClass}#${node.shortId}` : node.shortClass,
    secondary: node.text || node.contentDesc || node.hint || undefined,
  };
}

function nodeSearchText(node: AndroidViewNode): string {
  return `${node.shortClass} ${node.className} ${node.resourceId} ${node.text} ${node.contentDesc} ${node.hint}`;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function boxStyle(node: AndroidViewNode, snapshot: AndroidScreenSnapshot) {
  return {
    left: `${(node.bounds.left / snapshot.width) * 100}%`,
    top: `${(node.bounds.top / snapshot.height) * 100}%`,
    width: `${(node.bounds.width / snapshot.width) * 100}%`,
    height: `${(node.bounds.height / snapshot.height) * 100}%`,
  };
}

export function AndroidLiveDevice(props: AndroidLiveDeviceProps) {
  const { environmentId, workspaceRoot, composerDraftTarget, visible, onOpenFile } = props;
  const gt = useGT();

  const [adbAvailable, setAdbAvailable] = useState<boolean | null>(null);
  const [devices, setDevices] = useState<ReadonlyArray<AndroidDeviceSummary>>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [serial, setSerial] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<AndroidScreenSnapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<InteractionMode>("inspect");
  const [autoRefresh, setAutoRefresh] = useState<AutoRefresh>("off");
  const [showControls, setShowControls] = useState(false);
  const [showBounds, setShowBounds] = useState(false);
  const [hideSystemUi, setHideSystemUi] = useState(true);
  const [multiPickMode, setMultiPickMode] = useState(false);

  const [hoverStack, setHoverStack] = useState<ReadonlyArray<AndroidViewNode>>([]);
  const [hoverLayerIndex, setHoverLayerIndex] = useState(0);
  const [treeHoveredId, setTreeHoveredId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlyArray<string>>([]);
  const [matchesState, setMatchesState] = useState<MatchesState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dragLine, setDragLine] = useState<DragLine | null>(null);

  const [inputText, setInputText] = useState("");
  const [deviceActionBusy, setDeviceActionBusy] = useState(false);

  const [beforeScreenshot, setBeforeScreenshot] = useState<string | null>(null);
  const [compareActive, setCompareActive] = useState(false);
  const [comparePercent, setComparePercent] = useState(50);

  const [building, setBuilding] = useState(false);
  const [buildResult, setBuildResult] = useState<AndroidBuildInstallResponse | null>(null);

  const [logcatLevel, setLogcatLevel] = useState<LogcatLevel>("E");
  const [logcat, setLogcat] = useState<AndroidLogcatResponse | null>(null);
  const [logcatLoading, setLogcatLoading] = useState(false);
  const [logcatError, setLogcatError] = useState<string | null>(null);

  const screenRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const requestIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const initialLoadRef = useRef(false);
  const hierarchyStaleRef = useRef(false);
  const matchCacheRef = useRef(new Map<string, Promise<ReadonlyArray<AndroidSourceMatch>>>());

  const rawRoot = snapshot?.root ?? null;
  const displayRoot = hideSystemUi
    ? filterSystemUiTree(rawRoot, snapshot?.focusedPackage ?? null)
    : rawRoot;
  const primarySelectedId = selectedIds.at(-1) ?? null;
  const selectedNodes = selectedIds
    .map((id) => findNodeById(rawRoot, id))
    .filter((node): node is AndroidViewNode => node !== null);
  const selectedNode = primarySelectedId !== null ? findNodeById(rawRoot, primarySelectedId) : null;
  const hoveredFromScreen =
    hoverStack.length > 0 ? (hoverStack[hoverLayerIndex % hoverStack.length] ?? null) : null;
  const hoveredNode =
    treeHoveredId !== null ? findNodeById(rawRoot, treeHoveredId) : hoveredFromScreen;
  const hoveredId = hoveredNode?.id ?? null;
  const activeMatches =
    selectedNode !== null && matchesState?.nodeId === selectedNode.id ? matchesState : null;
  const allVisibleNodes = showBounds ? collectVisibleNodes(displayRoot) : [];

  const refreshSnapshot = async (
    targetSerial: string | null,
    silent: boolean,
    options?: { readonly includeHierarchy?: boolean },
  ) => {
    if (targetSerial === null) return;
    if (silent && inFlightRef.current) return;
    const includeHierarchy = options?.includeHierarchy ?? true;
    const requestId = ++requestIdRef.current;
    inFlightRef.current = true;
    if (!silent) setSnapshotLoading(true);
    const result = await fetchAndroidSnapshot(environmentId, targetSerial, { includeHierarchy });
    if (requestId !== requestIdRef.current) return;
    inFlightRef.current = false;
    setSnapshotLoading(false);
    if (result.ok) {
      hierarchyStaleRef.current = !includeHierarchy;
      setSnapshot((previous) => {
        if (!includeHierarchy && previous !== null && previous.serial === result.data.serial) {
          return {
            ...result.data,
            root: previous.root,
            nodeCount: previous.nodeCount,
            hierarchyError: previous.hierarchyError,
          };
        }
        return result.data;
      });
      setError(null);
    } else {
      setError(result.error);
    }
  };

  const loadDevices = async () => {
    setDevicesLoading(true);
    const result = await fetchAndroidDevices(environmentId);
    setDevicesLoading(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setAdbAvailable(result.data.adbAvailable);
    setDevices(result.data.devices);
    const stillPresent = result.data.devices.find((device) => device.serial === serial);
    const chosen =
      stillPresent?.serial ??
      result.data.devices.find((device) => device.state === "device")?.serial ??
      null;
    if (chosen !== serial) {
      setSerial(chosen);
      setSnapshot(null);
      setSelectedIds([]);
      setHoverStack([]);
      setTreeHoveredId(null);
      setBeforeScreenshot(null);
      setCompareActive(false);
    }
    if (chosen !== null) {
      await refreshSnapshot(chosen, false, { includeHierarchy: mode === "inspect" });
    } else {
      setError(null);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- kicks off the first device load once when the tab becomes visible.
  useEffect(() => {
    if (!visible || initialLoadRef.current) return;
    initialLoadRef.current = true;
    void loadDevices();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the loader closes over stable ids and must not re-run on identity changes.
  }, [visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interval timer that polls the device while auto-refresh is on.
  useEffect(() => {
    if (!visible || autoRefresh === "off" || serial === null) return;
    const timer = setInterval(() => {
      void refreshSnapshot(serial, true, { includeHierarchy: mode === "inspect" });
    }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the loader closes over stable ids and must not re-run on identity changes.
  }, [visible, autoRefresh, serial, mode]);

  const changeSerial = (next: string) => {
    setSerial(next);
    setSnapshot(null);
    setSelectedIds([]);
    setHoverStack([]);
    setTreeHoveredId(null);
    setMatchesState(null);
    setBeforeScreenshot(null);
    setCompareActive(false);
    setLogcat(null);
    setError(null);
    void refreshSnapshot(next, false, { includeHierarchy: mode === "inspect" });
  };

  const resolveMatches = (
    node: AndroidViewNode,
    sourceSnapshot?: AndroidScreenSnapshot | null,
  ): Promise<ReadonlyArray<AndroidSourceMatch>> => {
    if (!workspaceRoot) return Promise.resolve([]);
    const activeSnap = sourceSnapshot ?? snapshot;
    const activity = activeSnap?.focusedActivity ?? undefined;
    const context = extractResolveContext(activeSnap?.root ?? null, node);
    const key = [
      workspaceRoot,
      node.resourceId,
      node.text,
      node.contentDesc,
      node.hint,
      node.className,
      activity ?? "",
      context.inCompose ? "1" : "0",
      context.ancestorIds.join(","),
      context.descendantTexts.slice(0, 6).join("|"),
      context.nearbyTexts.slice(0, 4).join("|"),
      context.siblingTexts.slice(0, 6).join("|"),
    ].join("\u0000");
    const cached = matchCacheRef.current.get(key);
    if (cached) return cached;
    const request = resolveAndroidSource(environmentId, {
      cwd: workspaceRoot,
      ...(node.resourceId ? { resourceId: node.resourceId } : {}),
      ...(node.text ? { text: node.text } : {}),
      ...(node.contentDesc ? { contentDesc: node.contentDesc } : {}),
      ...(node.hint ? { hint: node.hint } : {}),
      ...(node.className ? { className: node.className } : {}),
      ...(node.packageName ? { packageName: node.packageName } : {}),
      ...(activity ? { activityName: activity } : {}),
      ...(context.ancestorIds.length > 0 ? { ancestorIds: context.ancestorIds } : {}),
      ...(context.descendantTexts.length > 0 ? { descendantTexts: context.descendantTexts } : {}),
      ...(context.nearbyTexts.length > 0 ? { nearbyTexts: context.nearbyTexts } : {}),
      ...(context.siblingTexts.length > 0 ? { siblingTexts: context.siblingTexts } : {}),
      ...(context.inCompose ? { inCompose: true } : {}),
    }).then((result): ReadonlyArray<AndroidSourceMatch> => {
      if (result.ok) return result.data.matches;
      matchCacheRef.current.delete(key);
      return [];
    });
    matchCacheRef.current.set(key, request);
    return request;
  };

  const selectNode = (node: AndroidViewNode, additive = false) => {
    setSelectedIds((previous) => {
      if (!additive) return [node.id];
      if (previous.includes(node.id)) {
        return previous.filter((id) => id !== node.id);
      }
      return [...previous.slice(-(MAX_MULTI_SELECT - 1)), node.id];
    });
    setMatchesState({ nodeId: node.id, matches: [], loading: true });
    void resolveMatches(node).then((matches) => {
      setMatchesState((previous) =>
        previous?.nodeId === node.id ? { nodeId: node.id, matches, loading: false } : previous,
      );
    });
  };

  const buildLink = async (node: AndroidViewNode, source: AndroidScreenSnapshot) => {
    const matches = await resolveMatches(node, source);
    return {
      matches,
      text: formatLiveViewAiLink({
        node,
        breadcrumb: getNodeBreadcrumb(source.root, node.id),
        matches,
        focusedActivity: source.focusedActivity,
      }),
    };
  };

  const addLinkToPrompt = async (
    node: AndroidViewNode,
    source: AndroidScreenSnapshot,
    withScreenshot: boolean,
  ) => {
    const matches = await resolveMatches(node, source);
    const cropped = withScreenshot
      ? await cropElementImageFromDataUrl(
          source.screenshotDataUrl,
          node.bounds,
          source.width,
          source.height,
          `${node.shortId || node.shortClass}-element.png`,
        )
      : null;
    const annotation = buildLiveViewAnnotation({
      node,
      breadcrumb: getNodeBreadcrumb(source.root, node.id),
      matches,
      focusedActivity: source.focusedActivity,
      screenshot: cropped,
    });
    const { screenshotAttached } = await insertComponentLinkIntoComposer(
      composerDraftTarget,
      annotation,
      cropped,
    );
    if (withScreenshot) {
      if (cropped && screenshotAttached) toastAdded(gt`Link and screenshot added to prompt`);
      else toastFailed(gt`Link added, but the screenshot could not be attached`);
      return;
    }
    toastAdded(gt`Link added to prompt`);
  };

  const addMultiLinksToPrompt = async (
    nodes: ReadonlyArray<AndroidViewNode>,
    source: AndroidScreenSnapshot,
    withScreenshot: boolean,
  ) => {
    if (nodes.length === 0) return;
    if (nodes.length === 1 && nodes[0]) {
      await addLinkToPrompt(nodes[0], source, withScreenshot);
      return;
    }
    const items = await Promise.all(
      nodes.map(async (node) => ({
        node,
        breadcrumb: getNodeBreadcrumb(source.root, node.id),
        matches: await resolveMatches(node, source),
      })),
    );
    const cropped = withScreenshot
      ? await cropMultiElementsImageFromDataUrl(
          source.screenshotDataUrl,
          nodes.map((node) => node.bounds),
          source.width,
          source.height,
          `android-${nodes.length}-elements.png`,
        )
      : null;
    const annotation = buildMultiLiveViewAnnotation({
      items,
      focusedActivity: source.focusedActivity,
      screenshot: cropped,
    });
    const { screenshotAttached } = await insertComponentLinkIntoComposer(
      composerDraftTarget,
      annotation,
      cropped,
    );
    if (withScreenshot) {
      if (cropped && screenshotAttached) toastAdded(gt`Components and screenshot added to prompt`);
      else toastFailed(gt`Components added, but the screenshot could not be attached`);
      return;
    }
    toastAdded(gt`Components added to prompt`);
  };

  const openContextMenu = (node: AndroidViewNode, event: { clientX: number; clientY: number }) => {
    if (snapshot === null) return;
    if (!selectedIds.includes(node.id)) selectNode(node, false);
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      items: buildContextMenuItems(node, snapshot),
    });
  };

  const buildContextMenuItems = (
    node: AndroidViewNode,
    source: AndroidScreenSnapshot,
  ): ReadonlyArray<AndroidContextMenuItem> => {
    const items: AndroidContextMenuItem[] = [
      {
        key: "link",
        label: gt`Add link to AI prompt`,
        icon: <MessageSquarePlusIcon />,
        onSelect: () => void addLinkToPrompt(node, source, false),
      },
      {
        key: "link-shot",
        label: gt`Add link + element screenshot to AI`,
        icon: <ImageIcon />,
        onSelect: () => void addLinkToPrompt(node, source, true),
      },
    ];
    if (selectedNodes.length > 1) {
      items.push({
        key: "multi-shot",
        label: gt`Add ${{ count: selectedNodes.length }} selected + screenshot`,
        icon: <LayersIcon />,
        onSelect: () => void addMultiLinksToPrompt(selectedNodes, source, true),
      });
    }
    items.push(
      {
        key: "open",
        label: gt`Open source file`,
        icon: <FileCodeIcon />,
        onSelect: () => {
          void resolveMatches(node, source).then((matches) => {
            const top = matches[0];
            if (top) onOpenFile(top.relativePath, top.startLine);
            else toastFailed(gt`No source file found for this element`);
          });
        },
      },
      {
        key: "copy",
        label: gt`Copy code link`,
        icon: <CopyIcon />,
        onSelect: () => {
          void buildLink(node, source).then(({ text }) =>
            copyWithToast(text, gt`Code link copied`, gt`Could not copy to clipboard`),
          );
        },
      },
    );
    return items;
  };

  const sendInput = async (input: Omit<AndroidInputRequest, "serial">) => {
    if (serial === null) return;
    const result = await sendAndroidInput(environmentId, { serial, ...input });
    if (!result.ok) {
      toastFailed(gt`Device input failed`, result.error);
      return;
    }
    await wait(POST_INPUT_REFRESH_DELAY_MS);
    await refreshSnapshot(serial, false, { includeHierarchy: mode === "inspect" });
  };

  const sendDeviceAction = async (action: Omit<AndroidDeviceActionRequest, "serial">) => {
    if (serial === null) return;
    setDeviceActionBusy(true);
    const result = await sendAndroidDeviceAction(environmentId, { serial, ...action });
    setDeviceActionBusy(false);
    if (!result.ok) {
      toastFailed(gt`Device action failed`, result.error);
      return;
    }
    await wait(POST_INPUT_REFRESH_DELAY_MS);
    await refreshSnapshot(serial, false, { includeHierarchy: mode === "inspect" });
  };

  const runBuildInstall = async () => {
    if (!workspaceRoot || serial === null) return;
    if (snapshot?.screenshotDataUrl) {
      setBeforeScreenshot(snapshot.screenshotDataUrl);
      setCompareActive(false);
    }
    setBuilding(true);
    setBuildResult(null);
    const result = await runAndroidBuildInstall(environmentId, {
      cwd: workspaceRoot,
      serial,
      ...(snapshot?.focusedPackage ? { packageName: snapshot.focusedPackage } : {}),
    });
    setBuilding(false);
    if (!result.ok) {
      toastFailed(gt`Build & Install failed`, result.error);
      return;
    }
    setBuildResult(result.data);
    if (result.data.ok) {
      toastAdded(
        gt`Installed (${{ seconds: (result.data.durationMs / 1000).toFixed(1) }}s)`,
        result.data.launched ? gt`App relaunched` : undefined,
      );
      await wait(800);
      await refreshSnapshot(serial, false, { includeHierarchy: true });
    } else {
      toastFailed(gt`Gradle build failed (exit ${{ code: result.data.exitCode }})`);
    }
  };

  const loadLogcat = async (nextLevel = logcatLevel) => {
    if (serial === null) return;
    setLogcatLoading(true);
    const result = await fetchAndroidLogcat(environmentId, {
      serial,
      ...(snapshot?.focusedPackage ? { packageName: snapshot.focusedPackage } : {}),
      level: nextLevel,
      limit: 80,
    });
    setLogcatLoading(false);
    if (result.ok) {
      setLogcat(result.data);
      setLogcatError(null);
    } else {
      setLogcatError(result.error);
    }
  };

  const toDevicePoint = (event: { clientX: number; clientY: number }) => {
    const element = screenRef.current;
    if (element === null || snapshot === null) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: clampValue(
        ((event.clientX - rect.left) / rect.width) * snapshot.width,
        0,
        snapshot.width - 1,
      ),
      y: clampValue(
        ((event.clientY - rect.top) / rect.height) * snapshot.height,
        0,
        snapshot.height - 1,
      ),
    };
  };

  const onScreenPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const point = toDevicePoint(event);
    if (point === null) return;
    const drag = dragRef.current;
    if (mode === "interact") {
      if (drag !== null) {
        setDragLine({ x1: drag.startX, y1: drag.startY, x2: point.x, y2: point.y });
      }
      return;
    }
    if (compareActive) return;
    setTreeHoveredId(null);
    const nextStack = hitTestAndroidViewsAll(displayRoot, point.x, point.y);
    setHoverStack((previous) => {
      const sameTop = previous[0]?.id === nextStack[0]?.id && previous.length === nextStack.length;
      if (!sameTop) setHoverLayerIndex(0);
      return nextStack;
    });
  };

  const onScreenWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (mode !== "inspect" || compareActive || hoverStack.length <= 1) return;
    event.preventDefault();
    const delta = event.deltaY > 0 ? 1 : -1;
    setHoverLayerIndex((current) => (current + delta + hoverStack.length) % hoverStack.length);
  };

  const onScreenPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || mode !== "interact" || compareActive) return;
    const point = toDevicePoint(event);
    if (point === null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: point.x,
      startY: point.y,
      startedAt: event.timeStamp,
      pointerId: event.pointerId,
    };
  };

  const onScreenPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || compareActive) return;
    const point = toDevicePoint(event);
    if (point === null) return;
    if (mode === "inspect") {
      const stack = hitTestAndroidViewsAll(displayRoot, point.x, point.y);
      const picked =
        hoverStack.length > 0 && stack[0]?.id === hoverStack[0]?.id
          ? (hoverStack[hoverLayerIndex % hoverStack.length] ?? stack[0] ?? null)
          : (stack[0] ?? null);
      if (picked !== null) selectNode(picked, event.shiftKey || multiPickMode);
      return;
    }
    const drag = dragRef.current;
    dragRef.current = null;
    setDragLine(null);
    if (drag === null) return;
    const distance = Math.hypot(point.x - drag.startX, point.y - drag.startY);
    if (distance < TAP_SLOP_PX) {
      void sendInput({ action: "tap", x: Math.round(drag.startX), y: Math.round(drag.startY) });
    } else {
      void sendInput({
        action: "swipe",
        x: Math.round(drag.startX),
        y: Math.round(drag.startY),
        x2: Math.round(point.x),
        y2: Math.round(point.y),
        durationMs: clampValue(Math.round(event.timeStamp - drag.startedAt), 120, 1500),
      });
    }
  };

  const onScreenPointerCancel = () => {
    dragRef.current = null;
    setDragLine(null);
  };

  const onScreenContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const point = toDevicePoint(event);
    if (point === null) return;
    dragRef.current = null;
    setDragLine(null);
    const stack = hitTestAndroidViewsAll(displayRoot, point.x, point.y);
    const picked =
      hoverStack.length > 0 && stack[0]?.id === hoverStack[0]?.id
        ? (hoverStack[hoverLayerIndex % hoverStack.length] ?? stack[0] ?? null)
        : (stack[0] ?? null);
    if (picked !== null) openContextMenu(picked, event);
  };

  const canUseDevice = serial !== null && snapshot !== null;
  const aspectRatio = snapshot ? snapshot.width / snapshot.height : 9 / 19.5;
  const activeLayerNumber = hoverStack.length > 0 ? (hoverLayerIndex % hoverStack.length) + 1 : 0;

  const toolbar = (
    <div className="flex flex-col border-b border-border">
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5">
        <select
          aria-label={gt`Device`}
          className="h-7 min-w-0 max-w-[14rem] flex-1 rounded-md border border-input bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
          value={serial ?? ""}
          disabled={devices.length === 0}
          onChange={(event) => changeSerial(event.target.value)}
        >
          {devices.length === 0 ? <option value="">{gt`No devices`}</option> : null}
          {devices.map((device) => (
            <option key={device.serial} value={device.serial} disabled={device.state !== "device"}>
              {deviceLabel(device)}
            </option>
          ))}
        </select>
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`Refresh devices and screen`}
          disabled={devicesLoading || snapshotLoading}
          onClick={() => void loadDevices()}
        >
          {devicesLoading || snapshotLoading ? <Spinner /> : <RefreshCwIcon />}
          <T>Refresh</T>
        </Button>
        <Segmented
          ariaLabel={gt`Auto refresh`}
          value={autoRefresh}
          onChange={setAutoRefresh}
          options={[
            { value: "off", label: gt`Off` },
            { value: "3s", label: gt`3s` },
          ]}
        />
        <Segmented
          ariaLabel={gt`Screen interaction mode`}
          value={mode}
          onChange={(next) => {
            setMode(next);
            setHoverStack([]);
            setTreeHoveredId(null);
            dragRef.current = null;
            setDragLine(null);
            if (next === "inspect" && hierarchyStaleRef.current && serial !== null) {
              void refreshSnapshot(serial, false, { includeHierarchy: true });
            }
          }}
          options={[
            { value: "inspect", label: gt`Inspect`, icon: <CrosshairIcon /> },
            { value: "interact", label: gt`Interact`, icon: <HandIcon /> },
          ]}
        />
        <div className="flex items-center gap-0.5">
          <Button
            size="icon-xs"
            variant="outline"
            aria-label={gt`Back`}
            disabled={!canUseDevice}
            onClick={() => void sendInput({ action: "key", keycode: 4 })}
          >
            <ArrowLeftIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="outline"
            aria-label={gt`Home`}
            disabled={!canUseDevice}
            onClick={() => void sendInput({ action: "key", keycode: 3 })}
          >
            <CircleIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="outline"
            aria-label={gt`Recents`}
            disabled={!canUseDevice}
            onClick={() => void sendInput({ action: "key", keycode: 187 })}
          >
            <SquareIcon />
          </Button>
        </div>
        <Button
          size="xs"
          variant={showBounds ? "default" : "outline"}
          aria-pressed={showBounds}
          disabled={!canUseDevice}
          onClick={() => setShowBounds((value) => !value)}
        >
          <LayersIcon />
          <T>Bounds</T>
        </Button>
        <Button
          size="xs"
          variant={multiPickMode ? "default" : "outline"}
          aria-pressed={multiPickMode}
          disabled={!canUseDevice || mode !== "inspect"}
          onClick={() => setMultiPickMode((value) => !value)}
        >
          <T>Multi-pick</T>
        </Button>
        <Button
          size="icon-xs"
          variant={showControls ? "default" : "outline"}
          aria-label={gt`Device settings`}
          aria-pressed={showControls}
          disabled={!canUseDevice}
          onClick={() => setShowControls((value) => !value)}
        >
          <SlidersHorizontalIcon />
        </Button>
        {workspaceRoot ? (
          <Button
            size="xs"
            variant="outline"
            disabled={!serial || building}
            onClick={() => void runBuildInstall()}
          >
            {building ? <Spinner /> : <HammerIcon />}
            <T>Build & Install</T>
          </Button>
        ) : null}
      </div>
      {showControls && canUseDevice ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 bg-muted/30 px-2 py-1.5 text-xs">
          <span className="text-3xs font-medium text-muted-foreground uppercase">
            <T>Theme</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={deviceActionBusy}
            onClick={() => void sendDeviceAction({ action: "light-mode" })}
          >
            <SunIcon />
            <T>Light</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={deviceActionBusy}
            onClick={() => void sendDeviceAction({ action: "dark-mode" })}
          >
            <MoonIcon />
            <T>Dark</T>
          </Button>
          <span className="ml-1 text-3xs font-medium text-muted-foreground uppercase">
            <T>Font</T>
          </span>
          {[0.85, 1, 1.15, 1.3].map((scale) => (
            <Button
              key={scale}
              size="xs"
              variant="outline"
              disabled={deviceActionBusy}
              onClick={() => void sendDeviceAction({ action: "font-scale", value: scale })}
            >
              {scale}×
            </Button>
          ))}
          <span className="ml-1 text-3xs font-medium text-muted-foreground uppercase">
            <T>Rotate</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={deviceActionBusy}
            onClick={() => void sendDeviceAction({ action: "rotate-portrait" })}
          >
            <T>Portrait</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={deviceActionBusy}
            onClick={() => void sendDeviceAction({ action: "rotate-landscape" })}
          >
            <RotateCwIcon />
            <T>Landscape</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={deviceActionBusy}
            onClick={() => void sendDeviceAction({ action: "rotate-auto" })}
          >
            <T>Auto</T>
          </Button>
          {snapshot?.focusedPackage ? (
            <Button
              size="xs"
              variant="outline"
              disabled={deviceActionBusy}
              onClick={() => {
                const pkg = snapshot.focusedPackage;
                if (!pkg) return;
                void sendDeviceAction({
                  action: "relaunch",
                  packageName: pkg,
                });
              }}
            >
              <T>Relaunch app</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (adbAvailable === false) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {toolbar}
        <EmptyNotice
          icon={<SmartphoneIcon />}
          title={gt`ADB was not found`}
          description={gt`Install Android platform-tools and make sure adb is on the server's PATH, then refresh.`}
        />
      </div>
    );
  }

  const screen =
    snapshot === null ? (
      <div className="flex aspect-[9/16] w-full max-w-xs items-center justify-center rounded-xl border border-dashed border-border text-xs text-muted-foreground">
        {devicesLoading || snapshotLoading ? (
          <span className="flex items-center gap-1.5">
            <Spinner size="sm" /> <T>Capturing screen…</T>
          </span>
        ) : devices.length === 0 && adbAvailable !== null ? (
          gt`Connect a device or start an emulator`
        ) : (
          gt`No screenshot yet`
        )}
      </div>
    ) : (
      <div className="flex flex-col gap-1.5">
        <div
          ref={screenRef}
          role="img"
          aria-label={gt`Live device screen`}
          className={cn(
            "relative mx-auto touch-none select-none overflow-hidden rounded-xl border border-border bg-muted shadow-sm",
            compareActive
              ? "cursor-ew-resize"
              : mode === "interact"
                ? "cursor-pointer"
                : "cursor-crosshair",
          )}
          style={{ aspectRatio, width: `min(100%, ${aspectRatio * 70}vh)` }}
          onPointerMove={onScreenPointerMove}
          onPointerDown={onScreenPointerDown}
          onPointerUp={onScreenPointerUp}
          onPointerCancel={onScreenPointerCancel}
          onWheel={onScreenWheel}
          onPointerLeave={() => {
            if (mode === "inspect") setHoverStack([]);
          }}
          onContextMenu={onScreenContextMenu}
        >
          <img
            src={snapshot.screenshotDataUrl}
            alt=""
            draggable={false}
            className="pointer-events-none absolute inset-0 size-full object-fill"
          />
          {compareActive && beforeScreenshot !== null ? (
            <>
              <img
                src={beforeScreenshot}
                alt=""
                draggable={false}
                className="pointer-events-none absolute inset-0 size-full object-fill"
                style={{ clipPath: `inset(0 ${100 - comparePercent}% 0 0)` }}
              />
              <div
                className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-primary shadow-sm"
                style={{ left: `${comparePercent}%` }}
              />
              <span className="pointer-events-none absolute top-1.5 left-1.5 z-20 rounded bg-background/85 px-1.5 py-0.5 text-3xs font-medium text-foreground">
                <T>Before</T>
              </span>
              <span className="pointer-events-none absolute top-1.5 right-1.5 z-20 rounded bg-background/85 px-1.5 py-0.5 text-3xs font-medium text-foreground">
                <T>After</T>
              </span>
            </>
          ) : (
            <>
              {showBounds
                ? allVisibleNodes.map((node) => (
                    <div
                      key={node.id}
                      className="pointer-events-none absolute border border-info/35"
                      style={boxStyle(node, snapshot)}
                    />
                  ))
                : null}
              {selectedNodes.map((node, index) => (
                <div
                  key={node.id}
                  className="pointer-events-none absolute border-2 border-info bg-info/10"
                  style={boxStyle(node, snapshot)}
                >
                  {selectedNodes.length > 1 ? (
                    <span className="absolute -top-2 -left-2 flex size-4 items-center justify-center rounded-full bg-primary text-3xs font-bold text-primary-foreground shadow-xs">
                      {index + 1}
                    </span>
                  ) : null}
                </div>
              ))}
              {mode === "inspect" && hoveredNode !== null ? (
                <>
                  <div
                    className="pointer-events-none absolute border border-info bg-info/20"
                    style={boxStyle(hoveredNode, snapshot)}
                  />
                  <div
                    className="pointer-events-none absolute z-10 max-w-full"
                    style={{
                      left: `${clampValue((hoveredNode.bounds.left / snapshot.width) * 100, 0, 70)}%`,
                      top: `${(hoveredNode.bounds.top / snapshot.height) * 100}%`,
                      transform:
                        hoveredNode.bounds.top / snapshot.height < 0.04
                          ? undefined
                          : "translateY(-100%)",
                    }}
                  >
                    <span className="inline-block max-w-full truncate whitespace-nowrap rounded-sm bg-primary px-1 text-3xs leading-4 text-primary-foreground shadow-sm">
                      {hoveredNode.shortClass}
                      {hoveredNode.shortId ? ` #${hoveredNode.shortId}` : ""} ·{" "}
                      {hoveredNode.bounds.width}×{hoveredNode.bounds.height}
                      {hoverStack.length > 1 ? ` · ${activeLayerNumber}/${hoverStack.length}` : ""}
                    </span>
                  </div>
                </>
              ) : null}
              {dragLine !== null ? (
                <svg
                  className="pointer-events-none absolute inset-0 size-full text-primary"
                  viewBox={`0 0 ${snapshot.width} ${snapshot.height}`}
                  preserveAspectRatio="none"
                  aria-hidden
                >
                  <line
                    x1={dragLine.x1}
                    y1={dragLine.y1}
                    x2={dragLine.x2}
                    y2={dragLine.y2}
                    stroke="currentColor"
                    strokeWidth={Math.max(6, snapshot.width / 120)}
                    strokeLinecap="round"
                  />
                </svg>
              ) : null}
            </>
          )}
          {snapshotLoading ? (
            <div className="pointer-events-none absolute top-1.5 right-1.5 z-30 rounded-full bg-background/80 p-1">
              <Spinner size="xs" />
            </div>
          ) : null}
        </div>
        {compareActive && beforeScreenshot !== null ? (
          <div className="mx-auto flex w-full max-w-xs items-center gap-2 px-1">
            <span className="text-3xs text-muted-foreground">
              <T>Before</T>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={comparePercent}
              aria-label={gt`Before and after split position`}
              className="flex-1 accent-primary"
              onChange={(event) => setComparePercent(Number(event.target.value))}
            />
            <span className="text-3xs text-muted-foreground">
              <T>After</T>
            </span>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-1">
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setBeforeScreenshot(snapshot.screenshotDataUrl);
              setCompareActive(false);
              toastAdded(gt`Pinned current screen as Before`);
            }}
          >
            <PinIcon />
            <T>Pin Before</T>
          </Button>
          {beforeScreenshot !== null ? (
            <>
              <Button
                size="xs"
                variant={compareActive ? "default" : "outline"}
                onClick={() => setCompareActive((value) => !value)}
              >
                <Columns2Icon />
                <T>Compare</T>
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Clear pinned screenshot`}
                onClick={() => {
                  setBeforeScreenshot(null);
                  setCompareActive(false);
                }}
              >
                <XIcon />
              </Button>
            </>
          ) : null}
        </div>
        {mode === "interact" ? (
          <form
            className="mx-auto flex w-full max-w-xs items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              const trimmed = inputText;
              if (!trimmed) return;
              setInputText("");
              void sendInput({ action: "text", text: trimmed });
            }}
          >
            <Input
              size="compact"
              className="min-w-0 flex-1"
              placeholder={gt`Type text into device…`}
              aria-label={gt`Send text to device`}
              value={inputText}
              onChange={(event) => setInputText(event.target.value)}
            />
            <Button
              type="submit"
              size="icon-xs"
              variant="outline"
              aria-label={gt`Send text`}
              disabled={!inputText}
            >
              <SendHorizontalIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label={gt`Send Enter key`}
              onClick={() => void sendInput({ action: "key", keycode: 66 })}
            >
              <CornerDownLeftIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label={gt`Send Backspace key`}
              onClick={() => void sendInput({ action: "key", keycode: 67 })}
            >
              <DeleteIcon />
            </Button>
          </form>
        ) : null}
        <p className="text-center text-3xs text-muted-foreground">
          {snapshot.width}×{snapshot.height}
          {snapshot.focusedActivity ? ` · ${snapshot.focusedActivity}` : ""} ·{" "}
          {gt`${{ count: snapshot.nodeCount }} views`}
        </p>
      </div>
    );

  const inspector = (
    <div className="flex min-w-0 flex-col gap-2">
      {buildResult !== null && !buildResult.ok ? (
        <SectionCard
          title={gt`Gradle Build Failed (${{ task: buildResult.task }})`}
          trailing={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Dismiss build output`}
              onClick={() => setBuildResult(null)}
            >
              <XIcon />
            </Button>
          }
        >
          <div className="flex flex-col gap-1.5">
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-muted/60 p-2 font-mono text-3xs text-destructive">
              {buildResult.outputTail ||
                gt`Build exited with code ${{ code: buildResult.exitCode }}`}
            </pre>
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void insertComponentLinkIntoComposer(
                    composerDraftTarget,
                    buildGradleErrorAnnotation({
                      task: buildResult.task,
                      exitCode: buildResult.exitCode,
                      outputTail: buildResult.outputTail,
                    }),
                  ).then(() => toastAdded(gt`Build error added to prompt`));
                }}
              >
                <MessageSquarePlusIcon />
                <T>Add build error to AI</T>
              </Button>
            </div>
          </div>
        </SectionCard>
      ) : null}
      <SectionCard
        title={gt`Component Tree`}
        collapsible
        defaultOpen
        trailing={
          <Button
            size="xs"
            variant={hideSystemUi ? "secondary" : "ghost"}
            aria-pressed={hideSystemUi}
            onClick={() => setHideSystemUi((value) => !value)}
          >
            {hideSystemUi ? <T>App only</T> : <T>All views</T>}
          </Button>
        }
      >
        <AndroidComponentTree
          className="h-56"
          root={displayRoot}
          selectedId={primarySelectedId}
          hoveredId={hoveredId}
          getLabel={nodeLabel}
          getSearchText={nodeSearchText}
          onSelect={(node) => selectNode(node, multiPickMode)}
          onHover={(id) => {
            setTreeHoveredId(id);
            if (id === null) setHoverStack([]);
          }}
          onContextMenu={(node, event) => openContextMenu(node, event)}
          emptyLabel={
            snapshot?.hierarchyError
              ? gt`Hierarchy unavailable: ${{ error: snapshot.hierarchyError }}`
              : gt`No hierarchy available`
          }
        />
      </SectionCard>
      {selectedNodes.length > 1 && snapshot !== null ? (
        <SectionCard
          title={gt`Selected Components (${{ count: selectedNodes.length }})`}
          trailing={
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setSelectedIds(primarySelectedId ? [primarySelectedId] : [])}
            >
              <T>Clear</T>
            </Button>
          }
        >
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap gap-1">
              {selectedNodes.map((node, index) => (
                <Badge key={node.id} size="sm" variant="info">
                  #{index + 1} {node.shortClass}
                  {node.shortId ? `#${node.shortId}` : ""}
                </Badge>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="outline"
                onClick={() => void addMultiLinksToPrompt(selectedNodes, snapshot, false)}
              >
                <MessageSquarePlusIcon />
                {gt`Add ${{ count: selectedNodes.length }} components to AI`}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void addMultiLinksToPrompt(selectedNodes, snapshot, true)}
              >
                <ImageIcon />
                <T>+ Combined screenshot</T>
              </Button>
            </div>
          </div>
        </SectionCard>
      ) : null}
      <SectionCard title={gt`Attributes & Resolved Code`}>
        {selectedNode === null ? (
          <p className="text-xs text-muted-foreground">
            {mode === "inspect"
              ? gt`Click an element to inspect, Shift+Click to multi-select, scroll wheel to cycle overlaps, right-click for AI actions.`
              : gt`Select an element from the tree, or switch to Inspect mode.`}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <dl>
              <AttrRow name="resource-id" value={selectedNode.resourceId} />
              <AttrRow name="class" value={selectedNode.className} />
              <AttrRow name="text" value={selectedNode.text} mono={false} />
              <AttrRow name="content-desc" value={selectedNode.contentDesc} mono={false} />
              <AttrRow name="hint" value={selectedNode.hint} mono={false} />
              <AttrRow name="package" value={selectedNode.packageName} />
              <AttrRow
                name="bounds"
                value={`[${selectedNode.bounds.left},${selectedNode.bounds.top}][${selectedNode.bounds.right},${selectedNode.bounds.bottom}] · ${selectedNode.bounds.width}×${selectedNode.bounds.height}px`}
              />
            </dl>
            <FlagBadges
              flags={[
                { label: "clickable", on: selectedNode.clickable },
                { label: "enabled", on: selectedNode.enabled },
                { label: "focusable", on: selectedNode.focusable },
                { label: "focused", on: selectedNode.focused },
                { label: "scrollable", on: selectedNode.scrollable },
                { label: "selected", on: selectedNode.selected },
                { label: "checkable", on: selectedNode.checkable },
                { label: "checked", on: selectedNode.checked },
              ]}
            />
            {snapshot !== null ? (
              <div className="flex flex-wrap gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void addLinkToPrompt(selectedNode, snapshot, false)}
                >
                  <MessageSquarePlusIcon />
                  <T>Add to AI prompt</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void addLinkToPrompt(selectedNode, snapshot, true)}
                >
                  <ImageIcon />
                  <T>+ Screenshot</T>
                </Button>
              </div>
            ) : null}
            <div className="flex flex-col gap-1">
              <h4 className="text-2xs font-semibold text-muted-foreground uppercase">
                <T>Resolved code</T>
              </h4>
              <MatchList
                matches={activeMatches?.matches ?? []}
                loading={activeMatches?.loading ?? false}
                hasWorkspace={Boolean(workspaceRoot)}
                onOpen={(match) => onOpenFile(match.relativePath, match.startLine)}
              />
            </div>
          </div>
        )}
      </SectionCard>
      <SectionCard
        title={gt`Logcat & Crashes`}
        collapsible
        defaultOpen={false}
        trailing={
          <div className="flex items-center gap-1">
            {logcat && logcat.crashes.length > 0 ? (
              <Badge size="sm" variant="error">
                {logcat.crashes.length}
              </Badge>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Refresh logcat`}
              disabled={!serial || logcatLoading}
              onClick={() => void loadLogcat()}
            >
              {logcatLoading ? <Spinner size="xs" /> : <RefreshCwIcon />}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Segmented
              ariaLabel={gt`Logcat severity`}
              value={logcatLevel}
              onChange={(next) => {
                setLogcatLevel(next);
                void loadLogcat(next);
              }}
              options={[
                { value: "E", label: gt`Errors` },
                { value: "W", label: gt`Warnings` },
                { value: "I", label: gt`Info` },
              ]}
            />
            <Button
              size="xs"
              variant="outline"
              disabled={!serial || logcatLoading}
              onClick={() => void loadLogcat()}
            >
              <BugIcon />
              <T>Fetch</T>
            </Button>
          </div>
          {logcatError ? <p className="text-xs text-destructive">{logcatError}</p> : null}
          {logcat === null ? (
            <p className="text-xs text-muted-foreground">
              <T>Press Fetch to inspect errors and crashes for the active app.</T>
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {logcat.crashes.map((crash) => (
                <div
                  key={`${crash.summary}-${crash.stackTrace.slice(0, 64)}`}
                  className="flex flex-col gap-1 rounded-md border border-destructive/30 bg-destructive/8 p-2"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate font-mono text-2xs font-medium text-destructive">
                      {crash.summary}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        void insertComponentLinkIntoComposer(
                          composerDraftTarget,
                          buildLogcatCrashAnnotation({
                            packageName: snapshot?.focusedPackage ?? null,
                            crash,
                          }),
                        ).then(() => toastAdded(gt`Crash stack trace added to prompt`));
                      }}
                    >
                      <MessageSquarePlusIcon />
                      <T>Add crash</T>
                    </Button>
                  </div>
                  <pre className="max-h-28 overflow-auto whitespace-pre-wrap font-mono text-3xs text-foreground/85">
                    {crash.stackTrace}
                  </pre>
                </div>
              ))}
              {logcat.entries.length === 0 && logcat.crashes.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No matching logcat entries.</T>
                </p>
              ) : logcat.entries.length > 0 ? (
                <ul className="max-h-44 space-y-1 overflow-auto font-mono text-3xs">
                  {logcat.entries.slice(-30).map((entry) => (
                    <li
                      key={`${entry.timestamp}-${entry.pid}-${entry.tag}-${entry.message.slice(0, 48)}`}
                      className="break-words rounded bg-muted/40 px-1.5 py-0.5"
                    >
                      <span className="text-muted-foreground">{entry.timestamp} </span>
                      <span className="font-semibold text-foreground">
                        {entry.level}/{entry.tag}:{" "}
                      </span>
                      <span>{entry.message}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbar}
      {error ? (
        <p className="border-b border-destructive/30 bg-destructive/8 px-3 py-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {devices.length === 0 && adbAvailable !== null && snapshot === null ? (
        <EmptyNotice
          icon={<SmartphoneIcon />}
          title={gt`No devices connected`}
          description={gt`Connect a device with USB debugging enabled or start an emulator, then press Refresh.`}
        />
      ) : (
        <div className="@container min-h-0 flex-1 overflow-y-auto">
          <div className="grid gap-3 p-3 @2xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] @2xl:items-start">
            <div className="min-w-0 @2xl:sticky @2xl:top-3">{screen}</div>
            {inspector}
          </div>
        </div>
      )}
      {contextMenu !== null ? (
        <AndroidContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
    </div>
  );
}
