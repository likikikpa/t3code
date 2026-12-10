import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { cn } from "../../lib/utils";
import { Input } from "../ui/input";

export interface AndroidTreeNode<T> {
  readonly id: string;
  readonly children: ReadonlyArray<T>;
}

export interface AndroidTreeLabel {
  readonly primary: string;
  readonly secondary?: string | undefined;
}

export interface AndroidComponentTreeProps<T extends AndroidTreeNode<T>> {
  readonly root: T | null;
  readonly selectedId: string | null;
  readonly hoveredId: string | null;
  readonly getLabel: (node: T) => AndroidTreeLabel;
  /** Extra text matched by the search box (ids, text, attributes). */
  readonly getSearchText: (node: T) => string;
  readonly onSelect: (node: T) => void;
  readonly onHover: (id: string | null) => void;
  readonly onContextMenu: (node: T, event: MouseEvent) => void;
  readonly className?: string;
  readonly emptyLabel?: string;
}

function computeVisibleIds<T extends AndroidTreeNode<T>>(
  node: T,
  query: string,
  getSearchText: (node: T) => string,
  into: Set<string>,
): boolean {
  let keep = getSearchText(node).toLowerCase().includes(query);
  for (const child of node.children) {
    if (computeVisibleIds(child, query, getSearchText, into)) keep = true;
  }
  if (keep) into.add(node.id);
  return keep;
}

interface TreeRowsProps<T extends AndroidTreeNode<T>> extends Omit<
  AndroidComponentTreeProps<T>,
  "root" | "getSearchText" | "className" | "emptyLabel"
> {
  readonly node: T;
  readonly depth: number;
  readonly collapsed: ReadonlySet<string>;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly onToggle: (id: string) => void;
}

function TreeRows<T extends AndroidTreeNode<T>>(props: TreeRowsProps<T>) {
  const gt = useGT();
  const { node, depth, collapsed, visibleIds, selectedId, hoveredId, onToggle } = props;
  if (visibleIds !== null && !visibleIds.has(node.id)) return null;
  const label = props.getLabel(node);
  const hasChildren = node.children.length > 0;
  // While filtering, every matching branch stays open so hits are visible.
  const isOpen = visibleIds !== null || !collapsed.has(node.id);
  const isSelected = selectedId === node.id;
  const isHovered = hoveredId === node.id;

  return (
    <>
      <div
        role="treeitem"
        tabIndex={0}
        aria-selected={isSelected}
        aria-expanded={hasChildren ? isOpen : undefined}
        data-node-id={node.id}
        className={cn(
          "flex h-6 cursor-pointer items-center gap-1 rounded-sm pr-1.5 text-xs outline-none",
          "focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
          isSelected
            ? "bg-info/15 text-foreground"
            : isHovered
              ? "bg-accent text-foreground"
              : "text-foreground/90 hover:bg-accent/60",
        )}
        style={{ paddingLeft: 2 + depth * 12 }}
        onClick={() => props.onSelect(node)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            props.onSelect(node);
          } else if (event.key === "ArrowRight" && hasChildren && !isOpen) {
            onToggle(node.id);
          } else if (event.key === "ArrowLeft" && hasChildren && isOpen) {
            onToggle(node.id);
          }
        }}
        onMouseEnter={() => props.onHover(node.id)}
        onMouseLeave={() => props.onHover(null)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(node, event);
        }}
      >
        {hasChildren ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={isOpen ? gt`Collapse` : gt`Expand`}
            className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
              onToggle(node.id);
            }}
          >
            <ChevronRightIcon
              className={cn("size-3 transition-transform", isOpen && "rotate-90")}
            />
          </button>
        ) : (
          <span className="size-4 shrink-0" />
        )}
        <span className="min-w-0 truncate font-medium">{label.primary}</span>
        {label.secondary ? (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{label.secondary}</span>
        ) : null}
      </div>
      {hasChildren && isOpen
        ? node.children.map((child) => (
            <TreeRows key={child.id} {...props} node={child} depth={depth + 1} />
          ))
        : null}
    </>
  );
}

/** Searchable, collapsible component tree shared by the live view and XML layouts. */
export function AndroidComponentTree<T extends AndroidTreeNode<T>>(
  props: AndroidComponentTreeProps<T>,
) {
  const gt = useGT();
  const { root, selectedId, getSearchText } = props;
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const containerRef = useRef<HTMLDivElement | null>(null);

  const trimmed = query.trim().toLowerCase();
  let visibleIds: Set<string> | null = null;
  if (trimmed.length > 0 && root !== null) {
    visibleIds = new Set<string>();
    computeVisibleIds(root, trimmed, getSearchText, visibleIds);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the selected DOM row into view.
  useEffect(() => {
    if (selectedId === null) return;
    const container = containerRef.current;
    if (container === null) return;
    for (const element of container.querySelectorAll<HTMLElement>("[data-node-id]")) {
      if (element.dataset.nodeId === selectedId) {
        element.scrollIntoView({ block: "nearest" });
        return;
      }
    }
  }, [selectedId]);

  const toggle = (id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className={cn("flex min-h-0 flex-col gap-1.5", props.className)}>
      <div className="relative">
        {" "}
        <Input
          type="search"
          size="compact"
          placeholder={gt`Search components…`}
          aria-label={gt`Search components`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div
        ref={containerRef}
        role="tree"
        aria-label={gt`Component tree`}
        className="min-h-0 flex-1 overflow-auto rounded-md border border-border bg-card/50 p-1"
        onMouseLeave={() => props.onHover(null)}
      >
        {root === null ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            {props.emptyLabel ?? gt`No hierarchy available`}
          </p>
        ) : visibleIds !== null && visibleIds.size === 0 ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            <T>No matches</T>
          </p>
        ) : (
          <TreeRows
            node={root}
            depth={0}
            collapsed={collapsed}
            visibleIds={visibleIds}
            selectedId={selectedId}
            hoveredId={props.hoveredId}
            getLabel={props.getLabel}
            onSelect={props.onSelect}
            onHover={props.onHover}
            onContextMenu={props.onContextMenu}
            onToggle={toggle}
          />
        )}
      </div>
    </div>
  );
}
