import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { memo, useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { useThreadVisibleTurnItems } from "../../state/entities";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import {
  computeContextBreakdown,
  type ContextCategoryId,
  type ContextHeavyItem,
} from "./contextBreakdown.logic";

const CATEGORY_DOT_CLASS: Record<ContextCategoryId, string> = {
  system: "bg-muted-foreground/70",
  compacted: "bg-info/60",
  user: "bg-info",
  attachments: "bg-success",
  assistant: "bg-primary",
  reasoning: "bg-primary/55",
  tools: "bg-warning",
  commands: "bg-destructive/80",
  subagents: "bg-success/70",
};

function ringToneClass(usedPercentage: number | null): string {
  if (usedPercentage === null) return "text-muted-foreground";
  if (usedPercentage >= 90) return "text-destructive";
  if (usedPercentage >= 70) return "text-warning";
  return "text-primary";
}

function ContextRingSvg(props: {
  readonly percentage: number | null;
  readonly size: number;
  readonly strokeWidth: number;
  readonly className?: string;
}) {
  const { percentage, size, strokeWidth, className } = props;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clampedPct = percentage === null ? 25 : Math.max(2, Math.min(100, percentage));
  const dashOffset = circumference * (1 - clampedPct / 100);
  const center = size / 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      className={cn("-rotate-90 shrink-0", className)}
    >
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className="text-muted-foreground/25"
      />
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        className={cn(
          "transition-[stroke-dashoffset] duration-300 ease-out",
          ringToneClass(percentage),
        )}
      />
    </svg>
  );
}

