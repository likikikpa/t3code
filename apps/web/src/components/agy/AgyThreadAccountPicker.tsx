import type {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  Loader2Icon,
  PinIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  UsersIcon,
} from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { cn } from "../../lib/utils";
import { readPreparedConnection, usePreparedConnection } from "../../state/session";
import { ClaudeAI, GeminiIcon, OpenAI } from "../Icons";
import { ComposerControl, type ComposerControlSize } from "../chat/ComposerControl";
import { useComposerMenuProps } from "../chat/composerEventScope";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

export interface AgyThreadAccountQuotaBucket {
  readonly label: string;
  readonly pct: number | null;
  readonly reset: string;
}

export interface AgyThreadAccountQuotaGroup {
  readonly label: string;
  readonly buckets: ReadonlyArray<AgyThreadAccountQuotaBucket>;
}

export interface AgyThreadAccountRow {
  readonly index: number;
  readonly name: string;
  readonly provider: "google" | "codex";
  readonly email: string;
  readonly tier: string;
  readonly active_for: ReadonlyArray<string>;
  readonly groups: ReadonlyArray<AgyThreadAccountQuotaGroup>;
  readonly error: string;
  readonly reason: string;
  readonly cooldowns: Readonly<
    Record<string, { readonly remaining_sec: number; readonly reason: string }>
  >;
  readonly reset_credits?: {
    readonly available_count: number;
    readonly next_credit_id?: string | null;
    readonly limit_reached?: boolean;
  };
}

export interface AgySharedSnapshot {
  readonly auto_drain: boolean;
  readonly cutoff_pct: number;
  readonly active: {
    readonly gemini: string | null;
    readonly claude: string | null;
    readonly gpt: string | null;
  };
  readonly accounts: {
    readonly google: ReadonlyArray<AgyThreadAccountRow>;
    readonly codex: ReadonlyArray<AgyThreadAccountRow>;
  };
  readonly thread_accounts?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const snapshotByEnvironment = new Map<string, AgySharedSnapshot>();
const inFlightStatusByEnvironment = new Set<string>();
const failedStatusByEnvironment = new Set<string>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function mergeRowsKeepingQuota(
  prevRows: ReadonlyArray<AgyThreadAccountRow>,
  nextRows: ReadonlyArray<AgyThreadAccountRow>,
): ReadonlyArray<AgyThreadAccountRow> {
  const byName = new Map(prevRows.map((row) => [row.name, row]));
  return nextRows.map((row) => {
    const existing = byName.get(row.name);
    if (!existing) return row;
    const keepResetCredits =
      row.reset_credits && row.reset_credits.available_count > 0
        ? row.reset_credits
        : (existing.reset_credits ?? row.reset_credits);
    if (row.groups.length > 0 || row.error) {
      return keepResetCredits ? { ...row, reset_credits: keepResetCredits } : row;
    }
    return {
      ...row,
      groups: existing.groups,
      error: existing.error,
      reason: existing.reason,
      ...(keepResetCredits ? { reset_credits: keepResetCredits } : {}),
    };
  });
}

export function publishAgySharedSnapshot(
  environmentId: EnvironmentId | null,
  next: AgySharedSnapshot,
): void {
  if (!environmentId) return;
  const key = String(environmentId);
  const prev = snapshotByEnvironment.get(key);
  const merged: AgySharedSnapshot = prev
    ? {
        ...next,
        accounts: {
          google: mergeRowsKeepingQuota(prev.accounts.google, next.accounts.google),
          codex: mergeRowsKeepingQuota(prev.accounts.codex, next.accounts.codex),
        },
      }
    : next;
  failedStatusByEnvironment.delete(key);
  snapshotByEnvironment.set(key, merged);
  notifyListeners();
}

export function subscribeAgySharedSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAgySharedSnapshot(
  environmentId: EnvironmentId | null,
): AgySharedSnapshot | null {
  if (!environmentId) return null;
  return snapshotByEnvironment.get(String(environmentId)) ?? null;
}

async function requestAgyJson<T>(
  environmentId: EnvironmentId,
  path: string,
  options?: { readonly method?: "GET" | "POST"; readonly body?: unknown },
): Promise<T> {
  const prepared = readPreparedConnection(environmentId);
  const baseUrl = prepared?.httpBaseUrl ? prepared.httpBaseUrl.replace(/\/+$/, "") : "";
  const headers: Record<string, string> = {};
  if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (prepared?.httpAuthorization?._tag === "Bearer") {
    headers.authorization = `Bearer ${prepared.httpAuthorization.token}`;
  } else if (prepared?.httpAuthorization?._tag === "Dpop") {
    headers.authorization = `Bearer ${prepared.httpAuthorization.accessToken}`;
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method: options?.method ?? "GET",
    credentials: "include",
    headers,
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as T & { readonly error?: string };
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
}

function ensureAgyStatusLoaded(environmentId: EnvironmentId): void {
  const key = String(environmentId);
  if (
    snapshotByEnvironment.has(key) ||
    inFlightStatusByEnvironment.has(key) ||
    failedStatusByEnvironment.has(key)
  ) {
    return;
  }
  inFlightStatusByEnvironment.add(key);
  void requestAgyJson<AgySharedSnapshot>(environmentId, "/api/agy/status")
    .then((data) => {
      publishAgySharedSnapshot(environmentId, data);
    })
    .catch(() => {
      failedStatusByEnvironment.add(key);
    })
    .finally(() => {
      inFlightStatusByEnvironment.delete(key);
    });
}

function resolveAgyProviderTarget(
  selectedProvider: ProviderDriverKind,
  selectedInstanceId: ProviderInstanceId,
  selectedModel: string,
): {
  readonly agyProvider: "google" | "codex";
  readonly family: "gemini" | "claude" | "gpt";
} | null {
  if (selectedInstanceId === "agy-harness") {
    const family = selectedModel.toLowerCase().includes("claude") ? "claude" : "gemini";
    return { agyProvider: "google", family };
  }
  if (selectedProvider === "codex") {
    return { agyProvider: "codex", family: "gpt" };
  }
  return null;
}

function familyRemainingPct(
  row: AgyThreadAccountRow,
  family: "gemini" | "claude" | "gpt",
): number | null {
  const target = family === "gpt" ? "chatgpt" : family;
  let matchingBest: number | null = null;
  let fallbackBest: number | null = null;
  for (const group of row.groups) {
    const label = group.label.toLowerCase();
    const matches =
      target === "chatgpt"
        ? label.includes("chatgpt") || label.includes("codex") || label.includes("gpt")
        : label.includes(target);
    for (const bucket of group.buckets) {
      if (typeof bucket.pct !== "number") continue;
      fallbackBest = fallbackBest === null ? bucket.pct : Math.min(fallbackBest, bucket.pct);
      if (matches) {
        matchingBest = matchingBest === null ? bucket.pct : Math.min(matchingBest, bucket.pct);
      }
    }
  }
  return matchingBest ?? fallbackBest;
}

function pctColorClass(pct: number | null): string {
  if (pct === null) return "text-muted-foreground";
  if (pct >= 50) return "text-success";
  if (pct >= 20) return "text-warning";
  return "text-destructive";
}

export function AgyThreadAccountPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly selectedModel: string;
  readonly size?: ComposerControlSize;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const composerMenuProps = useComposerMenuProps();
  const preparedConnection = usePreparedConnection(props.environmentId);
  const connectionReady = preparedConnection._tag === "Some";
  const target = resolveAgyProviderTarget(
    props.selectedProvider,
    props.selectedInstanceId,
    props.selectedModel,
  );
  const snapshot = useSyncExternalStore(
    (listener) => {
      const unsubscribe = subscribeAgySharedSnapshot(listener);
      if (connectionReady && target) {
        ensureAgyStatusLoaded(props.environmentId);
      }
      return unsubscribe;
    },
    () => getAgySharedSnapshot(props.environmentId),
    () => null,
  );

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!target || !snapshot) {
    return null;
  }

