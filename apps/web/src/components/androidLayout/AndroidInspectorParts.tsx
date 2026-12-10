import { T } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Spinner } from "../ui/spinner";
import type { AndroidSourceMatch, AndroidSourceMatchConfidence } from "./androidLayoutApi";
import { shortPath } from "./androidLayoutActions";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: ReactNode;
}

export function Segmented<T extends string>(props: {
  readonly value: T;
  readonly options: ReadonlyArray<SegmentedOption<T>>;
  readonly onChange: (value: T) => void;
  readonly ariaLabel: string;
  readonly className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={props.ariaLabel}
      className={cn(
        "inline-flex h-7 items-center rounded-md border border-border bg-muted/50 p-0.5",
        props.className,
      )}
    >
      {props.options.map((option) => {
        const active = option.value === props.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={cn(
              "inline-flex h-full items-center gap-1 rounded-sm px-2 text-xs font-medium outline-none transition-colors",
              "focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:size-3",
              active
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => props.onChange(option.value)}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function SectionCard(props: {
  readonly title: string;
  readonly trailing?: ReactNode;
  readonly collapsible?: boolean;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  const isOpen = props.collapsible ? open : true;
  return (
    <section className={cn("rounded-lg border border-border bg-card", props.className)}>
      <header className="flex h-8 items-center gap-1 px-2">
        {props.collapsible ? (
          <button
            type="button"
            aria-expanded={isOpen}
            className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-semibold outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setOpen((value) => !value)}
          >
            <ChevronRightIcon
              className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform",
                isOpen && "rotate-90",
              )}
            />
            <span className="truncate">{props.title}</span>
          </button>
        ) : (
          <h3 className="min-w-0 flex-1 truncate text-xs font-semibold">{props.title}</h3>
        )}
        {props.trailing}
      </header>
      {isOpen ? <div className="border-t border-border p-2">{props.children}</div> : null}
    </section>
  );
}

export function AttrRow(props: {
  readonly name: string;
  readonly value: string;
  readonly mono?: boolean;
}) {
  if (props.value === "") return null;
  return (
    <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 py-0.5 text-xs">
      <dt className="truncate text-muted-foreground">{props.name}</dt>
      <dd
        className={cn(
          "min-w-0 break-all text-foreground",
          props.mono !== false && "font-mono text-2xs",
        )}
      >
        {props.value}
      </dd>
    </div>
  );
}

export function FlagBadges(props: {
  readonly flags: ReadonlyArray<{ readonly label: string; readonly on: boolean }>;
}) {
  return (
    <div className="flex flex-wrap gap-1 pt-1">
      {props.flags.map((flag) => (
        <Badge key={flag.label} size="sm" variant={flag.on ? "info" : "outline"}>
          {flag.label}
        </Badge>
      ))}
    </div>
  );
}

const CONFIDENCE_VARIANT: Record<AndroidSourceMatchConfidence, "success" | "warning" | "outline"> =
  {
    high: "success",
    medium: "warning",
    low: "outline",
  };

export function MatchList(props: {
  readonly matches: ReadonlyArray<AndroidSourceMatch>;
  readonly loading: boolean;
  readonly hasWorkspace: boolean;
  readonly onOpen: (match: AndroidSourceMatch) => void;
}) {
  if (!props.hasWorkspace) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>Open a project to resolve source files.</T>
      </p>
    );
  }
  if (props.loading) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner size="xs" /> <T>Resolving source…</T>
      </p>
    );
  }
  if (props.matches.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No matching source files found.</T>
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1">
      {props.matches.map((match) => (
        <li key={`${match.absolutePath}:${match.startLine}:${match.kind}:${match.symbol}`}>
          <button
            type="button"
            className="flex w-full flex-col gap-0.5 rounded-md border border-border bg-background px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => props.onOpen(match)}
          >
            <span className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-2xs font-medium">
                {shortPath(match.relativePath)}:{match.startLine}
                {match.endLine > match.startLine ? `-${match.endLine}` : ""}
              </span>
              <Badge size="sm" variant={CONFIDENCE_VARIANT[match.confidence]}>
                {match.confidence}
              </Badge>
            </span>
            <span className="flex items-center gap-1.5 text-3xs text-muted-foreground">
              <span className="shrink-0">{match.kind}</span>
              {match.reason ? <span className="shrink-0">· {match.reason}</span> : null}
              {match.symbol ? (
                <span className="min-w-0 truncate font-mono">{match.symbol}</span>
              ) : null}
            </span>
            {match.snippet ? (
              <span className="truncate font-mono text-3xs text-muted-foreground">
                {match.snippet.trim().split(/\r?\n/)[0]}
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function EmptyNotice(props: {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center">
      {props.icon ? <div className="text-muted-foreground [&_svg]:size-6">{props.icon}</div> : null}
      <p className="text-sm font-medium">{props.title}</p>
      {props.description ? (
        <p className="max-w-xs text-xs text-muted-foreground">{props.description}</p>
      ) : null}
      {props.action}
    </div>
  );
}
