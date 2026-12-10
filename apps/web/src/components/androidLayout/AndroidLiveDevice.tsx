import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CircleIcon,
  CopyIcon,
  CrosshairIcon,
  FileCodeIcon,
  HandIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  SquareIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  copyWithToast,
  insertIntoComposerPrompt,
  toastAdded,
  toastFailed,
  type ComposerDraftTarget,
} from "./androidLayoutActions";
import {
  fetchAndroidDevices,
  fetchAndroidSnapshot,
  resolveAndroidSource,
  sendAndroidInput,
  type AndroidDeviceSummary,
  type AndroidInputRequest,
  type AndroidScreenSnapshot,
  type AndroidSourceMatch,
  type AndroidViewNode,
} from "./androidLayoutApi";
import {
  cropElementFromDataUrl,
  findNodeById,
  formatLiveViewAiLink,
  getNodeBreadcrumb,
  hitTestAndroidView,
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
    secondary: node.text || node.contentDesc || undefined,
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
  const { environmentId, workspaceRoot, composerDraftTarget, visible, onOpenFile, onAttachFile } =
    props;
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
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [matchesState, setMatchesState] = useState<MatchesState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dragLine, setDragLine] = useState<DragLine | null>(null);

  const screenRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const requestIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const initialLoadRef = useRef(false);
  const matchCacheRef = useRef(new Map<string, Promise<ReadonlyArray<AndroidSourceMatch>>>());

  const root = snapshot?.root ?? null;
  const selectedNode = selectedId !== null ? findNodeById(root, selectedId) : null;
  const hoveredNode = hoveredId !== null ? findNodeById(root, hoveredId) : null;
  const activeMatches =
    selectedNode !== null && matchesState?.nodeId === selectedNode.id ? matchesState : null;

  const refreshSnapshot = async (targetSerial: string | null, silent: boolean) => {
    if (targetSerial === null) return;
    if (silent && inFlightRef.current) return;
    const requestId = ++requestIdRef.current;
    inFlightRef.current = true;
    if (!silent) setSnapshotLoading(true);
    const result = await fetchAndroidSnapshot(environmentId, targetSerial);
    if (requestId !== requestIdRef.current) return;
    inFlightRef.current = false;
    setSnapshotLoading(false);
    if (result.ok) {
      setSnapshot(result.data);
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
      setSelectedId(null);
      setHoveredId(null);
    }
    if (chosen !== null) {
      await refreshSnapshot(chosen, false);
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
      void refreshSnapshot(serial, true);
    }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the loader closes over stable ids and must not re-run on identity changes.
  }, [visible, autoRefresh, serial]);

  const changeSerial = (next: string) => {
    setSerial(next);
    setSnapshot(null);
    setSelectedId(null);
    setHoveredId(null);
    setMatchesState(null);
    setError(null);
    void refreshSnapshot(next, false);
  };

  const resolveMatches = (node: AndroidViewNode): Promise<ReadonlyArray<AndroidSourceMatch>> => {
    if (!workspaceRoot) return Promise.resolve([]);
    const activity = snapshot?.focusedActivity ?? undefined;
    const key = [
      workspaceRoot,
      node.resourceId,
      node.text,
      node.contentDesc,
      node.className,
      activity ?? "",
    ].join("\u0000");
    const cached = matchCacheRef.current.get(key);
    if (cached) return cached;
    const request = resolveAndroidSource(environmentId, {
      cwd: workspaceRoot,
      ...(node.resourceId ? { resourceId: node.resourceId } : {}),
      ...(node.text ? { text: node.text } : {}),
      ...(node.contentDesc ? { contentDesc: node.contentDesc } : {}),
      ...(node.className ? { className: node.className } : {}),
      ...(node.packageName ? { packageName: node.packageName } : {}),
      ...(activity ? { activityName: activity } : {}),
    }).then((result): ReadonlyArray<AndroidSourceMatch> => {
      if (result.ok) return result.data.matches;
      matchCacheRef.current.delete(key);
      return [];
    });
    matchCacheRef.current.set(key, request);
    return request;
  };

  const selectNode = (node: AndroidViewNode) => {
    setSelectedId(node.id);
    setMatchesState({ nodeId: node.id, matches: [], loading: true });
    void resolveMatches(node).then((matches) => {
      setMatchesState((previous) =>
        previous?.nodeId === node.id ? { nodeId: node.id, matches, loading: false } : previous,
      );
    });
  };

  const buildLink = async (node: AndroidViewNode, source: AndroidScreenSnapshot) => {
    const matches = await resolveMatches(node);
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
    const { text } = await buildLink(node, source);
    insertIntoComposerPrompt(composerDraftTarget, text);
    if (withScreenshot && onAttachFile) {
      const attached = await onAttachFile(async () => {
        const file = await cropElementFromDataUrl(
          source.screenshotDataUrl,
          node.bounds,
          source.width,
          source.height,
          `${node.shortId || node.shortClass}-element.png`,
        );
        if (file === null) throw new Error("Could not crop the element screenshot");
        return file;
      }).then(
        () => true,
        () => false,
      );
      if (attached) toastAdded(gt`Link and screenshot added to prompt`);
      else toastFailed(gt`Link added, but the screenshot could not be attached`);
      return;
    }
    toastAdded(gt`Link added to prompt`);
  };

  const openContextMenu = (node: AndroidViewNode, event: { clientX: number; clientY: number }) => {
    if (snapshot === null) return;
    selectNode(node);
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
    ];
    if (onAttachFile) {
      items.push({
        key: "link-shot",
        label: gt`Add link + element screenshot to AI`,
        icon: <ImageIcon />,
        onSelect: () => void addLinkToPrompt(node, source, true),
      });
    }
    items.push(
      {
        key: "open",
        label: gt`Open source file`,
        icon: <FileCodeIcon />,
        onSelect: () => {
          void resolveMatches(node).then((matches) => {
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
    await refreshSnapshot(serial, false);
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
    setHoveredId(hitTestAndroidView(root, point.x, point.y)?.id ?? null);
  };

  const onScreenPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || mode !== "interact") return;
    const point = toDevicePoint(event);
    if (point === null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: point.x,
      startY: point.y,
      startedAt: Date.now(),
      pointerId: event.pointerId,
    };
  };

  const onScreenPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const point = toDevicePoint(event);
    if (point === null) return;
    if (mode === "inspect") {
      const node = hitTestAndroidView(root, point.x, point.y);
      if (node !== null) selectNode(node);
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
        durationMs: clampValue(Date.now() - drag.startedAt, 120, 1500),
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
    const node = hitTestAndroidView(root, point.x, point.y);
    if (node !== null) openContextMenu(node, event);
  };

  const canUseDevice = serial !== null && snapshot !== null;
  const aspectRatio = snapshot ? snapshot.width / snapshot.height : 9 / 19.5;

  const toolbar = (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-2 py-1.5">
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
          setHoveredId(null);
          dragRef.current = null;
          setDragLine(null);
        }}
        options={[
          { value: "inspect", label: gt`Inspect`, icon: <CrosshairIcon /> },
          { value: "interact", label: gt`Interact (Touch)`, icon: <HandIcon /> },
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
            mode === "interact" ? "cursor-pointer" : "cursor-crosshair",
          )}
          style={{ aspectRatio, width: `min(100%, ${aspectRatio * 70}vh)` }}
          onPointerMove={onScreenPointerMove}
          onPointerDown={onScreenPointerDown}
          onPointerUp={onScreenPointerUp}
          onPointerCancel={onScreenPointerCancel}
          onPointerLeave={() => {
            if (mode === "inspect") setHoveredId(null);
          }}
          onContextMenu={onScreenContextMenu}
        >
          <img
            src={snapshot.screenshotDataUrl}
            alt=""
            draggable={false}
            className="pointer-events-none absolute inset-0 size-full object-fill"
          />
          {selectedNode !== null ? (
            <div
              className="pointer-events-none absolute border-2 border-info bg-info/10"
              style={boxStyle(selectedNode, snapshot)}
            />
          ) : null}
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
          {snapshotLoading ? (
            <div className="pointer-events-none absolute top-1.5 right-1.5 rounded-full bg-background/80 p-1">
              <Spinner size="xs" />
            </div>
          ) : null}
        </div>
        <p className="text-center text-3xs text-muted-foreground">
          {snapshot.width}×{snapshot.height}
          {snapshot.focusedActivity ? ` · ${snapshot.focusedActivity}` : ""} ·{" "}
          {gt`${{ count: snapshot.nodeCount }} views`}
        </p>
      </div>
    );

  const inspector = (
    <div className="flex min-w-0 flex-col gap-2">
      <SectionCard title={gt`Component Tree`} collapsible defaultOpen>
        <AndroidComponentTree
          className="h-60"
          root={root}
          selectedId={selectedId}
          hoveredId={hoveredId}
          getLabel={nodeLabel}
          getSearchText={nodeSearchText}
          onSelect={selectNode}
          onHover={setHoveredId}
          onContextMenu={(node, event) => openContextMenu(node, event)}
          emptyLabel={
            snapshot?.hierarchyError
              ? gt`Hierarchy unavailable: ${{ error: snapshot.hierarchyError }}`
              : gt`No hierarchy available`
          }
        />
      </SectionCard>
      <SectionCard title={gt`Attributes & Resolved Code`}>
        {selectedNode === null ? (
          <p className="text-xs text-muted-foreground">
            {mode === "inspect"
              ? gt`Click an element on the screen or in the tree to inspect it. Right-click for AI actions.`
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
                {onAttachFile ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void addLinkToPrompt(selectedNode, snapshot, true)}
                  >
                    <ImageIcon />
                    <T>+ Screenshot</T>
                  </Button>
                ) : null}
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