  const accounts =
    target.agyProvider === "codex" ? snapshot.accounts.codex : snapshot.accounts.google;
  if (accounts.length === 0) {
    return null;
  }

  const rawPinned = snapshot.thread_accounts?.[props.threadId]?.[target.agyProvider] ?? null;
  const pinnedProfile =
    rawPinned && accounts.some((row) => row.name === rawPinned) ? rawPinned : null;
  const activeQueueProfile = snapshot.active[target.family] ?? null;
  const pinnedRow = pinnedProfile ? accounts.find((row) => row.name === pinnedProfile) : undefined;
  const pinnedPct = pinnedRow ? familyRemainingPct(pinnedRow, target.family) : null;
  const size = props.size ?? "sm";

  const handleSelectAccount = async (profile: string | null) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const data = await requestAgyJson<AgySharedSnapshot>(
        props.environmentId,
        "/api/agy/thread-account",
        {
          method: "POST",
          body: {
            threadId: props.threadId,
            provider: target.agyProvider,
            profile,
          },
        },
      );
      publishAgySharedSnapshot(props.environmentId, data);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshLimits = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      const data = await requestAgyJson<AgySharedSnapshot>(props.environmentId, "/api/agy/limits");
      publishAgySharedSnapshot(props.environmentId, data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const providerIcon =
    target.agyProvider === "codex" ? (
      <OpenAI className="size-3.5 shrink-0 text-success" />
    ) : target.family === "claude" ? (
      <ClaudeAI className="size-3.5 shrink-0" />
    ) : (
      <GeminiIcon className="size-3.5 shrink-0" />
    );

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        disabled={props.disabled || saving}
        render={
          <ComposerControl
            size={size}
            aria-label={
              pinnedProfile ? gt`Chat account pinned to ${pinnedProfile}` : gt`Chat account: Auto`
            }
            data-agy-thread-account-picker="true"
            className={cn(
              "max-w-36 shrink-0 gap-1",
              pinnedProfile
                ? "border-success/35 bg-success/10 text-success hover:bg-success/15 hover:text-success"
                : "text-muted-foreground hover:text-foreground",
            )}
          />
        }
      >
        {saving ? (
          <Loader2Icon className="size-3.5 shrink-0 animate-spin" />
        ) : pinnedProfile ? (
          <PinIcon className="size-3 shrink-0" />
        ) : (
          <UsersIcon className="size-3.5 shrink-0" />
        )}
        <span className="truncate text-xs max-sm:hidden" data-composer-control-label>
          {pinnedProfile ?? gt`Auto`}
        </span>
        {pinnedPct !== null ? (
          <span className={cn("hidden font-mono text-2xs sm:inline", pctColorClass(pinnedPct))}>
            {pinnedPct}%
          </span>
        ) : null}
        <ChevronDownIcon
          className="size-3 shrink-0 opacity-65 max-sm:hidden"
          data-composer-control-chevron
        />
      </MenuTrigger>

      <MenuPopup
        align="start"
        side="top"
        className="w-72 max-w-[calc(100vw-1.5rem)]"
        {...composerMenuProps}
      >
        <MenuGroup>
          <MenuGroupLabel>
            <span className="inline-flex items-center gap-1.5 text-2xs font-medium">
              {providerIcon}
              {target.agyProvider === "codex" ? (
                <T>ChatGPT account for this chat</T>
              ) : (
                <T>Google account for this chat</T>
              )}
            </span>
          </MenuGroupLabel>

          <MenuItem
            disabled={saving}
            onClick={() => {
              void handleSelectAccount(null);
            }}
          >
            <div className="flex w-full items-center justify-between gap-2 py-0.5 max-sm:min-h-10">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  <UsersIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <T>Auto (Auto-Drain)</T>
                </div>
                <div className="truncate pl-5 text-2xs text-muted-foreground">
                  {activeQueueProfile ? (
                    <T>
                      Follows queue · currently <Var>{activeQueueProfile}</Var>
                    </T>
                  ) : (
                    <T>Follows AGY queue automatically</T>
                  )}
                </div>
              </div>
              {pinnedProfile === null ? (
                <CheckIcon className="size-3.5 shrink-0 text-primary" />
              ) : null}
            </div>
          </MenuItem>

          <MenuSeparator />

          {accounts.map((row) => {
            const isPinned = pinnedProfile === row.name;
            const isQueueActive = activeQueueProfile === row.name;
            const pct = familyRemainingPct(row, target.family);
            const blocked = row.reason === "VALIDATION_REQUIRED" || row.reason === "RESTRICTED_AGE";
            const hasCooldown = Object.keys(row.cooldowns).length > 0;
            const resetCreditCount = row.reset_credits?.available_count ?? 0;

            return (
              <MenuItem
                key={row.name}
                disabled={saving}
                onClick={() => {
                  void handleSelectAccount(row.name);
                }}
              >
                <div className="flex w-full items-center justify-between gap-2 py-0.5 max-sm:min-h-10">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "truncate text-xs",
                          isPinned ? "font-semibold" : "font-medium",
                        )}
                      >
                        {row.name}
                      </span>
                      {isQueueActive ? (
                        <span className="rounded bg-muted px-1 py-0.5 text-2xs text-muted-foreground">
                          <T>Queue</T>
                        </span>
                      ) : null}
                      {blocked ? (
                        <span className="rounded bg-destructive/15 px-1 py-0.5 text-2xs text-destructive">
                          <T>Blocked</T>
                        </span>
                      ) : hasCooldown ? (
                        <span className="rounded bg-warning/15 px-1 py-0.5 text-2xs text-warning">
                          <T>Cooldown</T>
                        </span>
                      ) : null}
                      {resetCreditCount > 0 ? (
                        <span className="inline-flex items-center gap-0.5 rounded bg-success/15 px-1 py-0.5 text-2xs text-success">
                          <RotateCcwIcon className="size-2.5" />
                          {resetCreditCount}
                        </span>
                      ) : null}
                    </div>
                    {row.email ? (
                      <div className="truncate text-2xs text-muted-foreground">{row.email}</div>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {pct !== null ? (
                      <span className={cn("font-mono text-xs tabular-nums", pctColorClass(pct))}>
                        {pct}%
                      </span>
                    ) : null}
                    {isPinned ? (
                      <CheckIcon className="size-3.5 shrink-0 text-success" />
                    ) : (
                      <span className="size-3.5 shrink-0" />
                    )}
                  </div>
                </div>
              </MenuItem>
            );
          })}
        </MenuGroup>

        <MenuSeparator />

        <MenuItem
          disabled={refreshing}
          closeOnClick={false}
          onClick={() => {
            void handleRefreshLimits();
          }}
        >
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <RefreshCwIcon className={cn("size-3.5 shrink-0", refreshing && "animate-spin")} />
            {refreshing ? <T>Refreshing limits…</T> : <T>Refresh live limits</T>}
          </span>
        </MenuItem>

        {error ? <div className="px-2 py-1 text-2xs text-destructive">{error}</div> : null}
      </MenuPopup>
    </Menu>
  );
}
