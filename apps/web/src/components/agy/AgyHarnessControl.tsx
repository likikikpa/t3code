import { formatDayShort, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  DollarSignIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FlameIcon,
  GaugeIcon,
  LayersIcon,
  Loader2Icon,
  PlugZapIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
  UserPlusIcon,
  UsersIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { readPreparedConnection, usePreparedConnection } from "../../state/session";
import { ClaudeAI, GeminiIcon, OpenAI } from "../Icons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { publishAgySharedSnapshot } from "./AgyThreadAccountPicker";

interface AgyQuotaBucket {
  readonly label: string;
  readonly pct: number | null;
  readonly reset: string;
}

interface AgyQuotaGroup {
  readonly label: string;
  readonly buckets: ReadonlyArray<AgyQuotaBucket>;
}

interface AgySharedQuotaBucket {
  readonly label: string;
  readonly avg: number;
  readonly sum: number;
  readonly count: number;
}

interface AgySharedQuotaGroup {
  readonly label: string;
  readonly buckets: ReadonlyArray<AgySharedQuotaBucket>;
}

interface AgySharedQuota {
  readonly ready: number;
  readonly total: number;
  readonly groups: ReadonlyArray<AgySharedQuotaGroup>;
}

interface AgyCooldownInfo {
  readonly remaining_sec: number;
  readonly reason: string;
}

interface AgyResetCreditItem {
  readonly id: string;
  readonly status: string;
  readonly title?: string;
  readonly description?: string;
  readonly expires_at?: string | null;
  readonly expires_epoch?: number | null;
}

interface AgyResetCredits {
  readonly available_count: number;
  readonly applicable_available_count?: number;
  readonly limit_reached?: boolean;
  readonly next_credit_id?: string | null;
  readonly next_expires_at?: string | null;
  readonly next_title?: string | null;
  readonly next_description?: string | null;
  readonly credits?: ReadonlyArray<AgyResetCreditItem>;
}

interface AgyResetCreditResult {
  readonly ok: boolean;
  readonly profile: string;
  readonly outcome?: "reset" | "nothingToReset" | "noCredit" | "alreadyRedeemed" | string;
  readonly code?: string;
  readonly credit_id?: string | null;
}

interface AgyAccountRow {
  readonly index: number;
  readonly name: string;
  readonly provider: "google" | "codex";
  readonly email: string;
  readonly tier: string;
  readonly active_for: ReadonlyArray<string>;
  readonly groups: ReadonlyArray<AgyQuotaGroup>;
  readonly error: string;
  readonly reason: string;
  readonly cooldowns: Readonly<Record<string, AgyCooldownInfo>>;
  readonly reset_credits?: AgyResetCredits;
}

interface AgyWarmupItem {
  readonly profile: string;
  readonly provider: "google" | "codex";
  readonly family: string;
  readonly model: string;
  readonly prompt: string;
  readonly ok: boolean;
  readonly error?: string;
}

interface AgyWarmupSummary {
  readonly ok: boolean;
  readonly succeeded: number;
  readonly failed: number;
  readonly results: ReadonlyArray<AgyWarmupItem>;
}

interface AgySnapshot {
  readonly strategy: string;
  readonly auto_drain: boolean;
  readonly cutoff_pct: number;
  readonly active: {
    readonly gemini: string | null;
    readonly claude: string | null;
    readonly gpt: string | null;
  };
  readonly active_profile?: string | null;
  readonly order: {
    readonly google: ReadonlyArray<string>;
    readonly codex: ReadonlyArray<string>;
    readonly gemini?: ReadonlyArray<string>;
    readonly claude?: ReadonlyArray<string>;
    readonly gpt?: ReadonlyArray<string>;
  };
  readonly shared_quota?: AgySharedQuota;
  readonly accounts: {
    readonly google: ReadonlyArray<AgyAccountRow>;
    readonly codex: ReadonlyArray<AgyAccountRow>;
  };
  readonly codex_reset_credits_total?: number;
  readonly thread_accounts?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly codex_cli_importable?: boolean;
  readonly installed?: boolean;
  readonly agy_bin?: string;
  readonly provider_registered?: boolean;
  readonly provider_instance_id?: string;
  readonly studio_synced?: boolean;
  readonly warmup?: AgyWarmupSummary;
  readonly reset_credit?: AgyResetCreditResult;
  readonly removed?: {
    readonly profile: string;
    readonly provider: "google" | "codex";
  };
}

interface AgyOAuthLoginState {
  readonly active: boolean;
  readonly provider: "google" | "codex";
  readonly status: "idle" | "waiting_browser" | "done" | "error" | "cancelled";
  readonly url: string | null;
  readonly error: string | null;
  readonly profile: {
    readonly name: string;
    readonly email: string;
    readonly tier: string;
  } | null;
  readonly snapshot: AgySnapshot | null;
}

type AgySpendFamily = "gemini" | "gpt" | "claude" | "other";

interface AgySpendFamilySummary {
  readonly family: AgySpendFamily;
  readonly label: string;
  readonly costUsd: number;
  readonly uncachedCostUsd: number;
  readonly totalTokens: number;
  readonly blendedPerMillionUsd: number;
  readonly sharePct: number;
}

interface AgySpendModelSummary {
  readonly model: string;
  readonly provider: string;
  readonly family: AgySpendFamily;
  readonly costUsd: number;
  readonly uncachedCostUsd: number;
  readonly cacheSavingsUsd: number;
  readonly totalTokens: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly blendedPerMillionUsd: number;
  readonly costSource: "providerReported" | "modelPriced" | "unpriced";
  readonly records: number;
}

interface AgySpendDaySummary {
  readonly day: string;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly uncachedCostUsd: number;
  readonly byFamily: Readonly<Record<AgySpendFamily, number>>;
}

interface AgySpendSnapshot {
  readonly windowDays: number;
  readonly sinceDay: string;
  readonly untilDay: string;
  readonly timeZone: string;
  readonly updatedAtMs: number;
  readonly scanDurationMs: number;
  readonly pricing: {
    readonly status: "fresh" | "cached" | "unavailable";
    readonly source: string;
    readonly fetchedAt: string | null;
    readonly knownModels: number;
  };
  readonly today: {
    readonly day: string;
    readonly costUsd: number;
    readonly uncachedCostUsd: number;
    readonly totalTokens: number;
  };
  readonly totals: {
    readonly costUsd: number;
    readonly uncachedCostUsd: number;
    readonly cacheSavingsUsd: number;
    readonly totalTokens: number;
    readonly uncachedInputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheCreationTokens: number;
    readonly outputTokens: number;
    readonly reasoningTokens: number;
    readonly blendedPerMillionUsd: number;
    readonly cacheHitRate: number;
    readonly records: number;
    readonly unpricedRecords: number;
  };
  readonly families: ReadonlyArray<AgySpendFamilySummary>;
  readonly models: ReadonlyArray<AgySpendModelSummary>;
  readonly daily: ReadonlyArray<AgySpendDaySummary>;
}

type AgySpendWindowDays = 1 | 4 | 7 | 30;
const SPEND_AUTO_REFRESH_MS = 30_000;

function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00";
  if (value >= 1000) return `$${value.toFixed(0)}`;
  if (value >= 100) return `$${value.toFixed(1)}`;
  return formatUsd(value);
}

function formatBlendedPerMillion(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00/1M";
  if (value < 0.01) return `$${value.toFixed(4)}/1M`;
  if (value < 1) return `$${value.toFixed(3)}/1M`;
  return `$${value.toFixed(2)}/1M`;
}

function spendFamilyBarColor(family: AgySpendFamily): string {
  if (family === "gemini") return "bg-[var(--chart-1)]";
  if (family === "gpt") return "bg-[var(--chart-2)]";
  if (family === "claude") return "bg-[var(--chart-3)]";
  return "bg-muted-foreground/60";
}

function renderSpendFamilyIcon(family: AgySpendFamily) {
  if (family === "gemini") return <GeminiIcon className="size-3.5 shrink-0" />;
  if (family === "gpt") return <OpenAI className="size-3.5 shrink-0 text-success" />;
  if (family === "claude") return <ClaudeAI className="size-3.5 shrink-0" />;
  return <DollarSignIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

type AgyTab = "limits" | "spend" | "accounts" | "drain";

async function agyApiRequest<T>(
  environmentId: ReturnType<typeof usePrimaryEnvironmentId>,
  path: string,
  options?: { readonly method?: "GET" | "POST"; readonly body?: unknown },
): Promise<T> {
  const prepared = environmentId !== null ? readPreparedConnection(environmentId) : null;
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

function pctBarColor(pct: number | null): string {
  if (pct === null) return "bg-muted-foreground/40";
  if (pct >= 50) return "bg-success";
  if (pct >= 20) return "bg-warning";
  return "bg-destructive";
}

function pctTextColor(pct: number | null): string {
  if (pct === null) return "text-muted-foreground";
  if (pct >= 50) return "text-success";
  if (pct >= 20) return "text-warning";
  return "text-destructive";
}

function lowestAccountPct(row: AgyAccountRow | undefined): number | null {
  if (!row) return null;
  let best: number | null = null;
  for (const group of row.groups) {
    for (const bucket of group.buckets) {
      if (typeof bucket.pct === "number") {
        best = best === null ? bucket.pct : Math.min(best, bucket.pct);
      }
    }
  }
  return best;
}

function renderQuotaGroupIcon(label: string) {
  const low = label.toLowerCase();
  if (
    low.includes("chatgpt") ||
    low.includes("codex") ||
    low.includes("openai") ||
    low.includes("gpt")
  ) {
    return <OpenAI className="size-3.5 shrink-0 text-success" />;
  }
  if (low.includes("claude")) {
    return <ClaudeAI className="size-3.5 shrink-0" />;
  }
  if (low.includes("gemini")) {
    return <GeminiIcon className="size-3.5 shrink-0" />;
  }
  return null;
}

function formatResetExpiry(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(parsed));
  } catch {
    return null;
  }
}