function formatSharePct(pct: number): string {
  if (pct < 0.1 && pct > 0) return "<0.1%";
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

function ContextBreakdownPopoverBody(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly contextWindow: ContextWindowSnapshot;
  readonly activeProviderThreadId: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const visibleTurnItems = useThreadVisibleTurnItems(props.threadRef);

  const breakdown = computeContextBreakdown({
    contextWindow: props.contextWindow,
    visibleTurnItems,
    activeProviderThreadId: props.activeProviderThreadId,
  });

  if (!breakdown) return null;

  const categoryLabel = (id: ContextCategoryId): string => {
    switch (id) {
      case "system":
        return gt`System & tools`;
      case "compacted":
        return gt`Compacted history`;
      case "user":
        return gt`User messages`;
      case "attachments":
        return gt`Attachments & context`;
      case "assistant":
        return gt`Assistant replies`;
      case "reasoning":
        return gt`Thinking`;
      case "tools":
        return gt`Tool calls & reads`;
      case "commands":
        return gt`Shell commands`;
      case "subagents":
        return gt`Subagents`;
    }
  };

  const usedFormatted = formatContextWindowTokens(breakdown.usedTokens, formattingLocale);
  const maxFormatted =
    breakdown.maxTokens !== null
      ? formatContextWindowTokens(breakdown.maxTokens, formattingLocale)
      : null;
  const remainingFormatted =
    breakdown.remainingTokens !== null
      ? formatContextWindowTokens(breakdown.remainingTokens, formattingLocale)
      : null;
  const roundedUsedPct =
    breakdown.usedPercentage !== null ? Math.round(breakdown.usedPercentage) : null;
  const compactTickPct =
    breakdown.maxTokens !== null &&
    breakdown.autoCompactThreshold !== null &&
    breakdown.autoCompactThreshold > 0 &&
    breakdown.autoCompactThreshold < breakdown.maxTokens
      ? (breakdown.autoCompactThreshold / breakdown.maxTokens) * 100
      : null;

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <ContextRingSvg percentage={breakdown.usedPercentage} size={28} strokeWidth={3} />
          <div className="min-w-0">
            <div className="font-semibold text-foreground">
              <T>Context window</T>
            </div>
            <div className="font-mono text-2xs text-muted-foreground">
              {maxFormatted !== null
                ? `${usedFormatted} / ${maxFormatted}`
                : gt`${{ used: usedFormatted }} tokens`}
            </div>
          </div>
        </div>
        <div className="shrink-0 text-right">
          {roundedUsedPct !== null ? (
            <div
              className={cn(
                "font-mono text-sm font-semibold",
                ringToneClass(breakdown.usedPercentage),
              )}
            >
              {roundedUsedPct}%
            </div>
          ) : null}
          {remainingFormatted !== null ? (
            <div className="font-mono text-2xs text-muted-foreground">
              <T>
                <Var>{remainingFormatted}</Var> free
              </T>
            </div>
          ) : null}
        </div>
      </div>

      {/* Stacked category bar showing what takes up the context window */}
      <div className="space-y-1">
        <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted">
          <div className="flex h-full w-full">
            {breakdown.categories.map((cat) => {
              const widthPct = breakdown.maxTokens !== null ? (cat.windowPct ?? 0) : cat.usedPct;
              if (widthPct <= 0) return null;
              return (
                <div
                  key={cat.id}
                  className={cn("h-full transition-all", CATEGORY_DOT_CLASS[cat.id])}
                  style={{ width: `${Math.max(0.4, Math.min(100, widthPct))}%` }}
                />
              );
            })}
          </div>
          {compactTickPct !== null ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground/60"
              style={{ left: `${compactTickPct}%` }}
            />
          ) : null}
        </div>
      </div>

      {/* Per-category breakdown */}
      <div className="space-y-1">
        {breakdown.categories.map((cat) => {
          const sharePct = breakdown.maxTokens !== null ? (cat.windowPct ?? 0) : cat.usedPct;
          return (
            <div
              key={cat.id}
              className="flex items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-muted/40"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-full", CATEGORY_DOT_CLASS[cat.id])}
                />
                <span className="truncate text-foreground">{categoryLabel(cat.id)}</span>
                {cat.id !== "system" && cat.itemCount > 1 ? (
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    ×{cat.itemCount}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2 font-mono text-2xs">
                <span className="text-foreground">
                  {formatContextWindowTokens(cat.tokens, formattingLocale)}
                </span>
                <span className="w-10 text-right text-muted-foreground">
                  {formatSharePct(sharePct)}
                </span>
              </div>
            </div>
          );
        })}

        {breakdown.remainingTokens !== null && breakdown.maxTokens !== null ? (
          <div className="flex items-center justify-between gap-2 rounded px-1 py-0.5 text-muted-foreground">
            <div className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-muted" />
              <span className="truncate">
                <T>Free space</T>
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2 font-mono text-2xs">
              <span>{remainingFormatted}</span>
              <span className="w-10 text-right">
                {formatSharePct((breakdown.remainingTokens / breakdown.maxTokens) * 100)}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Heaviest individual items */}
      {breakdown.topItems.length > 0 ? (
        <div className="space-y-1 border-t border-border/60 pt-2">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>Largest items in context</T>
          </div>
          <div className="space-y-0.5">
            {breakdown.topItems.map((item) => {
              const heavyLabel = ((entry: ContextHeavyItem): string => {
                switch (entry.kind) {
                  case "user":
                    return entry.detail ?? gt`User message`;
                  case "attachments":
                    return entry.count !== null
                      ? gt`${{ count: entry.count }} attachments`
                      : gt`Attached context`;
                  case "assistant":
                    return entry.detail ?? gt`Assistant reply`;
                  case "plan":
                    return entry.detail ? gt`Plan: ${{ title: entry.detail }}` : gt`Proposed plan`;
                  case "reasoning":
                    return gt`Thinking block`;
                  case "command":
                    return entry.detail ?? gt`Command`;
                  case "tool":
                    return entry.detail ?? gt`Tool call`;
                  case "edit":
                    return entry.detail ? gt`Edit ${{ file: entry.detail }}` : gt`File edit`;
                  case "file_search":
                    return entry.detail
                      ? gt`Search: ${{ pattern: entry.detail }}`
                      : gt`File search`;
                  case "web_search":
                    return gt`Web search`;
                  case "subagent":
                    return entry.detail ? gt`Subagent: ${{ title: entry.detail }}` : gt`Subagent`;
                  case "handoff":
                    return gt`Thread handoff summary`;
                  case "compaction":
                    return gt`Compacted conversation`;
                }
              })(item);
              return (
                <div key={item.id} className="flex items-center justify-between gap-2 text-2xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        CATEGORY_DOT_CLASS[item.category],
                      )}
                    />
                    <span className="truncate text-muted-foreground">{heavyLabel}</span>
                  </div>
                  <span className="shrink-0 font-mono text-foreground">
                    ~{formatContextWindowTokens(item.tokens, formattingLocale)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Provider telemetry & auto-compact footer */}
      <div className="space-y-0.5 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
        {breakdown.cachedInputTokens !== null ||
        breakdown.inputTokens !== null ||
        breakdown.outputTokens !== null ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono">
            {breakdown.cachedInputTokens !== null && breakdown.cachedInputTokens > 0 ? (
              <span>
                <T>
                  Cached{" "}
                  <Var>
                    {formatContextWindowTokens(breakdown.cachedInputTokens, formattingLocale)}
                  </Var>
                </T>
              </span>
            ) : null}
            {breakdown.inputTokens !== null && breakdown.inputTokens > 0 ? (
              <span>
                <T>
                  In <Var>{formatContextWindowTokens(breakdown.inputTokens, formattingLocale)}</Var>
                </T>
              </span>
            ) : null}
            {breakdown.outputTokens !== null && breakdown.outputTokens > 0 ? (
              <span>
                <T>
                  Out{" "}
                  <Var>{formatContextWindowTokens(breakdown.outputTokens, formattingLocale)}</Var>
                </T>
              </span>
            ) : null}
          </div>
        ) : null}
        {breakdown.autoCompactThreshold !== null && breakdown.autoCompactThreshold > 0 ? (
          <div>{formatContextWindowCompactionMessage(breakdown.autoCompactThreshold, m)}</div>
        ) : null}
        <div>
          {breakdown.maxTokens !== null
            ? gt`${{ used: breakdown.usedTokens.toLocaleString(locale) }} / ${{ max: breakdown.maxTokens.toLocaleString(locale) }} tokens · category split estimated`
            : gt`${{ used: breakdown.usedTokens.toLocaleString(locale) }} tokens · category split estimated`}
        </div>
      </div>
    </div>
  );
}

export const ComposerContextRing = memo(function ComposerContextRing(props: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly activeProviderThreadId: string | null;
  readonly compact?: boolean;
}) {
  const { contextWindow, threadRef, activeProviderThreadId, compact = false } = props;
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const [open, setOpen] = useState(false);

  if (contextWindow === null || contextWindow.usedTokens <= 0) {
    return null;
  }

  const maxTokens =
    contextWindow.maxTokens != null && contextWindow.maxTokens > 0 ? contextWindow.maxTokens : null;
  const usedPercentage =
    maxTokens !== null && contextWindow.usedPercentage !== null
      ? Math.max(0, Math.min(100, contextWindow.usedPercentage))
      : null;
  const roundedPct = usedPercentage !== null ? Math.round(usedPercentage) : null;
  const usedFormatted = formatContextWindowTokens(contextWindow.usedTokens, formattingLocale);
  const maxFormatted =
    maxTokens !== null ? formatContextWindowTokens(maxTokens, formattingLocale) : null;

  const tooltipLabel =
    roundedPct !== null && maxFormatted !== null
      ? gt`Context: ${{ pct: roundedPct }}% (${{ used: usedFormatted }} / ${{ max: maxFormatted }}). Click for breakdown.`
      : gt`Context: ${{ used: usedFormatted }} tokens. Click for breakdown.`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-composer-context-ring="true"
                  aria-label={tooltipLabel}
                  className={cn(
                    "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-accent data-popup-open:text-foreground",
                    compact ? "h-6" : "h-7",
                  )}
                />
              }
            />
          }
        >
          <ContextRingSvg percentage={usedPercentage} size={16} strokeWidth={2.2} />
          {!compact ? (
            <span
              className={cn(
                "hidden font-mono text-2xs font-medium sm:inline",
                usedPercentage !== null && usedPercentage >= 70
                  ? ringToneClass(usedPercentage)
                  : "text-muted-foreground",
              )}
            >
              {roundedPct !== null ? `${roundedPct}%` : usedFormatted}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="top">{tooltipLabel}</TooltipPopup>
      </Tooltip>
      <PopoverPopup side="top" align="end" width="md" padding="compact">
        {open ? (
          <ContextBreakdownPopoverBody
            threadRef={threadRef}
            contextWindow={contextWindow}
            activeProviderThreadId={activeProviderThreadId}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
});
