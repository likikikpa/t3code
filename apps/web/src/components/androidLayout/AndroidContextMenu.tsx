import { useGT } from "gt-react";
import { useEffect, type ReactNode } from "react";
import { cn } from "../../lib/utils";

export interface AndroidContextMenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
  readonly hint?: string;
  readonly onSelect: () => void;
}

export interface AndroidContextMenuProps {
  readonly x: number;
  readonly y: number;
  readonly items: ReadonlyArray<AndroidContextMenuItem>;
  readonly onClose: () => void;
}

const MENU_WIDTH = 248;
const ITEM_HEIGHT = 30;
const MENU_PADDING = 8;
const VIEWPORT_MARGIN = 8;

/** Fixed-position menu clamped to the viewport; closes on Escape, outside press, scroll or resize. */
export function AndroidContextMenu({ x, y, items, onClose }: AndroidContextMenuProps) {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listeners that dismiss the menu while it is mounted.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-android-context-menu]")) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    window.addEventListener("wheel", onClose, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("wheel", onClose);
    };
  }, [onClose]);

  const estimatedHeight = items.length * ITEM_HEIGHT + MENU_PADDING;
  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(x, window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN),
  );
  const top = Math.max(
    VIEWPORT_MARGIN,
    Math.min(y, window.innerHeight - estimatedHeight - VIEWPORT_MARGIN),
  );

  return (
    <div
      data-android-context-menu
      role="menu"
      aria-label={gt`Element actions`}
      className="fixed z-50 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg/10"
      style={{ left, top, width: MENU_WIDTH }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          className={cn(
            "flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-left text-xs outline-none",
            "hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50",
          )}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
            {item.icon}
          </span>
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.hint ? (
            <span className="shrink-0 text-3xs text-muted-foreground">{item.hint}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