function mergeSnapshotKeepingQuota(prev: AgySnapshot | null, data: AgySnapshot): AgySnapshot {
  if (!prev) return data;
  const mergeRows = (
    prevRows: ReadonlyArray<AgyAccountRow>,
    nextRows: ReadonlyArray<AgyAccountRow>,
  ): ReadonlyArray<AgyAccountRow> => {
    const prevByName = new Map(prevRows.map((row) => [row.name, row]));
    return nextRows.map((row) => {
      const existing = prevByName.get(row.name);
      if (!existing) return row;
      const keepResetCredits = row.reset_credits ?? existing.reset_credits;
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
  };
  const nextShared =
    data.shared_quota && data.shared_quota.groups.length > 0
      ? data.shared_quota
      : prev.shared_quota;
  const mergedCodex = mergeRows(prev.accounts.codex, data.accounts.codex);
  const mergedResetTotal =
    typeof data.codex_reset_credits_total === "number" && data.codex_reset_credits_total > 0
      ? data.codex_reset_credits_total
      : mergedCodex.reduce((sum, row) => sum + (row.reset_credits?.available_count ?? 0), 0);
  return {
    ...data,
    accounts: {
      google: mergeRows(prev.accounts.google, data.accounts.google),
      codex: mergedCodex,
    },
    codex_reset_credits_total: mergedResetTotal,
    ...(nextShared ? { shared_quota: nextShared } : {}),
  };
}

export function AgyHarnessControl() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const preparedConnection = usePreparedConnection(primaryEnvironmentId);
  const connectionReady = preparedConnection._tag === "Some";
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<AgyTab>("limits");
  const [snapshot, setSnapshotState] = useState<AgySnapshot | null>(null);
  const commitSnapshot = useEffectEvent(
    (next: AgySnapshot | null | ((prev: AgySnapshot | null) => AgySnapshot | null)) => {
      setSnapshotState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (resolved && primaryEnvironmentId) {
          queueMicrotask(() => {
            publishAgySharedSnapshot(primaryEnvironmentId, resolved);
          });
        }
        return resolved;
      });
    },
  );
  const setSnapshot = (
    next: AgySnapshot | null | ((prev: AgySnapshot | null) => AgySnapshot | null),
  ) => {
    setSnapshotState((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      if (resolved && primaryEnvironmentId) {
        queueMicrotask(() => {
          publishAgySharedSnapshot(primaryEnvironmentId, resolved);
        });
      }
      return resolved;
    });
  };
  const [loading, setLoading] = useState(false);
  const [refreshingLimits, setRefreshingLimits] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);
  const [confirmResetCreditProfile, setConfirmResetCreditProfile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncStudio, setSyncStudio] = useState(false);
  const [addAccountProvider, setAddAccountProvider] = useState<"google" | "codex" | null>(null);
  const [addProfileName, setAddProfileName] = useState("");
  const [loginState, setLoginState] = useState<AgyOAuthLoginState | null>(null);
  const [copiedLoginUrl, setCopiedLoginUrl] = useState(false);
  const [spend, setSpend] = useState<AgySpendSnapshot | null>(null);
  const [spendDays, setSpendDays] = useState<AgySpendWindowDays>(7);
  const [refreshingSpend, setRefreshingSpend] = useState(false);
  const [spendError, setSpendError] = useState<string | null>(null);
  const spendFetchInFlightRef = useRef(false);
  const spendRequestSeqRef = useRef(0);

  const fetchSpend = async (
    days: AgySpendWindowDays,
    options?: { readonly forceRefresh?: boolean; readonly background?: boolean },
  ) => {
    if (!connectionReady) return;
    const forceRefresh = options?.forceRefresh === true;
    const background = options?.background === true;
    if (background && spendFetchInFlightRef.current) return;
    const seq = ++spendRequestSeqRef.current;
    spendFetchInFlightRef.current = true;
    if (!background || forceRefresh) setRefreshingSpend(true);
    if (forceRefresh) setSpendError(null);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const query = `/api/agy/spend?days=${days}&tz=${encodeURIComponent(tz)}${forceRefresh ? "&refresh=1" : ""}`;
      const data = await agyApiRequest<AgySpendSnapshot>(primaryEnvironmentId, query);
      if (seq !== spendRequestSeqRef.current) return;
      setSpend(data);
      setSpendError(null);
    } catch (err) {
      if (seq !== spendRequestSeqRef.current) return;
      setSpendError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === spendRequestSeqRef.current) {
        spendFetchInFlightRef.current = false;
        setRefreshingSpend(false);
      }
    }
  };

  const pollSpend = useEffectEvent(
    (
      envId: ReturnType<typeof usePrimaryEnvironmentId>,
      days: AgySpendWindowDays,
      skipIfInFlight: boolean,
    ) => {
      if (!connectionReady) return;
      if (skipIfInFlight && spendFetchInFlightRef.current) return;
      const seq = ++spendRequestSeqRef.current;
      spendFetchInFlightRef.current = true;
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      void agyApiRequest<AgySpendSnapshot>(
        envId,
        `/api/agy/spend?days=${days}&tz=${encodeURIComponent(tz)}`,
      )
        .then((data) => {
          if (seq !== spendRequestSeqRef.current) return;
          setSpend(data);
          setSpendError(null);
        })
        .catch((err) => {
          if (seq !== spendRequestSeqRef.current) return;
          setSpendError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (seq === spendRequestSeqRef.current) {
            spendFetchInFlightRef.current = false;
          }
        });
    },
  );

  const refreshLimits = async () => {
    setRefreshingLimits(true);
    setError(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/limits");
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setRefreshingLimits(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial local agy-harness pool status from the backend once the environment connection is ready
  useEffect(() => {
    if (!connectionReady) return;
    let cancelled = false;
    void agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/status")
      .then((data) => {
        if (cancelled) return;
        commitSnapshot(data);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionReady, primaryEnvironmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls live API dollar spend on a 30s timer and page visibility changes
  useEffect(() => {
    if (!connectionReady) return;
    pollSpend(primaryEnvironmentId, spendDays, false);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        pollSpend(primaryEnvironmentId, spendDays, true);
      }
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        pollSpend(primaryEnvironmentId, spendDays, true);
      }
    }, SPEND_AUTO_REFRESH_MS);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [connectionReady, primaryEnvironmentId, spendDays]);

  const handleOpenDialog = () => {
    setOpen(true);
    setConfirmRemoveKey(null);
    setConfirmResetCreditProfile(null);
    void refreshLimits();
    void fetchSpend(spendDays, { background: true });
  };

  const handleSwitchAccount = async (
    profile: string,
    family: "all" | "gemini" | "claude" | "gpt",
  ) => {
    setBusyAction(`switch:${profile}:${family}`);
    setError(null);
    setNotice(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/switch", {
        method: "POST",
        body: { profile, family, studio: syncStudio },
      });
      setSnapshot((prev) => mergeSnapshotKeepingQuota(prev, data));
      const familyLabel =
        family === "gemini"
          ? gt`Gemini`
          : family === "claude"
            ? gt`Claude`
            : family === "gpt"
              ? gt`ChatGPT`
              : gt`Gemini + Claude`;
      setNotice(
        data.studio_synced
          ? gt`Switched ${familyLabel} to ${profile} (synced to Android Studio).`
          : gt`Switched ${familyLabel} to ${profile}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyAction(null);
  };

  const handleWarmupAccount = async (input: {
    readonly profile?: string;
    readonly provider?: "auto" | "google" | "codex";
    readonly family?: "all" | "gemini" | "claude" | "gpt";
    readonly all?: boolean;
  }) => {
    const busyKey = input.profile
      ? `warmup:${input.provider ?? "auto"}:${input.profile}`
      : `warmup:all:${input.provider ?? "auto"}`;
    setBusyAction(busyKey);
    setError(null);
    setNotice(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/warmup", {
        method: "POST",
        body: input,
      });
      setSnapshot((prev) => mergeSnapshotKeepingQuota(prev, data));
      const summary = data.warmup;
      const targetLabel = input.profile
        ? input.profile
        : input.provider === "google"
          ? gt`all Google accounts`
          : input.provider === "codex"
            ? gt`all ChatGPT accounts`
            : gt`all accounts`;
      if (summary) {
        if (summary.failed === 0) {
          setNotice(
            gt`Warmed up ${targetLabel} (${summary.succeeded} tiny prompt${summary.succeeded === 1 ? "" : "s"} sent).`,
          );
        } else {
          const firstErr = summary.results.find((item) => !item.ok)?.error;
          setError(
            firstErr
              ? gt`Warm-up finished with ${summary.succeeded} succeeded, ${summary.failed} failed: ${firstErr}`
              : gt`Warm-up finished with ${summary.succeeded} succeeded, ${summary.failed} failed.`,
          );
        }
      } else {
        setNotice(gt`Warmed up ${targetLabel}.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "HTTP 404") {
        setError(
          gt`The running AGY Web App server does not have the warm-up route loaded yet. Restart it with "agy stop && agy start" and refresh.`,
        );
      } else {
        setError(msg);
      }
    }
    setBusyAction(null);
  };

  const handleRemoveAccount = async (provider: "google" | "codex", profile: string) => {
    setBusyAction(`remove:${provider}:${profile}`);
    setError(null);
    setNotice(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(
        primaryEnvironmentId,
        "/api/agy/account/remove",
        {
          method: "POST",
          body: { profile, provider },
        },
      );
      setSnapshot((prev) => mergeSnapshotKeepingQuota(prev, data));
      setConfirmRemoveKey(null);
      setNotice(gt`Removed account ${profile}.`);
      void refreshLimits();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyAction(null);
  };

  const handleUpdateDrain = async (patch: {
    readonly enabled?: boolean;
    readonly cutoff?: number;
    readonly provider?: "google" | "codex" | "gemini" | "claude" | "gpt";
    readonly order?: ReadonlyArray<string>;
    readonly resetCooldowns?: boolean;
  }) => {
    setBusyAction("drain");
    setError(null);
    setNotice(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/drain", {
        method: "POST",
        body: patch,
      });
      setSnapshot((prev) => mergeSnapshotKeepingQuota(prev, data));
      if (patch.resetCooldowns) {
        setNotice(gt`Cleared all rate-limit cooldowns.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyAction(null);
  };

  const resolveOrderList = (
    current: AgySnapshot,
    target: "google" | "codex" | "gemini" | "claude" | "gpt",
  ): ReadonlyArray<string> => {
    if (target === "gemini") return current.order.gemini ?? current.order.google;
    if (target === "claude") return current.order.claude ?? current.order.google;
    if (target === "gpt") return current.order.gpt ?? current.order.codex;
    return current.order[target];
  };

  const handleMoveInQueue = (
    provider: "google" | "codex" | "gemini" | "claude" | "gpt",
    index: number,
    delta: -1 | 1,
  ) => {
    if (!snapshot) return;
    const list = [...resolveOrderList(snapshot, provider)];
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    const [moved] = list.splice(index, 1);
    if (!moved) return;
    list.splice(nextIdx, 0, moved);
    void handleUpdateDrain({ provider, order: list });
  };

  const handleEnsureProvider = async () => {
    setBusyAction("ensure");
    setError(null);
    setNotice(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(
        primaryEnvironmentId,
        "/api/agy/provider/ensure",
        { method: "POST" },
      );
      setSnapshot(data);
      setNotice(
        gt`AGY Harness ACP provider enabled! Pick "AGY Harness" in the provider selector to use auto-drain in any thread.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyAction(null);
  };

  const handleImportCodex = async () => {
    setBusyAction("import-codex");
    setError(null);
    setNotice(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/codex/import", {
        method: "POST",
      });
      setSnapshot(data);
      setNotice(gt`Imported ChatGPT account from Codex CLI and refreshed live limits.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyAction(null);
  };

  const handleConsumeResetCredit = async (profile: string, creditId?: string | null) => {
    setBusyAction(`reset-credit:${profile}`);
    setError(null);
    setNotice(null);
    try {
      const data = await agyApiRequest<AgySnapshot>(
        primaryEnvironmentId,
        "/api/agy/codex/reset-credit",
        {
          method: "POST",
          body: {
            profile,
            ...(creditId ? { creditId } : {}),
          },
        },
      );
      setSnapshot(data);
      setConfirmResetCreditProfile(null);
      const outcome = data.reset_credit?.outcome;
      if (outcome === "reset") {
        setNotice(gt`Usage reset applied for ${profile}. Limits refreshed.`);
      } else if (outcome === "nothingToReset") {
        setNotice(gt`${profile} has no exhausted limit to reset right now.`);
      } else if (outcome === "noCredit") {
        setError(gt`No usage reset credit left on ${profile}.`);
      } else if (outcome === "alreadyRedeemed") {
        setNotice(gt`That reset credit on ${profile} was already redeemed. Limits refreshed.`);
      } else {
        setNotice(gt`Refreshed usage reset status for ${profile}.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "HTTP 404") {
        setError(
          gt`The running AGY Web App server does not have the reset-credit route loaded yet. Restart it with "agy stop && agy start" and refresh.`,
        );
      } else {
        setError(msg);
      }
    }
    setBusyAction(null);
  };

  const handleOpenAddAccount = (provider: "google" | "codex") => {
    setAddAccountProvider(provider);
    setAddProfileName("");
    setError(null);
    setNotice(null);
  };

  const handleStartSafeLogin = async (provider: "google" | "codex", rawName: string) => {
    const cleanName = rawName.trim();
    const providerLabel = provider === "google" ? gt`Google` : gt`ChatGPT`;
    setBusyAction(`login:${provider}`);
    setError(null);
    setNotice(null);
    setCopiedLoginUrl(false);
    try {
      const data = await agyApiRequest<AgyOAuthLoginState>(
        primaryEnvironmentId,
        "/api/agy/account/login",
        {
          method: "POST",
          body: {
            provider,
            ...(cleanName ? { name: cleanName } : {}),
          },
        },
      );
      if (data.status === "done") {
        setLoginState(null);
        setAddAccountProvider(null);
        setAddProfileName("");
        if (data.snapshot) {
          setSnapshot((prev) => mergeSnapshotKeepingQuota(prev, data.snapshot!));
        } else {
          void refreshLimits();
        }
        const label = data.profile?.email
          ? `${data.profile.name} (${data.profile.email})`
          : (data.profile?.name ?? providerLabel);
        setNotice(gt`Added ${providerLabel} account ${label}.`);
      } else if (data.status === "error") {
        setLoginState(null);
        setError(data.error ?? gt`${providerLabel} sign-in failed.`);
      } else {
        setLoginState(data);
        setAddAccountProvider(provider);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "HTTP 404") {
        setError(
          gt`The running AGY Web App server does not have the login route loaded yet. Restart it with "agy stop && agy start" and refresh.`,
        );
      } else {
        setError(msg);
      }
    }
    setBusyAction(null);
  };

  const handleCancelLogin = async () => {
    if (!loginState?.active) {
      setAddAccountProvider(null);
      setAddProfileName("");
      return;
    }
    setBusyAction("login:cancel");
    try {
      await agyApiRequest<AgyOAuthLoginState>(
        primaryEnvironmentId,
        "/api/agy/account/login/cancel",
        { method: "POST" },
      );
      setLoginState(null);
      setAddAccountProvider(null);
      setAddProfileName("");
      setNotice(gt`Cancelled sign-in.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusyAction(null);
  };

  const handleCopyLoginUrl = async () => {
    const url = loginState?.url;
    if (!url || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLoginUrl(true);
      window.setTimeout(() => setCopiedLoginUrl(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the backend OAuth callback state while a browser login is in progress
  useEffect(() => {
    if (!open || !loginState?.active || !connectionReady) return;
    let cancelled = false;
    const poll = () => {
      void agyApiRequest<AgyOAuthLoginState>(primaryEnvironmentId, "/api/agy/account/login")
        .then((data) => {
          if (cancelled) return;
          const providerLabel = data.provider === "codex" ? gt`ChatGPT` : gt`Google`;
          if (data.status === "done") {
            setLoginState(null);
            setAddAccountProvider(null);
            setAddProfileName("");
            if (data.snapshot) {
              commitSnapshot((prev) => mergeSnapshotKeepingQuota(prev, data.snapshot!));
            }
            const label = data.profile?.email
              ? `${data.profile.name} (${data.profile.email})`
              : (data.profile?.name ?? providerLabel);
            setNotice(gt`Added ${providerLabel} account ${label}.`);
            if (!data.snapshot) {
              void agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/limits")
                .then((limits) => {
                  if (!cancelled) commitSnapshot(limits);
                })
                .catch(() => {});
            }
          } else if (data.status === "error") {
            setLoginState(null);
            setError(data.error ?? gt`${providerLabel} sign-in failed.`);
          } else if (data.status === "cancelled" || !data.active) {
            setLoginState(null);
          } else if (data.url && data.url !== loginState.url) {
            setLoginState(data);
          }
        })
        .catch(() => {
          // keep polling transiently
        });
    };
    const timer = window.setInterval(poll, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, loginState?.active, loginState?.url, connectionReady, primaryEnvironmentId, gt]);

  const activeGoogleName = snapshot?.active.gemini ?? snapshot?.active_profile ?? null;
  const activeGoogleRow = snapshot?.accounts.google.find((row) => row.name === activeGoogleName);
  const activeLowestPct = lowestAccountPct(activeGoogleRow);
  const activeCodexName = snapshot?.active.gpt ?? null;
  const activeCodexRow =
    snapshot?.accounts.codex.find((row) => row.name === activeCodexName) ??
    snapshot?.accounts.codex[0];
  const activeCodexLowestPct = lowestAccountPct(activeCodexRow);
  const codexResetCreditsTotal =
    typeof snapshot?.codex_reset_credits_total === "number"
      ? snapshot.codex_reset_credits_total
      : (snapshot?.accounts.codex.reduce(
          (sum, row) => sum + (row.reset_credits?.available_count ?? 0),
          0,
        ) ?? 0);

  const spendUpdatedLabel = spend
    ? new Date(spend.updatedAtMs).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : null;

  const spendWindowOptions: ReadonlyArray<{
    readonly days: AgySpendWindowDays;
    readonly label: string;
  }> = [
    { days: 1, label: gt`Today` },
    { days: 4, label: gt`4d` },
    { days: 7, label: gt`7d` },
    { days: 30, label: gt`30d` },
  ];

  const tabs = [
    { id: "limits", label: gt`Limits`, icon: GaugeIcon },
    { id: "spend", label: gt`API Spend`, icon: DollarSignIcon },
    { id: "accounts", label: gt`Account Switcher`, icon: UsersIcon },
    { id: "drain", label: gt`Step-by-Step Eating`, icon: LayersIcon },
  ] as const;

  const accountSections = [
    { key: "google", title: gt`Google Accounts (Gemini + Claude)` },
    { key: "codex", title: gt`ChatGPT / Codex Accounts` },
  ] as const;

  return (
    <>
      <button
        type="button"
        onClick={handleOpenDialog}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 max-sm:min-h-11 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/60"
        aria-label={gt`Open AGY Harness (Limits, API Spend, Account Switcher & Step-by-Step Eating)`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              snapshot === null
                ? "bg-muted-foreground/50"
                : snapshot.auto_drain
                  ? "bg-success"
                  : "bg-warning",
            )}
          />
          <span className="font-semibold tracking-tight text-foreground">
            <T>AGY</T>
          </span>
          <span className="truncate text-muted-foreground">
            {activeGoogleName ?? activeCodexName ?? (loading ? gt`loading…` : gt`pool`)}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {spend ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="rounded bg-primary/10 px-1 py-0.5 font-mono text-2xs font-medium text-primary">
                    {formatCompactUsd(spend.today.costUsd)}
                  </span>
                }
              />
              <TooltipPopup>
                {gt`Today: ${formatUsd(spend.today.costUsd)} · Last ${spend.windowDays}d: ${formatUsd(spend.totals.costUsd)} · Avg: ${formatBlendedPerMillion(spend.totals.blendedPerMillionUsd)} (auto-updates every 30s)`}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {activeLowestPct !== null ? (
            <span className={cn("font-mono text-2xs font-medium", pctTextColor(activeLowestPct))}>
              {Math.round(activeLowestPct)}%
            </span>
          ) : null}
          {activeCodexLowestPct !== null ? (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 font-mono text-2xs font-medium",
                pctTextColor(activeCodexLowestPct),
              )}
            >
              <OpenAI className="size-2.5 shrink-0 text-success" aria-hidden="true" />
              <span>{Math.round(activeCodexLowestPct)}%</span>
            </span>
          ) : null}
          {codexResetCreditsTotal > 0 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="inline-flex items-center gap-0.5 rounded bg-success/15 px-1 py-0.5 font-mono text-2xs font-medium text-success">
                    <RotateCcwIcon className="size-2.5 shrink-0" aria-hidden="true" />
                    <span>{codexResetCreditsTotal}</span>
                  </span>
                }
              />
              <TooltipPopup>
                {codexResetCreditsTotal === 1
                  ? gt`1 ChatGPT usage reset credit available. Click to view or redeem.`
                  : gt`${codexResetCreditsTotal} ChatGPT usage reset credits available. Click to view or redeem.`}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {snapshot?.auto_drain ? (
            <FlameIcon className="size-3.5 text-success" aria-hidden="true" />
          ) : (
            <GaugeIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          )}
        </span>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:pr-6">
              <div>
                <DialogTitle>
                  <span className="flex flex-wrap items-center gap-2 max-sm:pr-6">
                    <FlameIcon className="size-4 text-success" />
                    <span>
                      <T>AGY Harness</T>
                    </span>
                    {snapshot ? (
                      <Badge size="sm" variant={snapshot.auto_drain ? "default" : "secondary"}>
                        {snapshot.auto_drain ? gt`Auto-Drain ON` : gt`Auto-Drain OFF`}
                      </Badge>
                    ) : null}
                  </span>
                </DialogTitle>
                <DialogDescription className="max-sm:sr-only">
                  <T>
                    Live quota limits, instant account switcher, and step-by-step account eating.
                  </T>
                </DialogDescription>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 max-sm:*:flex-1">
                <Button
                  size="sm"
                  variant="default"
                  disabled={busyAction !== null || Boolean(loginState?.active)}
                  onClick={() => handleOpenAddAccount("google")}
                >
                  <UserPlusIcon className="size-3.5" />
                  <span>{loginState?.active ? gt`Signing in…` : gt`Add Google`}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={refreshingLimits}
                  onClick={() => void refreshLimits()}
                >
                  <RefreshCwIcon className={cn("size-3.5", refreshingLimits && "animate-spin")} />
                  <span>{refreshingLimits ? gt`Refreshing…` : gt`Refresh limits`}</span>
                </Button>
              </div>
            </div>
          </DialogHeader>

          <DialogPanel>
            <div className="space-y-4 max-sm:wrap-anywhere">
              {snapshot && !snapshot.provider_registered ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success/30 bg-success/10 p-3 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-medium text-foreground">
                      <T>Connect AGY ACP Bridge to AGY</T>
                    </div>
                    <div className="text-muted-foreground">
                      <T>
                        Registers <code>agy acp-bridge</code> as a native provider so threads
                        auto-rollover across accounts and support <code>/limits</code> &amp;{" "}
                        <code>/account</code>.
                      </T>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    disabled={busyAction === "ensure"}
                    onClick={() => void handleEnsureProvider()}
                  >
                    <PlugZapIcon className="size-3.5" />
                    <span>{busyAction === "ensure" ? gt`Enabling…` : gt`Enable AGY Provider`}</span>
                  </Button>
                </div>
              ) : null}

              {addAccountProvider !== null || loginState?.active ? (
                <div className="space-y-3 rounded-lg border border-primary/35 bg-primary/5 p-3.5 text-xs">
                  {(() => {
                    const activeProvider = loginState?.active
                      ? loginState.provider
                      : (addAccountProvider ?? "google");
                    const isGoogle = activeProvider === "google";
                    const isStarting = busyAction === `login:${activeProvider}`;
                    return (
                      <>
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 font-semibold text-foreground">
                              {isGoogle ? (
                                <GeminiIcon className="size-3.5 shrink-0" />
                              ) : (
                                <OpenAI className="size-3.5 shrink-0 text-success" />
                              )}
                              <span>
                                {isGoogle
                                  ? gt`Add Extra Google Account (Safe OAuth)`
                                  : gt`Add Extra ChatGPT Account (Safe OAuth)`}
                              </span>
                            </div>
                            <ul className="space-y-0.5 text-2xs text-muted-foreground">
                              <li className="text-success">
                                {isGoogle
                                  ? gt`Isolated profile. Never touches existing accounts or Android Studio.`
                                  : gt`Isolated profile. Never touches existing accounts or Codex CLI.`}
                              </li>
                              <li>
                                {isGoogle
                                  ? gt`Forces Google account picker and blocks duplicate emails.`
                                  : gt`Opens ChatGPT OAuth sign-in and blocks duplicate emails.`}
                              </li>
                              <li>
                                <T>Keeps your current chat and active account untouched.</T>
                              </li>
                            </ul>
                          </div>
                          {!loginState?.active ? (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={gt`Close add account panel`}
                              onClick={() => setAddAccountProvider(null)}
                            >
                              <XIcon className="size-3.5" />
                            </Button>
                          ) : null}
                        </div>

                        {loginState?.active ? (
                          <div className="space-y-2.5 border-t border-border/60 pt-2.5">
                            <div className="flex items-center gap-2 font-medium text-foreground">
                              <Loader2Icon className="size-3.5 shrink-0 animate-spin text-primary" />
                              <span>
                                {isGoogle
                                  ? gt`Waiting for Google sign-in in your browser…`
                                  : gt`Waiting for ChatGPT sign-in in your browser…`}
                              </span>
                            </div>
                            {loginState.url ? (
                              <div className="space-y-1.5">
                                <div className="text-2xs text-muted-foreground">
                                  <T>
                                    OAuth URL (copy into another browser profile or incognito if
                                    needed):
                                  </T>
                                </div>
                                <div className="max-h-16 overflow-x-auto break-all rounded-md border border-border/70 bg-background/80 px-2.5 py-1.5 font-mono text-2xs text-foreground select-all">
                                  {loginState.url}
                                </div>
                              </div>
                            ) : null}
                            <div className="flex flex-wrap items-center gap-1.5">
                              {loginState.url ? (
                                <a
                                  href={loginState.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                                >
                                  <ExternalLinkIcon className="size-3.5" />
                                  <span>
                                    <T>Open Sign-In</T>
                                  </span>
                                </a>
                              ) : null}
                              {loginState.url ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void handleCopyLoginUrl()}
                                >
                                  {copiedLoginUrl ? (
                                    <CheckIcon className="size-3.5 text-success" />
                                  ) : (
                                    <CopyIcon className="size-3.5" />
                                  )}
                                  <span>{copiedLoginUrl ? gt`Copied` : gt`Copy link`}</span>
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busyAction === "login:cancel"}
                                onClick={() => void handleCancelLogin()}
                              >
                                <XIcon className="size-3.5" />
                                <span>
                                  <T>Cancel Login</T>
                                </span>
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <form
                            className="space-y-2.5 border-t border-border/60 pt-2.5"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void handleStartSafeLogin(activeProvider, addProfileName);
                            }}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <label
                                htmlFor="agy-add-profile-name"
                                className="shrink-0 font-medium text-foreground"
                              >
                                <T>Profile name:</T>
                              </label>
                              <input
                                id="agy-add-profile-name"
                                type="text"
                                value={addProfileName}
                                onChange={(event) => setAddProfileName(event.target.value)}
                                placeholder={gt`Optional (leave blank to auto-name from email)`}
                                disabled={isStarting}
                                className="h-8 min-w-0 flex-1 max-sm:h-11 max-sm:text-base sm:min-w-48 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button size="sm" type="submit" disabled={busyAction !== null}>
                                {isStarting ? (
                                  <Loader2Icon className="size-3.5 animate-spin" />
                                ) : (
                                  <ExternalLinkIcon className="size-3.5" />
                                )}
                                <span>
                                  {isStarting ? gt`Opening browser…` : gt`Start Safe Browser Login`}
                                </span>
                              </Button>
                              <Button
                                size="sm"
                                type="button"
                                variant="ghost"
                                disabled={busyAction !== null}
                                onClick={() => setAddAccountProvider(null)}
                              >
                                <T>Cancel</T>
                              </Button>
                            </div>
                          </form>
                        )}
                      </>
                    );
                  })()}
                </div>
              ) : null}

              {error ? (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </div>
              ) : null}
              {notice ? (
                <div className="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-success">
                  {notice}
                </div>
              ) : null}

              <div className="grid grid-cols-2 items-stretch gap-1 rounded-lg bg-muted/60 p-1 sm:flex">
                {tabs.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={tab === id}
                    onClick={() => setTab(id)}
                    className={cn(
                      "flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1 py-1.5 max-sm:min-h-11 sm:px-3 text-xs font-medium transition-colors",
                      tab === id
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5 shrink-0" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              {tab === "limits" ? (
                <div className="space-y-4">
                  {snapshot?.shared_quota && snapshot.shared_quota.groups.length > 0 ? (
                    <div className="rounded-lg border border-primary/25 bg-primary/5 p-3">
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <GaugeIcon className="size-3.5 text-primary" />
                          <span className="text-xs font-semibold text-foreground">
                            <T>Shared Total</T>
                          </span>
                        </div>
                        <Badge size="sm" variant="secondary">
                          {snapshot.shared_quota.ready === snapshot.shared_quota.total ? (
                            <T>
                              <Var>{snapshot.shared_quota.ready}</Var> accounts
                            </T>
                          ) : (
                            <T>
                              <Var>{snapshot.shared_quota.ready}</Var>/
                              <Var>{snapshot.shared_quota.total}</Var> accounts ready
                            </T>
                          )}
                        </Badge>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {snapshot.shared_quota.groups.map((group) => (
                          <div
                            key={`shared:${group.label}`}
                            className="rounded-md border border-border/50 bg-background/70 p-2.5 text-xs"
                          >
                            <div className="mb-1.5 flex items-center gap-1.5 font-medium text-foreground">
                              {renderQuotaGroupIcon(group.label)}
                              <span>{group.label}</span>
                            </div>
                            <div className="space-y-1.5">
                              {group.buckets.map((bucket) => {
                                const pct = Math.max(0, Math.min(100, bucket.avg * 100));
                                return (
                                  <div key={`shared:${group.label}:${bucket.label}`}>
                                    <div className="mb-0.5 flex items-center justify-between gap-2 text-2xs">
                                      <span className="truncate text-muted-foreground">
                                        {bucket.label || group.label}
                                      </span>
                                      <span className="shrink-0 font-mono">
                                        <span className={pctTextColor(pct)}>
                                          {Math.round(pct)}%
                                        </span>
                                        <span className="ml-1.5 text-muted-foreground">
                                          {bucket.sum.toFixed(2)} / {bucket.count}
                                        </span>
                                      </span>
                                    </div>
                                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                      <div
                                        className={cn(
                                          "h-full rounded-full transition-all",
                                          pctBarColor(pct),
                                        )}
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {spend ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/60 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="inline-flex items-center gap-1 font-medium text-foreground">
                          <DollarSignIcon className="size-3.5 text-primary" />
                          <T>API Spend</T>
                        </span>
                        <span className="font-mono text-foreground">
                          <span className="text-muted-foreground">
                            <T>Today:</T>{" "}
                          </span>
                          <span className="font-semibold text-primary">
                            {formatUsd(spend.today.costUsd)}
                          </span>
                        </span>
                        <span className="font-mono text-foreground">
                          <span className="text-muted-foreground">
                            {spend.windowDays === 1 ? gt`1d:` : gt`${spend.windowDays}d:`}{" "}
                          </span>
                          <span className="font-semibold">{formatUsd(spend.totals.costUsd)}</span>
                        </span>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {formatBlendedPerMillion(spend.totals.blendedPerMillionUsd)}
                        </span>
                        {spendUpdatedLabel ? (
                          <span className="text-2xs text-muted-foreground">
                            · {spendUpdatedLabel}
                          </span>
                        ) : null}
                      </div>
                      <Button size="xs" variant="outline" onClick={() => setTab("spend")}>
                        <T>View breakdown</T>
                      </Button>
                    </div>
                  ) : null}

                  {snapshot?.codex_cli_importable ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success/30 bg-success/10 p-3 text-xs">
                      <div className="flex items-center gap-2">
                        <OpenAI className="size-4 shrink-0 text-success" />
                        <div className="space-y-0.5">
                          <div className="font-medium text-foreground">
                            <T>ChatGPT account found in Codex CLI</T>
                          </div>
                          <div className="text-muted-foreground">
                            <T>
                              Import your local Codex CLI login to track 5-Hour &amp; Weekly ChatGPT
                              limits here.
                            </T>
                          </div>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyAction !== null}
                        onClick={() => void handleImportCodex()}
                      >
                        <DownloadIcon className="size-3.5" />
                        <span>
                          {busyAction === "import-codex" ? gt`Importing…` : gt`Import Codex CLI`}
                        </span>
                      </Button>
                    </div>
                  ) : null}

                  {accountSections.map(({ key, title }) => {
                    const rows = snapshot?.accounts[key] ?? [];
                    if (rows.length === 0) return null;
                    const isWarmingSection = busyAction === `warmup:all:${key}`;
                    return (
                      <div key={key} className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                            {key === "google" ? (
                              <>
                                <GeminiIcon className="size-3.5 shrink-0" />
                                <ClaudeAI className="size-3.5 shrink-0" />
                              </>
                            ) : (
                              <OpenAI className="size-3.5 shrink-0 text-success" />
                            )}
                            <span>{title}</span>
                          </div>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void handleWarmupAccount({ provider: key, all: true, family: "all" })
                            }
                            title={gt`Send a tiny random prompt (~0.01%) to each account in this group to start reset timers`}
                          >
                            {isWarmingSection ? (
                              <Loader2Icon className="size-3 animate-spin" />
                            ) : (
                              <ZapIcon className="size-3" />
                            )}
                            <span>{isWarmingSection ? gt`Warming up…` : gt`Warm up all`}</span>
                          </Button>
                        </div>
                        <div className="space-y-2">
                          {rows.map((row) => {
                            const cooldownEntries = Object.entries(row.cooldowns);
                            const rowKey = `${key}:${row.name}`;
                            const isConfirming = confirmRemoveKey === rowKey;
                            const isRemoving = busyAction === `remove:${rowKey}`;
                            const isWarmingRow = busyAction === `warmup:${key}:${row.name}`;
                            const hasError = Boolean(row.error);
                            const resetCredits = key === "codex" ? row.reset_credits : undefined;
                            const resetCreditCount = resetCredits?.available_count ?? 0;
                            const resetExpiryLabel = formatResetExpiry(
                              resetCredits?.next_expires_at,
                            );
                            const isConfirmingReset =
                              key === "codex" && confirmResetCreditProfile === row.name;
                            const isRedeemingReset = busyAction === `reset-credit:${row.name}`;
                            return (
                              <div
                                key={rowKey}
                                className={cn(
                                  "rounded-lg border p-3",
                                  hasError
                                    ? "border-destructive/40 bg-destructive/5"
                                    : "border-border/70 bg-card/50",
                                )}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-2 max-sm:flex-wrap">
                                    <span className="font-mono text-xs text-muted-foreground">
                                      #{row.index}
                                    </span>
                                    <span className="text-sm font-medium text-foreground">
                                      {row.name}
                                    </span>
                                    {row.email ? (
                                      <span className="truncate text-xs text-muted-foreground">
                                        {row.email}
                                      </span>
                                    ) : null}
                                    {row.tier ? (
                                      <Badge size="sm" variant="secondary">
                                        {row.tier}
                                      </Badge>
                                    ) : null}
                                    {resetCreditCount > 0 ? (
                                      <Tooltip>
                                        <TooltipTrigger
                                          render={
                                            <span className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
                                              <RotateCcwIcon className="size-3 shrink-0" />
                                              <span>
                                                {resetCreditCount === 1
                                                  ? gt`1 reset credit`
                                                  : gt`${resetCreditCount} reset credits`}
                                              </span>
                                            </span>
                                          }
                                        />
                                        <TooltipPopup>
                                          {[
                                            resetCredits?.next_title ||
                                              gt`ChatGPT usage reset credit`,
                                            resetCredits?.next_description || null,
                                            resetExpiryLabel
                                              ? gt`Expires ${resetExpiryLabel}`
                                              : null,
                                          ]
                                            .filter(Boolean)
                                            .join(" · ")}
                                        </TooltipPopup>
                                      </Tooltip>
                                    ) : null}
                                    {hasError ? (
                                      <Badge size="sm" variant="destructive">
                                        <AlertTriangleIcon className="mr-1 size-3" />
                                        <T>Not working</T>
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {row.active_for.map((fam) => (
                                      <Badge key={fam} size="sm" variant="default">
                                        <T>
                                          ACTIVE:<Var>{fam.toUpperCase()}</Var>
                                        </T>
                                      </Badge>
                                    ))}
                                    {cooldownEntries.map(([fam, cd]) => (
                                      <Badge key={fam} size="sm" variant="destructive">
                                        <T>
                                          COOLDOWN:<Var>{fam}</Var> (
                                          <Var>{Math.max(1, Math.ceil(cd.remaining_sec / 60))}</Var>
                                          m)
                                        </T>
                                      </Badge>
                                    ))}
                                    {!hasError ? (
                                      <Button
                                        size="xs"
                                        variant="outline"
                                        disabled={busyAction !== null}
                                        onClick={() =>
                                          void handleWarmupAccount({
                                            profile: row.name,
                                            provider: key,
                                            family: key === "codex" ? "gpt" : "all",
                                          })
                                        }
                                        title={gt`Manually warm up ${row.name} with a tiny random prompt (~0.01% quota)`}
                                      >
                                        {isWarmingRow ? (
                                          <Loader2Icon className="size-3 animate-spin" />
                                        ) : (
                                          <ZapIcon className="size-3" />
                                        )}
                                        <span>{isWarmingRow ? gt`Warming…` : gt`Warm up`}</span>
                                      </Button>
                                    ) : null}
                                    {isConfirming ? (
                                      <div className="flex items-center gap-1">
                                        <Button
                                          size="xs"
                                          variant="destructive"
                                          disabled={busyAction !== null}
                                          onClick={() => void handleRemoveAccount(key, row.name)}
                                        >
                                          <span>{isRemoving ? gt`Removing…` : gt`Confirm`}</span>
                                        </Button>
                                        <Button
                                          size="xs"
                                          variant="ghost"
                                          disabled={busyAction !== null}
                                          onClick={() => setConfirmRemoveKey(null)}
                                        >
                                          <T>Cancel</T>
                                        </Button>
                                      </div>
                                    ) : (
                                      <Button
                                        size={hasError ? "xs" : "icon-xs"}
                                        variant={hasError ? "destructive-outline" : "ghost"}
                                        disabled={busyAction !== null}
                                        onClick={() => setConfirmRemoveKey(rowKey)}
                                        aria-label={gt`Remove account ${row.name}`}
                                        title={gt`Remove account ${row.name}`}
                                      >
                                        <Trash2Icon className="size-3.5" />
                                        {hasError ? (
                                          <span>
                                            <T>Remove</T>
                                          </span>
                                        ) : null}
                                      </Button>
                                    )}
                                  </div>
                                </div>

                                {row.error ? (
                                  <div className="mt-2 text-xs text-destructive">{row.error}</div>
                                ) : row.groups.length === 0 ? (
                                  <div className="mt-2 text-xs text-muted-foreground">
                                    {refreshingLimits
                                      ? gt`Fetching live quota…`
                                      : gt`Click Refresh limits to load live quota bars.`}
                                  </div>
                                ) : (
                                  <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                                    {row.groups.map((group) => (
                                      <div
                                        key={group.label}
                                        className="rounded-md bg-muted/40 p-2 text-xs"
                                      >
                                        <div className="mb-1.5 flex items-center gap-1.5 font-medium text-foreground">
                                          {renderQuotaGroupIcon(group.label)}
                                          <span>{group.label}</span>
                                        </div>
                                        <div className="space-y-1.5">
                                          {group.buckets.map((bucket) => {
                                            const pct = bucket.pct;
                                            return (
                                              <div key={`${group.label}:${bucket.label}`}>
                                                <div className="mb-0.5 flex items-center justify-between gap-2 text-2xs">
                                                  <span className="truncate text-muted-foreground">
                                                    {bucket.label || group.label}
                                                  </span>
                                                  <span className="shrink-0 font-mono">
                                                    <span className={pctTextColor(pct)}>
                                                      {pct !== null ? `${Math.round(pct)}%` : "?"}
                                                    </span>
                                                    {bucket.reset ? (
                                                      <span className="ml-1.5 text-muted-foreground">
                                                        {bucket.reset}
                                                      </span>
                                                    ) : null}
                                                  </span>
                                                </div>
                                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                                  <div
                                                    className={cn(
                                                      "h-full rounded-full transition-all",
                                                      pctBarColor(pct),
                                                    )}
                                                    style={{
                                                      width: `${Math.max(0, Math.min(100, pct ?? 0))}%`,
                                                    }}
                                                  />
                                                </div>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {key === "codex" && !hasError && resetCreditCount > 0 ? (
                                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-success/30 bg-success/10 px-2.5 py-2 text-xs">
                                    <div className="min-w-0 space-y-0.5">
                                      <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                                        <RotateCcwIcon className="size-3.5 shrink-0 text-success" />
                                        <span>
                                          {resetCredits?.next_title || gt`Usage reset available`}
                                        </span>
                                        {resetCredits?.limit_reached ? (
                                          <Badge size="sm" variant="default">
                                            <T>Limit reached</T>
                                          </Badge>
                                        ) : null}
                                      </div>
                                      <div className="text-2xs text-muted-foreground">
                                        {resetCredits?.next_description ? (
                                          <span>{resetCredits.next_description}</span>
                                        ) : (
                                          <T>Redeem 1 credit to immediately clear rate limits.</T>
                                        )}
                                        {resetExpiryLabel ? (
                                          <span>
                                            {" "}
                                            ·{" "}
                                            <T>
                                              Expires <Var>{resetExpiryLabel}</Var>
                                            </T>
                                          </span>
                                        ) : null}
                                      </div>
                                    </div>
                                    {isConfirmingReset ? (
                                      <div className="flex shrink-0 items-center gap-1">
                                        <Button
                                          size="xs"
                                          variant="default"
                                          disabled={busyAction !== null}
                                          onClick={() =>
                                            void handleConsumeResetCredit(
                                              row.name,
                                              resetCredits?.next_credit_id,
                                            )
                                          }
                                        >
                                          {isRedeemingReset ? (
                                            <Loader2Icon className="size-3 animate-spin" />
                                          ) : (
                                            <RotateCcwIcon className="size-3" />
                                          )}
                                          <span>
                                            {isRedeemingReset ? gt`Resetting…` : gt`Confirm reset`}
                                          </span>
                                        </Button>
                                        <Button
                                          size="xs"
                                          variant="ghost"
                                          disabled={busyAction !== null}
                                          onClick={() => setConfirmResetCreditProfile(null)}
                                        >
                                          <T>Cancel</T>
                                        </Button>
                                      </div>
                                    ) : (
                                      <Button
                                        size="xs"
                                        variant={
                                          resetCredits?.limit_reached ? "default" : "outline"
                                        }
                                        disabled={busyAction !== null}
                                        onClick={() => setConfirmResetCreditProfile(row.name)}
                                      >
                                        <RotateCcwIcon className="size-3" />
                                        <span>
                                          <T>Reset usage</T>
                                        </span>
                                      </Button>
                                    )}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {tab === "spend" ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 rounded-md bg-muted/60 p-0.5">
                      {spendWindowOptions.map((opt) => (
                        <button
                          key={opt.days}
                          type="button"
                          onClick={() => setSpendDays(opt.days)}
                          className={cn(
                            "rounded px-2.5 py-1 max-sm:min-h-10 text-xs font-medium transition-colors",
                            spendDays === opt.days
                              ? "bg-background text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                      <span>
                        <T>Auto-updates every 30s</T>
                        {spendUpdatedLabel ? ` · ${spendUpdatedLabel}` : ""}
                      </span>
                      {spend ? (
                        <Badge
                          size="sm"
                          variant={
                            spend.pricing.status === "unavailable" ? "destructive" : "secondary"
                          }
                          title={
                            spend.pricing.fetchedAt
                              ? gt`Pricing table (${spend.pricing.source}) synced ${spend.pricing.fetchedAt}`
                              : gt`Pricing table (${spend.pricing.source})`
                          }
                        >
                          {spend.pricing.knownModels > 0
                            ? gt`LiteLLM · ${spend.pricing.knownModels} models`
                            : gt`Rates unavailable`}
                        </Badge>
                      ) : null}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={refreshingSpend}
                        onClick={() => void fetchSpend(spendDays, { forceRefresh: true })}
                        title={gt`Re-scan sessions and refresh latest API model pricing`}
                      >
                        <RefreshCwIcon
                          className={cn("size-3", refreshingSpend && "animate-spin")}
                        />
                        <span>{refreshingSpend ? gt`Updating…` : gt`Refresh`}</span>
                      </Button>
                    </div>
                  </div>

                  {spendError ? (
                    <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {spendError}
                    </div>
                  ) : null}

                  {!spend ? (
                    <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 p-6 text-center text-xs text-muted-foreground">
                      {refreshingSpend ? (
                        <span className="inline-flex items-center gap-2">
                          <Loader2Icon className="size-3.5 animate-spin" />
                          <T>Calculating live API spend across all accounts…</T>
                        </span>
                      ) : (
                        <T>No spend data loaded yet.</T>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="rounded-lg border border-primary/30 bg-primary/5 p-2.5">
                          <div className="text-2xs text-muted-foreground">
                            <T>API Cost (w/ cache)</T>
                          </div>
                          <div className="mt-1 font-mono text-base font-semibold text-foreground">
                            {formatUsd(spend.totals.costUsd)}
                          </div>
                          <div className="mt-0.5 font-mono text-2xs text-primary">
                            <T>
                              Today: <Var>{formatUsd(spend.today.costUsd)}</Var>
                            </T>
                          </div>
                        </div>

                        <div className="rounded-lg border border-border/70 bg-card/50 p-2.5">
                          <div className="text-2xs text-muted-foreground">
                            <T>Total Tokens</T>
                          </div>
                          <div className="mt-1 font-mono text-base font-semibold text-foreground">
                            {formatTokens(spend.totals.totalTokens)}
                          </div>
                          <div className="mt-0.5 font-mono text-2xs text-muted-foreground">
                            <T>
                              Cache hit: <Var>{Math.round(spend.totals.cacheHitRate * 100)}</Var>%
                            </T>
                          </div>
                        </div>

                        <div className="rounded-lg border border-border/70 bg-card/50 p-2.5">
                          <div className="text-2xs text-muted-foreground">
                            <T>Blended Rate</T>
                          </div>
                          <div className="mt-1 font-mono text-base font-semibold text-foreground">
                            {formatBlendedPerMillion(spend.totals.blendedPerMillionUsd)}
                          </div>
                          <div className="mt-0.5 font-mono text-2xs text-muted-foreground">
                            <T>
                              <Var>{spend.totals.records.toLocaleString()}</Var> calls
                            </T>
                          </div>
                        </div>

                        <div className="rounded-lg border border-border/70 bg-card/50 p-2.5">
                          <div className="text-2xs text-muted-foreground">
                            <T>Without Caching</T>
                          </div>
                          <div className="mt-1 font-mono text-base font-semibold text-foreground">
                            {formatUsd(spend.totals.uncachedCostUsd)}
                          </div>
                          <div className="mt-0.5 font-mono text-2xs text-success">
                            <T>
                              Saved: <Var>{formatUsd(spend.totals.cacheSavingsUsd)}</Var>
                            </T>
                          </div>
                        </div>
                      </div>

                      {spend.families.length > 0 ? (
                        <div className="space-y-1.5">
                          <div className="text-xs font-semibold text-muted-foreground">
                            <T>By Provider Family</T>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-3">
                            {spend.families.map((fam) => (
                              <div
                                key={fam.family}
                                className="rounded-lg border border-border/70 bg-card/50 p-2.5 text-xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                    {renderSpendFamilyIcon(fam.family)}
                                    <span>{fam.label}</span>
                                  </span>
                                  <span className="font-mono font-semibold text-foreground">
                                    {formatUsd(fam.costUsd)}
                                  </span>
                                </div>
                                <div className="mt-1 flex items-center justify-between gap-2 font-mono text-2xs text-muted-foreground">
                                  <span>{formatTokens(fam.totalTokens)}</span>
                                  <span>{formatBlendedPerMillion(fam.blendedPerMillionUsd)}</span>
                                </div>
                                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                  <div
                                    className={cn(
                                      "h-full rounded-full",
                                      spendFamilyBarColor(fam.family),
                                    )}
                                    style={{
                                      width: `${Math.max(2, Math.min(100, fam.sharePct))}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {spend.daily.length > 0 ? (
                        <div className="rounded-lg border border-border/70 bg-card/50 p-3">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-foreground">
                              <T>Daily API Spend</T>
                            </span>
                            <div className="flex items-center gap-3 text-2xs text-muted-foreground">
                              {(["gemini", "gpt", "claude"] as const).map((fam) => (
                                <span key={fam} className="inline-flex items-center gap-1">
                                  <span
                                    className={cn("size-2 rounded-xs", spendFamilyBarColor(fam))}
                                  />
                                  <span>
                                    {fam === "gemini"
                                      ? gt`Gemini`
                                      : fam === "gpt"
                                        ? gt`GPT`
                                        : gt`Claude`}
                                  </span>
                                </span>
                              ))}
                            </div>
                          </div>
                          {(() => {
                            const maxDayCost = Math.max(
                              ...spend.daily.map((row) => row.costUsd),
                              0.01,
                            );
                            const dense = spend.daily.length > 10;
                            const labelStep = dense ? Math.ceil(spend.daily.length / 6) : 1;
                            return (
                              <div className="flex h-32 items-end gap-1 pt-2">
                                {spend.daily.map((row, idx) => {
                                  const totalPct = (row.costUsd / maxDayCost) * 100;
                                  const showLabel =
                                    !dense ||
                                    idx === 0 ||
                                    idx === spend.daily.length - 1 ||
                                    idx % labelStep === 0;
                                  const rawSegments: ReadonlyArray<{
                                    readonly family: AgySpendFamily;
                                    readonly cost: number;
                                  }> = [
                                    { family: "gemini", cost: row.byFamily.gemini },
                                    { family: "gpt", cost: row.byFamily.gpt },
                                    { family: "claude", cost: row.byFamily.claude },
                                    { family: "other", cost: row.byFamily.other },
                                  ];
                                  const segments = rawSegments.filter((seg) => seg.cost > 0);
                                  return (
                                    <Tooltip key={row.day}>
                                      <TooltipTrigger
                                        render={
                                          <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
                                            {!dense && row.costUsd > 0 ? (
                                              <span className="truncate font-mono text-3xs text-muted-foreground">
                                                {formatCompactUsd(row.costUsd)}
                                              </span>
                                            ) : null}
                                            <div className="flex w-full flex-1 items-end">
                                              <div
                                                className="flex w-full flex-col-reverse overflow-hidden rounded-t-sm bg-muted/40"
                                                style={{
                                                  height:
                                                    row.costUsd > 0
                                                      ? `${Math.max(4, totalPct)}%`
                                                      : "2px",
                                                }}
                                              >
                                                {segments.map((seg) => (
                                                  <div
                                                    key={seg.family}
                                                    className={cn(
                                                      "w-full",
                                                      spendFamilyBarColor(seg.family),
                                                    )}
                                                    style={{
                                                      height: `${(seg.cost / row.costUsd) * 100}%`,
                                                    }}
                                                  />
                                                ))}
                                              </div>
                                            </div>
                                            <span className="h-3.5 truncate font-mono text-3xs text-muted-foreground">
                                              {showLabel ? formatDayShort(row.day) : ""}
                                            </span>
                                          </div>
                                        }
                                      />
                                      <TooltipPopup>
                                        {gt`${formatDayShort(row.day)}: ${formatUsd(row.costUsd)} (${formatTokens(row.totalTokens)} tokens)`}
                                      </TooltipPopup>
                                    </Tooltip>
                                  );
                                })}
                              </div>
                            );
                          })()}
                        </div>
                      ) : null}

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-muted-foreground">
                          <span>
                            <T>By Model</T>
                          </span>
                          <span className="font-mono text-2xs font-normal">
                            {spend.sinceDay} → {spend.untilDay} ({spend.timeZone})
                          </span>
                        </div>
                        {spend.models.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 p-4 text-center text-xs text-muted-foreground">
                            <T>No token usage recorded in this time window.</T>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {(() => {
                              const maxModelCost = Math.max(
                                ...spend.models.map((m) => m.costUsd),
                                0.0001,
                              );
                              return spend.models.map((item) => {
                                const widthPct =
                                  item.costUsd > 0
                                    ? Math.max(2, (item.costUsd / maxModelCost) * 100)
                                    : 0;
                                return (
                                  <div
                                    key={`${item.family}:${item.model}`}
                                    className="rounded-md border border-border/60 bg-card/50 px-2.5 py-2 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        {renderSpendFamilyIcon(item.family)}
                                        <span className="truncate font-mono font-medium text-foreground">
                                          {item.model}
                                        </span>
                                        {item.costSource === "unpriced" ? (
                                          <Badge size="sm" variant="secondary">
                                            <T>Unpriced</T>
                                          </Badge>
                                        ) : null}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-3 font-mono text-2xs">
                                        <span className="text-muted-foreground">
                                          {formatTokens(item.totalTokens)}
                                        </span>
                                        <span className="text-muted-foreground">
                                          {formatBlendedPerMillion(item.blendedPerMillionUsd)}
                                        </span>
                                        <span className="min-w-16 text-right text-xs font-semibold text-foreground">
                                          {formatUsd(item.costUsd)}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                                      <div
                                        className={cn(
                                          "h-full rounded-full",
                                          spendFamilyBarColor(item.family),
                                        )}
                                        style={{ width: `${widthPct}%` }}
                                      />
                                    </div>
                                  </div>
                                );
                              });
                            })()}
                          </div>
                        )}
                      </div>

                      <div className="text-2xs text-muted-foreground">
                        <T>
                          Prices auto-sync from the live LiteLLM API pricing table and reflect
                          cached vs. uncached input/output token rates across all AGY profiles,
                          Codex, and Claude sessions.
                        </T>
                        {spend.totals.unpricedRecords > 0 ? (
                          <span className="ml-1 text-warning">
                            <T>
                              (<Var>{spend.totals.unpricedRecords}</Var> calls had no matching
                              rate.)
                            </T>
                          </span>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              {tab === "accounts" ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs">
                    <span>
                      <T>Also sync selected Google account token to Android Studio</T>
                    </span>
                    <Switch
                      size="sm"
                      checked={syncStudio}
                      onCheckedChange={(checked) => setSyncStudio(Boolean(checked))}
                    />
                  </div>

                  {snapshot?.codex_cli_importable ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success/30 bg-success/10 p-3 text-xs">
                      <div className="flex items-center gap-2">
                        <OpenAI className="size-4 shrink-0 text-success" />
                        <span className="font-medium text-foreground">
                          <T>Import ChatGPT login from Codex CLI (~/.codex/auth.json)</T>
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyAction !== null}
                        onClick={() => void handleImportCodex()}
                      >
                        <DownloadIcon className="size-3.5" />
                        <span>
                          {busyAction === "import-codex" ? gt`Importing…` : gt`Import Codex CLI`}
                        </span>
                      </Button>
                    </div>
                  ) : null}

                  {accountSections.map(({ key, title }) => {
                    const rows = snapshot?.accounts[key] ?? [];
                    return (
                      <div key={`acct:${key}`} className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                            {key === "google" ? (
                              <>
                                <GeminiIcon className="size-3.5 shrink-0" />
                                <ClaudeAI className="size-3.5 shrink-0" />
                              </>
                            ) : (
                              <OpenAI className="size-3.5 shrink-0 text-success" />
                            )}
                            <span>{title}</span>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyAction !== null || Boolean(loginState?.active)}
                            onClick={() => handleOpenAddAccount(key)}
                          >
                            <UserPlusIcon className="size-3.5" />
                            <span>
                              {loginState?.active
                                ? gt`Signing in…`
                                : key === "google"
                                  ? gt`Add Google account`
                                  : gt`Add ChatGPT account`}
                            </span>
                          </Button>
                        </div>
                        {rows.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 p-4 text-center text-xs text-muted-foreground">
                            {key === "google" ? (
                              <T>
                                No Google accounts connected yet. Click &ldquo;Add Google
                                account&rdquo; to sign in with Google.
                              </T>
                            ) : (
                              <T>
                                No ChatGPT accounts connected yet. Click &ldquo;Add ChatGPT
                                account&rdquo; or import from Codex CLI.
                              </T>
                            )}
                          </div>
                        ) : null}
                        <div className="space-y-2">
                          {rows.map((row) => {
                            const isActive = row.active_for.length > 0;
                            const isGeminiActive = row.active_for.includes("gemini");
                            const isClaudeActive = row.active_for.includes("claude");
                            const minPct = lowestAccountPct(row);
                            const rowKey = `${key}:${row.name}`;
                            const isConfirming = confirmRemoveKey === rowKey;
                            const isRemoving = busyAction === `remove:${rowKey}`;
                            const isWarmingRow = busyAction === `warmup:${key}:${row.name}`;
                            const hasError = Boolean(row.error);
                            const resetCredits = key === "codex" ? row.reset_credits : undefined;
                            const resetCreditCount = resetCredits?.available_count ?? 0;
                            const resetExpiryLabel = formatResetExpiry(
                              resetCredits?.next_expires_at,
                            );
                            const isConfirmingReset =
                              key === "codex" && confirmResetCreditProfile === row.name;
                            const isRedeemingReset = busyAction === `reset-credit:${row.name}`;
                            return (
                              <div
                                key={rowKey}
                                className={cn(
                                  "flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3",
                                  hasError
                                    ? "border-destructive/40 bg-destructive/5"
                                    : isActive
                                      ? "border-success/50 bg-success/5"
                                      : "border-border/70 bg-card/50",
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm font-medium">{row.name}</span>
                                    {minPct !== null ? (
                                      <span
                                        className={cn(
                                          "font-mono text-xs font-medium",
                                          pctTextColor(minPct),
                                        )}
                                      >
                                        <T>
                                          <Var>{Math.round(minPct)}</Var>% min
                                        </T>
                                      </span>
                                    ) : null}
                                    {row.active_for.map((fam) => (
                                      <Badge key={fam} size="sm" variant="default">
                                        <T>
                                          ACTIVE:<Var>{fam.toUpperCase()}</Var>
                                        </T>
                                      </Badge>
                                    ))}
                                    {resetCreditCount > 0 ? (
                                      <Tooltip>
                                        <TooltipTrigger
                                          render={
                                            <span className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-2xs font-medium text-success">
                                              <RotateCcwIcon className="size-3 shrink-0" />
                                              <span>
                                                {resetCreditCount === 1
                                                  ? gt`1 reset credit`
                                                  : gt`${resetCreditCount} reset credits`}
                                              </span>
                                            </span>
                                          }
                                        />
                                        <TooltipPopup>
                                          {[
                                            resetCredits?.next_title ||
                                              gt`ChatGPT usage reset credit`,
                                            resetCredits?.next_description || null,
                                            resetExpiryLabel
                                              ? gt`Expires ${resetExpiryLabel}`
                                              : null,
                                          ]
                                            .filter(Boolean)
                                            .join(" · ")}
                                        </TooltipPopup>
                                      </Tooltip>
                                    ) : null}
                                    {hasError ? (
                                      <Badge size="sm" variant="destructive">
                                        <T>Not working</T>
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className="truncate text-xs text-muted-foreground">
                                    {row.email ||
                                      (key === "google"
                                        ? gt`Google Antigravity account`
                                        : gt`ChatGPT / Codex account`)}
                                    {row.tier ? ` · ${row.tier}` : ""}
                                  </div>
                                  {row.error ? (
                                    <div className="mt-1 text-2xs text-destructive">
                                      {row.error}
                                    </div>
                                  ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {!hasError ? (
                                    <>
                                      {key === "google" ? (
                                        <>
                                          <Button
                                            size="xs"
                                            variant={isGeminiActive ? "secondary" : "outline"}
                                            disabled={busyAction !== null}
                                            onClick={() =>
                                              void handleSwitchAccount(row.name, "gemini")
                                            }
                                            title={gt`Use ${row.name} for Gemini only (keeps Claude on its own account)`}
                                          >
                                            <GeminiIcon className="size-3 shrink-0" />
                                            <span>
                                              <T>Gemini</T>
                                            </span>
                                          </Button>
                                          <Button
                                            size="xs"
                                            variant={isClaudeActive ? "secondary" : "outline"}
                                            disabled={busyAction !== null}
                                            onClick={() =>
                                              void handleSwitchAccount(row.name, "claude")
                                            }
                                            title={gt`Use ${row.name} for Claude only (keeps Gemini on its own account)`}
                                          >
                                            <ClaudeAI className="size-3 shrink-0 text-[#d97757]" />
                                            <span>
                                              <T>Claude</T>
                                            </span>
                                          </Button>
                                          <Button
                                            size="xs"
                                            variant={
                                              isGeminiActive && isClaudeActive
                                                ? "secondary"
                                                : "default"
                                            }
                                            disabled={busyAction !== null}
                                            onClick={() =>
                                              void handleSwitchAccount(row.name, "all")
                                            }
                                          >
                                            {isGeminiActive && isClaudeActive ? (
                                              <CheckIcon className="size-3" />
                                            ) : null}
                                            <span>
                                              <T>Both</T>
                                            </span>
                                          </Button>
                                        </>
                                      ) : (
                                        <>
                                          <Button
                                            size="sm"
                                            variant={isActive ? "secondary" : "default"}
                                            disabled={busyAction !== null}
                                            onClick={() =>
                                              void handleSwitchAccount(row.name, "gpt")
                                            }
                                          >
                                            {isActive ? <CheckIcon className="size-3.5" /> : null}
                                            <span>{isActive ? gt`Re-apply` : gt`Use account`}</span>
                                          </Button>
                                          {resetCreditCount > 0 ? (
                                            isConfirmingReset ? (
                                              <div className="flex items-center gap-1">
                                                <Button
                                                  size="xs"
                                                  variant="default"
                                                  disabled={busyAction !== null}
                                                  onClick={() =>
                                                    void handleConsumeResetCredit(
                                                      row.name,
                                                      resetCredits?.next_credit_id,
                                                    )
                                                  }
                                                >
                                                  {isRedeemingReset ? (
                                                    <Loader2Icon className="size-3 animate-spin" />
                                                  ) : (
                                                    <RotateCcwIcon className="size-3" />
                                                  )}
                                                  <span>
                                                    {isRedeemingReset
                                                      ? gt`Resetting…`
                                                      : gt`Confirm reset`}
                                                  </span>
                                                </Button>
                                                <Button
                                                  size="xs"
                                                  variant="ghost"
                                                  disabled={busyAction !== null}
                                                  onClick={() => setConfirmResetCreditProfile(null)}
                                                >
                                                  <T>Cancel</T>
                                                </Button>
                                              </div>
                                            ) : (
                                              <Button
                                                size="xs"
                                                variant={
                                                  resetCredits?.limit_reached
                                                    ? "default"
                                                    : "outline"
                                                }
                                                disabled={busyAction !== null}
                                                onClick={() =>
                                                  setConfirmResetCreditProfile(row.name)
                                                }
                                              >
                                                <RotateCcwIcon className="size-3" />
                                                <span>
                                                  <T>Reset usage</T>
                                                </span>
                                              </Button>
                                            )
                                          ) : null}
                                        </>
                                      )}
                                      <Button
                                        size="xs"
                                        variant="outline"
                                        disabled={busyAction !== null}
                                        onClick={() =>
                                          void handleWarmupAccount({
                                            profile: row.name,
                                            provider: key,
                                            family: key === "codex" ? "gpt" : "all",
                                          })
                                        }
                                        title={gt`Manually warm up ${row.name} with a tiny random prompt (~0.01% quota)`}
                                      >
                                        {isWarmingRow ? (
                                          <Loader2Icon className="size-3 animate-spin" />
                                        ) : (
                                          <ZapIcon className="size-3" />
                                        )}
                                        <span>{isWarmingRow ? gt`Warming…` : gt`Warm up`}</span>
                                      </Button>
                                    </>
                                  ) : null}
                                  {isConfirming ? (
                                    <div className="flex items-center gap-1">
                                      <Button
                                        size="sm"
                                        variant="destructive"
                                        disabled={busyAction !== null}
                                        onClick={() => void handleRemoveAccount(key, row.name)}
                                      >
                                        <span>{isRemoving ? gt`Removing…` : gt`Confirm`}</span>
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={busyAction !== null}
                                        onClick={() => setConfirmRemoveKey(null)}
                                      >
                                        <T>Cancel</T>
                                      </Button>
                                    </div>
                                  ) : (
                                    <Button
                                      size={hasError ? "sm" : "icon-sm"}
                                      variant={hasError ? "destructive-outline" : "ghost"}
                                      disabled={busyAction !== null}
                                      onClick={() => setConfirmRemoveKey(rowKey)}
                                      aria-label={gt`Remove account ${row.name}`}
                                      title={gt`Remove account ${row.name}`}
                                    >
                                      <Trash2Icon className="size-3.5" />
                                      {hasError ? (
                                        <span>
                                          <T>Remove</T>
                                        </span>
                                      ) : null}
                                    </Button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {tab === "drain" && snapshot ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between rounded-lg border border-border/70 bg-card/60 p-3">
                    <div>
                      <div className="text-sm font-medium">
                        <T>Step-by-step account eating (Auto-Drain)</T>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        <T>
                          Gemini, Claude, and ChatGPT eat their queues independently at the same
                          time: if Claude hits the cutoff on account #1 while Gemini still has
                          quota, Claude moves to #2 while Gemini keeps using #1.
                        </T>
                      </div>
                    </div>
                    <Switch
                      checked={snapshot.auto_drain}
                      disabled={busyAction !== null}
                      onCheckedChange={(checked) =>
                        void handleUpdateDrain({ enabled: Boolean(checked) })
                      }
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/60 p-3 text-xs">
                    <div>
                      <div className="font-medium text-foreground">
                        <T>Rollover cutoff threshold</T>
                      </div>
                      <div className="text-muted-foreground">
                        <T>
                          Switch that model family to the next account once remaining quota is at or
                          below this %.
                        </T>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {[0, 5, 10, 15, 20].map((pct) => (
                        <Button
                          key={pct}
                          size="sm"
                          variant={snapshot.cutoff_pct === pct ? "default" : "outline"}
                          disabled={busyAction !== null}
                          onClick={() => void handleUpdateDrain({ cutoff: pct })}
                        >
                          {pct}%
                        </Button>
                      ))}
                    </div>
                  </div>

                  {(
                    [
                      {
                        family: "gemini" as const,
                        title: gt`Gemini Eating Order (top → bottom)`,
                        order: resolveOrderList(snapshot, "gemini"),
                        accounts: snapshot.accounts.google,
                        activeName: snapshot.active.gemini,
                        showResetButton: true,
                      },
                      {
                        family: "claude" as const,
                        title: gt`Claude Eating Order (top → bottom)`,
                        order: resolveOrderList(snapshot, "claude"),
                        accounts: snapshot.accounts.google,
                        activeName: snapshot.active.claude,
                        showResetButton: false,
                      },
                      {
                        family: "gpt" as const,
                        title: gt`ChatGPT / Codex Eating Order (top → bottom)`,
                        order: resolveOrderList(snapshot, "gpt"),
                        accounts: snapshot.accounts.codex,
                        activeName: snapshot.active.gpt,
                        showResetButton: false,
                      },
                    ] as const
                  ).map((queueSection) => {
                    if (queueSection.order.length === 0) return null;
                    return (
                      <div key={queueSection.family} className="space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                            {queueSection.family === "gemini" ? (
                              <GeminiIcon className="size-3.5 shrink-0" />
                            ) : queueSection.family === "claude" ? (
                              <ClaudeAI className="size-3.5 shrink-0 text-[#d97757]" />
                            ) : (
                              <OpenAI className="size-3.5 shrink-0 text-success" />
                            )}
                            <span>{queueSection.title}</span>
                          </div>
                          {queueSection.showResetButton ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busyAction !== null}
                              onClick={() => void handleUpdateDrain({ resetCooldowns: true })}
                            >
                              <RotateCcwIcon className="size-3.5" />
                              <span>
                                <T>Clear cooldowns</T>
                              </span>
                            </Button>
                          ) : null}
                        </div>
                        <div className="space-y-1.5">
                          {queueSection.order.map((name, idx) => {
                            const row = queueSection.accounts.find((a) => a.name === name);
                            const isFamilyActive = queueSection.activeName === name;
                            const familyGroupName =
                              queueSection.family === "gemini"
                                ? "gemini"
                                : queueSection.family === "claude"
                                  ? "claude"
                                  : "chatgpt";
                            const familyGroup = row?.groups.find((g) =>
                              g.label.toLowerCase().includes(familyGroupName),
                            );
                            const familyMinPct = familyGroup
                              ? familyGroup.buckets.reduce<number | null>(
                                  (best, b) =>
                                    typeof b.pct === "number"
                                      ? best === null
                                        ? b.pct
                                        : Math.min(best, b.pct)
                                      : best,
                                  null,
                                )
                              : null;
                            return (
                              <div
                                key={`${queueSection.family}:${name}`}
                                className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/50 px-3 py-2 max-sm:flex-wrap"
                              >
                                <div className="flex min-w-0 items-center gap-2.5 max-sm:flex-wrap">
                                  <span className="font-mono text-xs text-muted-foreground">
                                    #{idx + 1}
                                  </span>
                                  <span className="text-sm font-medium">{name}</span>
                                  {familyMinPct !== null ? (
                                    <span
                                      className={cn(
                                        "font-mono text-xs font-medium",
                                        pctTextColor(familyMinPct),
                                      )}
                                    >
                                      {Math.round(familyMinPct)}%
                                    </span>
                                  ) : null}
                                  {row?.email ? (
                                    <span className="truncate text-xs text-muted-foreground">
                                      {row.email}
                                    </span>
                                  ) : null}
                                  {isFamilyActive ? (
                                    <Badge size="sm" variant="default">
                                      <T>
                                        Eating <Var>{queueSection.family.toUpperCase()}</Var>
                                      </T>
                                    </Badge>
                                  ) : null}
                                </div>
                                <div className="flex items-center gap-1">
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={idx === 0 || busyAction !== null}
                                    onClick={() => handleMoveInQueue(queueSection.family, idx, -1)}
                                    aria-label={gt`Move up`}
                                  >
                                    <ArrowUpIcon className="size-3.5" />
                                  </Button>
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={
                                      idx === queueSection.order.length - 1 || busyAction !== null
                                    }
                                    onClick={() => handleMoveInQueue(queueSection.family, idx, 1)}
                                    aria-label={gt`Move down`}
                                  >
                                    <ArrowDownIcon className="size-3.5" />
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </DialogPanel>

          <DialogFooter>
            <div className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground max-sm:justify-end max-sm:pb-safe">
              <span className="max-sm:hidden">
                <T>
                  In chat: <code>/limits</code> · <code>/account &lt;name&gt;</code> ·{" "}
                  <code>/drain</code>
                </T>
              </span>
              <div className="flex items-center gap-2">
                {snapshot?.provider_registered ? (
                  <Badge size="sm" variant="secondary">
                    <T>AGY Provider Connected</T>
                  </Badge>
                ) : null}
                <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
                  <T>Close</T>
                </Button>
              </div>
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
