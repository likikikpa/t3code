import { T } from "gt-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils";
import { observeResize } from "../../lib/observeResize";
import type { AndroidXmlResources, XmlLayoutNode } from "./androidLayoutApi";
import { androidColorToCss, resolveAndroidResourceToken } from "./androidLayout.logic";

export interface AndroidXmlBlueprintProps {
  readonly root: XmlLayoutNode | null;
  readonly resources?: AndroidXmlResources | undefined;
  readonly frameWidthDp?: number | undefined;
  readonly selectedId: string | null;
  readonly hoveredId: string | null;
  readonly onSelect: (node: XmlLayoutNode) => void;
  readonly onHover: (id: string | null) => void;
  readonly onContextMenu: (node: XmlLayoutNode, event: MouseEvent) => void;
  readonly className?: string;
}

const DEFAULT_FRAME_WIDTH_DP = 360;
const FRAME_MIN_HEIGHT_DP = 720;

type LeafKind =
  | "text"
  | "button"
  | "edit"
  | "image"
  | "list"
  | "toggle"
  | "check"
  | "progress"
  | "compose"
  | "web"
  | "generic";

type ParentKind = "row" | "column" | "stack";

const CONTAINER_PATTERN =
  /(Layout|ScrollView|CardView|ViewGroup|TableRow|RadioGroup|ViewFlipper|ViewSwitcher|Group|merge)$/;

function leafKindOf(shortTag: string): LeafKind {
  const tag = shortTag.toLowerCase();
  if (tag.includes("compose")) return "compose";
  if (tag.includes("webview")) return "web";
  if (
    tag.includes("recycler") ||
    tag.includes("listview") ||
    tag.includes("gridview") ||
    tag.includes("viewpager")
  ) {
    return "list";
  }
  if (tag.includes("switch") || tag.includes("togglebutton")) return "toggle";
  if (tag.includes("checkbox") || tag.includes("radiobutton") || tag.includes("chip"))
    return "check";
  if (tag.includes("progress") || tag.includes("seekbar") || tag.includes("slider"))
    return "progress";
  if (tag.includes("edittext") || tag.includes("textinput") || tag.includes("autocomplete"))
    return "edit";
  if (
    tag.includes("imagebutton") ||
    tag.includes("imageview") ||
    tag.includes("floatingaction") ||
    tag.includes("videoview")
  ) {
    return "image";
  }
  if (tag.includes("button")) return "button";
  if (tag.includes("textview") || tag === "text" || tag.includes("textclock")) return "text";
  return "generic";
}

function isContainer(node: XmlLayoutNode): boolean {
  return node.children.length > 0 || CONTAINER_PATTERN.test(node.shortTag);
}

function parentKindOf(node: XmlLayoutNode): ParentKind {
  if (!/LinearLayout|RadioGroup|TableLayout/.test(node.shortTag)) return "stack";
  const orientation = node.attributes["android:orientation"] ?? "horizontal";
  return orientation === "vertical" || node.shortTag === "TableLayout" ? "column" : "row";
}

