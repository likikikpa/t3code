import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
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
import { useEffect, useState } from "react";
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
  readonly codex_cli_importable?: boolean;
  readonly installed?: boolean;
  readonly agy_bin?: string;
  readonly provider_registered?: boolean;
  readonly provider_instance_id?: string;
  readonly studio_synced?: boolean;
  readonly warmup?: AgyWarmupSummary;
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

type AgyTab = "limits" | "accounts" | "drain";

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

function mergeSnapshotKeepingQuota(prev: AgySnapshot | null, data: AgySnapshot): AgySnapshot {
  if (!prev) return data;
  const mergeRows = (
    prevRows: ReadonlyArray<AgyAccountRow>,
    nextRows: ReadonlyArray<AgyAccountRow>,
  ): ReadonlyArray<AgyAccountRow> => {
    const prevByName = new Map(prevRows.map((row) => [row.name, row]));
    return nextRows.map((row) => {
      const existing = prevByName.get(row.name);
      if (!existing || row.groups.length > 0 || row.error) return row;
      return {
        ...row,
        groups: existing.groups,
        error: existing.error,
        reason: existing.reason,
      };
    });
  };
  const nextShared =
    data.shared_quota && data.shared_quota.groups.length > 0
      ? data.shared_quota
      : prev.shared_quota;
  return {
    ...data,
    accounts: {
      google: mergeRows(prev.accounts.google, data.accounts.google),
      codex: mergeRows(prev.accounts.codex, data.accounts.codex),
    },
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
  const [snapshot, setSnapshot] = useState<AgySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshingLimits, setRefreshingLimits] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncStudio, setSyncStudio] = useState(false);
  const [addAccountProvider, setAddAccountProvider] = useState<"google" | "codex" | null>(null);
  const [addProfileName, setAddProfileName] = useState("");
  const [loginState, setLoginState] = useState<AgyOAuthLoginState | null>(null);
  const [copiedLoginUrl, setCopiedLoginUrl] = useState(false);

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
        setSnapshot(data);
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

  const handleOpenDialog = () => {
    setOpen(true);
    setConfirmRemoveKey(null);
    void refreshLimits();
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
              setSnapshot((prev) => mergeSnapshotKeepingQuota(prev, data.snapshot!));
            }
            const label = data.profile?.email
              ? `${data.profile.name} (${data.profile.email})`
              : (data.profile?.name ?? providerLabel);
            setNotice(gt`Added ${providerLabel} account ${label}.`);
            if (!data.snapshot) {
              void agyApiRequest<AgySnapshot>(primaryEnvironmentId, "/api/agy/limits")
                .then((limits) => {
                  if (!cancelled) setSnapshot(limits);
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

  const tabs = [
    { id: "limits", label: gt`Limits`, icon: GaugeIcon },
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
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/60"
        aria-label={gt`Open AGY Harness (Limits, Account Switcher & Step-by-Step Eating)`}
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
            <div className="flex items-center justify-between gap-3 pr-6">
              <div>
                <DialogTitle>
                  <span className="flex items-center gap-2">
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
                <DialogDescription>
                  <T>
                    Live quota limits, instant account switcher, and step-by-step account eating.
                  </T>
                </DialogDescription>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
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
            <div className="space-y-4">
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
                                className="h-8 min-w-48 flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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

              <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-1">
                {tabs.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTab(id)}
                    className={cn(
                      "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                      tab === id
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" />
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
                                  <div className="flex min-w-0 items-center gap-2">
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
                                    {hasError ? (
                                      <Badge size="sm" variant="destructive">
                                        <AlertTriangleIcon className="mr-1 size-3" />
                                        <T>Not working</T>
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className="flex items-center gap-1.5">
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
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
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
                                        <Button
                                          size="sm"
                                          variant={isActive ? "secondary" : "default"}
                                          disabled={busyAction !== null}
                                          onClick={() => void handleSwitchAccount(row.name, "gpt")}
                                        >
                                          {isActive ? <CheckIcon className="size-3.5" /> : null}
                                          <span>{isActive ? gt`Re-apply` : gt`Use account`}</span>
                                        </Button>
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
                    <div className="flex items-center gap-1">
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
                                className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/50 px-3 py-2"
                              >
                                <div className="flex min-w-0 items-center gap-2.5">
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
            <div className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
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