function parseDp(
  value: string | undefined,
  resources: AndroidXmlResources | undefined,
): number | null {
  if (value === undefined) return null;
  const resolved = resolveAndroidResourceToken(value, resources);
  const match = /^(-?\d+(?:\.\d+)?)\s*(dp|dip|sp|px)?$/.exec(resolved.trim());
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function isMatchParent(value: string | undefined): boolean {
  return value === "match_parent" || value === "fill_parent";
}

function sizeStyle(
  node: XmlLayoutNode,
  parent: ParentKind,
  isRoot: boolean,
  resources: AndroidXmlResources | undefined,
): CSSProperties {
  const style: CSSProperties = {};
  const width = node.attributes["android:layout_width"];
  const height = node.attributes["android:layout_height"];
  const weight = Number(node.attributes["android:layout_weight"] ?? 0);
  const widthDp = parseDp(width, resources);
  const heightDp = parseDp(height, resources);
  const weighted = Number.isFinite(weight) && weight > 0 && parent !== "stack";

  if (isRoot) {
    style.width = "100%";
    style.flex = "1 1 auto";
    return style;
  }
  if (widthDp !== null && !(weighted && parent === "row" && widthDp === 0)) {
    style.width = widthDp;
    style.flexShrink = 0;
  } else if (isMatchParent(width) || (weighted && parent === "row")) {
    if (parent === "row") {
      style.flex = "1 1 0%";
      style.minWidth = 0;
    } else {
      style.alignSelf = "stretch";
    }
  }
  if (heightDp !== null && !(weighted && parent === "column" && heightDp === 0)) {
    style.height = heightDp;
    style.flexShrink = 0;
  } else if (isMatchParent(height) || (weighted && parent === "column")) {
    if (parent === "column") {
      style.flex = "1 1 0%";
      style.minHeight = 48;
    } else if (parent === "row") {
      style.alignSelf = "stretch";
    } else {
      style.minHeight = 48;
    }
  }
  if (weighted) style.flexGrow = weight;
  return style;
}

function labelText(node: XmlLayoutNode, resources: AndroidXmlResources | undefined): string {
  const raw =
    node.text ||
    node.attributes["android:text"] ||
    node.attributes["android:hint"] ||
    node.attributes["android:contentDescription"] ||
    "";
  return raw ? resolveAndroidResourceToken(raw, resources) : "";
}

function shortViewId(viewId: string): string {
  return viewId.replace(/^@\+?id\//, "");
}

function LeafGlyph({ kind, text }: { readonly kind: LeafKind; readonly text: string }): ReactNode {
  switch (kind) {
    case "image":
      return (
        <svg
          className="absolute inset-0 size-full text-info/40"
          preserveAspectRatio="none"
          aria-hidden
        >
          <line x1="0" y1="0" x2="100%" y2="100%" stroke="currentColor" strokeWidth="1" />
          <line x1="100%" y1="0" x2="0" y2="100%" stroke="currentColor" strokeWidth="1" />
        </svg>
      );
    case "list":
      return (
        <div className="flex size-full flex-col gap-1 p-1">
          {[0, 1, 2, 3].map((row) => (
            <div
              key={row}
              className="h-3.5 shrink-0 rounded-xs border border-dashed border-info/40"
            />
          ))}
        </div>
      );
    case "toggle":
      return (
        <div className="flex size-full items-center justify-between gap-1 px-1.5">
          <span className="truncate text-3xs text-foreground/80">{text}</span>
          <span className="flex h-3 w-6 shrink-0 items-center justify-end rounded-full border border-info/70 px-0.5">
            <span className="size-2 rounded-full bg-info/70" />
          </span>
        </div>
      );
    case "check":
      return (
        <div className="flex size-full items-center gap-1 px-1.5">
          <span className="size-3 shrink-0 rounded-xs border border-info/70" />
          <span className="truncate text-3xs text-foreground/80">{text}</span>
        </div>
      );
    case "progress":
      return (
        <div className="flex size-full items-center px-1.5">
          <span className="h-1 w-full rounded-full bg-info/30">
            <span className="block h-full w-1/3 rounded-full bg-info/70" />
          </span>
        </div>
      );
    case "edit":
      return (
        <div className="flex size-full items-end px-1.5 pb-0.5">
          <span className="w-full truncate border-b border-info/70 text-3xs text-muted-foreground">
            {text}
          </span>
        </div>
      );
    case "button":
      return (
        <div className="flex size-full items-center justify-center px-1.5">
          <span className="truncate text-3xs font-medium text-foreground">{text}</span>
        </div>
      );
    case "compose":
      return (
        <div className="flex size-full items-center justify-center text-3xs font-medium text-info">
          @Composable
        </div>
      );
    case "web":
      return (
        <div className="flex size-full items-center justify-center text-3xs text-muted-foreground">
          WebView
        </div>
      );
    default:
      return (
        <div className="flex size-full items-center px-1.5">
          <span className="truncate text-3xs text-foreground/80">{text}</span>
        </div>
      );
  }
}

function leafMinSize(kind: LeafKind): CSSProperties {
  switch (kind) {
    case "button":
      return { minHeight: 32, minWidth: 64 };
    case "edit":
      return { minHeight: 32, minWidth: 96 };
    case "image":
      return { minHeight: 48, minWidth: 48 };
    case "list":
      return { minHeight: 96, minWidth: 96 };
    case "toggle":
    case "check":
      return { minHeight: 24, minWidth: 72 };
    case "progress":
      return { minHeight: 16, minWidth: 64 };
    case "compose":
    case "web":
      return { minHeight: 64, minWidth: 96 };
    default:
      return { minHeight: 20, minWidth: 32 };
  }
}

interface BlueprintNodeProps {
  readonly node: XmlLayoutNode;
  readonly resources?: AndroidXmlResources | undefined;
  readonly parent: ParentKind;
  readonly isRoot: boolean;
  readonly selectedId: string | null;
  readonly hoveredId: string | null;
  readonly onSelect: (node: XmlLayoutNode) => void;
  readonly onHover: (id: string | null) => void;
  readonly onContextMenu: (node: XmlLayoutNode, event: MouseEvent) => void;
}

function BlueprintNode(props: BlueprintNodeProps) {
  const { node, resources, parent, isRoot, selectedId, hoveredId } = props;
  const container = isContainer(node);
  const kind = container ? "generic" : leafKindOf(node.shortTag);
  const layoutKind = container ? parentKindOf(node) : "stack";
  const isSelected = selectedId === node.id;
  const isHovered = hoveredId === node.id;
  const viewId = shortViewId(node.viewId);
  const text = labelText(node, resources);
  const gravity = node.attributes["android:gravity"] ?? "";

  const textColor = androidColorToCss(
    node.attributes["android:textColor"]
      ? resolveAndroidResourceToken(node.attributes["android:textColor"], resources)
      : undefined,
  );
  const bgColor = androidColorToCss(
    node.attributes["android:background"]
      ? resolveAndroidResourceToken(node.attributes["android:background"], resources)
      : undefined,
  );
  const paddingDp = parseDp(node.attributes["android:padding"], resources);

  const style: CSSProperties = {
    ...sizeStyle(node, parent, isRoot, resources),
    ...(container ? {} : leafMinSize(kind)),
    ...(textColor ? { color: textColor } : {}),
    ...(bgColor && !isSelected && !isHovered ? { backgroundColor: bgColor } : {}),
  };
  if (node.attributes["android:visibility"] === "gone") style.display = "none";
  if (node.attributes["android:visibility"] === "invisible") style.opacity = 0.35;

  const containerPadding = paddingDp !== null ? Math.min(36, Math.max(8, paddingDp)) : 14;
  const containerFlow: CSSProperties = container
    ? {
        display: "flex",
        flexDirection: layoutKind === "row" ? "row" : "column",
        gap: layoutKind === "stack" ? 6 : 4,
        padding: containerPadding,
        paddingTop: Math.max(16, containerPadding),
        alignItems: gravity.includes("center") ? "center" : undefined,
        justifyContent: gravity.includes("center_vertical") ? "center" : undefined,
      }
    : {};

  return (
    <div
      role="button"
      tabIndex={-1}
      aria-label={`${node.shortTag}${viewId ? ` ${viewId}` : ""}`}
      data-blueprint-id={node.id}
      className={cn(
        "relative cursor-pointer rounded-xs border border-dashed transition-colors",
        container ? "bg-info/[0.03]" : "bg-background/70",
        isSelected
          ? "z-10 border-solid border-info bg-info/20 ring-2 ring-info/60"
          : isHovered
            ? "z-10 border-info bg-info/15"
            : "border-info/50 hover:border-info",
      )}
      style={{ ...style, ...containerFlow }}
      onClick={(event) => {
        event.stopPropagation();
        props.onSelect(node);
      }}
      onMouseOver={(event) => {
        event.stopPropagation();
        props.onHover(node.id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        props.onContextMenu(node, event);
      }}
    >
      <span className="pointer-events-none absolute top-0 left-1 max-w-[95%] -translate-y-1/2 truncate rounded-xs bg-background px-1 text-3xs leading-3 text-info">
        {node.shortTag}
        {viewId ? <span className="text-muted-foreground"> #{viewId}</span> : null}
      </span>
      {container ? (
        node.children.map((child) => (
          <BlueprintNode
            key={child.id}
            {...props}
            node={child}
            parent={layoutKind}
            isRoot={false}
          />
        ))
      ) : (
        <LeafGlyph kind={kind} text={text} />
      )}
    </div>
  );
}

/** Android Studio-style blueprint of a parsed layout inside a phone-shaped frame. */
export function AndroidXmlBlueprint(props: AndroidXmlBlueprintProps) {
  const { root, resources, onHover } = props;
  const frameWidthDp = props.frameWidthDp ?? DEFAULT_FRAME_WIDTH_DP;
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [wrapperWidth, setWrapperWidth] = useState(0);
  const [innerHeight, setInnerHeight] = useState(FRAME_MIN_HEIGHT_DP);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors DOM measurements of the frame and its content.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const inner = innerRef.current;
    if (wrapper === null || inner === null) return;
    return observeResize([wrapper, inner], () => {
      setWrapperWidth(wrapper.clientWidth);
      setInnerHeight(Math.max(FRAME_MIN_HEIGHT_DP, inner.scrollHeight));
    });
  }, []);

  const scale = wrapperWidth > 0 ? Math.min(1.25, (wrapperWidth - 2) / frameWidthDp) : 0.6;

  return (
    <div
      ref={wrapperRef}
      className={cn(
        "relative mx-auto w-full max-w-[520px] overflow-hidden rounded-2xl border-2 border-border bg-background",
        props.className,
      )}
      style={{ height: innerHeight * scale + 2 }}
      onMouseLeave={() => onHover(null)}
    >
      {/* Blueprint grid */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 text-info opacity-10"
        style={{
          backgroundImage:
            "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
          backgroundSize: `${16 * scale}px ${16 * scale}px`,
        }}
      />
      <div
        ref={innerRef}
        className="relative origin-top-left"
        style={{
          width: frameWidthDp,
          minHeight: FRAME_MIN_HEIGHT_DP,
          transform: `scale(${scale})`,
        }}
      >
        {root === null ? (
          <div className="flex h-40 items-center justify-center text-xs text-muted-foreground">
            <T>No parsed layout</T>
          </div>
        ) : (
          <div className="flex flex-col" style={{ minHeight: FRAME_MIN_HEIGHT_DP }}>
            <BlueprintNode
              node={root}
              resources={resources}
              parent="stack"
              isRoot
              selectedId={props.selectedId}
              hoveredId={props.hoveredId}
              onSelect={props.onSelect}
              onHover={onHover}
              onContextMenu={props.onContextMenu}
            />
          </div>
        )}
      </div>
    </div>
  );
}
