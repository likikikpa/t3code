import * as NodeOS from "node:os";

import type { ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  type CodexHomeLayout,
  materializeCodexShadowHome,
} from "../provider/Drivers/CodexHomeLayout.ts";

export const AGY_PINNED_SESSION_MARKER = ":agy:";

const SAFE_PROFILE_RE = /^[A-Za-z0-9._-]+$/;

export class AgyCodexShadowHomeError extends Schema.TaggedError<
  AgyCodexShadowHomeError,
  { readonly brand: unique symbol }
>()("AgyCodexShadowHomeError", {
  profile: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

interface CachedPoolPins {
  readonly poolPath: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly threadAccounts: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

let cachedPoolPins: CachedPoolPins | null = null;

function resolveAgyConfigDir(path: Path.Path, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AGY_CONFIG_DIR?.trim();
  if (override && override.length > 0) {
    return path.resolve(override);
  }
  return path.join(NodeOS.homedir(), ".config", "agy");
}

function isSafeProfileName(value: string): boolean {
  return value.length > 0 && value !== "." && value !== ".." && SAFE_PROFILE_RE.test(value);
}

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function parsePoolThreadAccounts(
  rawText: string,
): Readonly<Record<string, Readonly<Record<string, string>>>> | null {
  const decoded = decodeUnknownJson(rawText);
  if (Option.isNone(decoded)) return null;
  const raw = decoded.value;
  const map: Record<string, Record<string, string>> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const pins = (raw as Record<string, unknown>).thread_accounts;
    if (pins && typeof pins === "object" && !Array.isArray(pins)) {
      for (const [rawThreadId, rawEntry] of Object.entries(pins as Record<string, unknown>)) {
        const tid = rawThreadId.trim();
        if (!tid || !rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
          continue;
        }
        const entry: Record<string, string> = {};
        for (const provider of ["google", "codex"] as const) {
          const candidate = (rawEntry as Record<string, unknown>)[provider];
          if (typeof candidate === "string") {
            const trimmed = candidate.trim();
            if (isSafeProfileName(trimmed)) {
              entry[provider] = trimmed;
            }
          }
        }
        if (Object.keys(entry).length > 0) {
          map[tid] = entry;
        }
      }
    }
  }
  return map;
}

const readThreadAccountsMap = Effect.fn("AgyThreadAccounts.readThreadAccountsMap")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  configDir: string,
) {
  const poolPath = path.join(configDir, "pool.json");
  const stat = yield* fileSystem.stat(poolPath).pipe(Effect.orElseSucceed(() => null));
  if (stat === null) {
    cachedPoolPins = null;
    return {} as Readonly<Record<string, Readonly<Record<string, string>>>>;
  }
  const mtimeMs = Option.match(stat.mtime, {
    onNone: () => 0,
    onSome: (date) => date.getTime(),
  });
  const size = Number(stat.size);

  if (
    cachedPoolPins !== null &&
    cachedPoolPins.poolPath === poolPath &&
    cachedPoolPins.mtimeMs === mtimeMs &&
    cachedPoolPins.size === size
  ) {
    return cachedPoolPins.threadAccounts;
  }

  const rawText = yield* fileSystem.readFileString(poolPath).pipe(Effect.orElseSucceed(() => null));
  if (rawText === null) {
    return {} as Readonly<Record<string, Readonly<Record<string, string>>>>;
  }

  const map = parsePoolThreadAccounts(rawText);
  if (map === null) {
    return {} as Readonly<Record<string, Readonly<Record<string, string>>>>;
  }
  cachedPoolPins = {
    poolPath,
    mtimeMs,
    size,
    threadAccounts: map,
  };
  return map;
});

export function clearAgyThreadAccountCacheForTests(): void {
  cachedPoolPins = null;
}

export const readPinnedCodexAccountForThread = Effect.fn(
  "AgyThreadAccounts.readPinnedCodexAccountForThread",
)(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly threadId: ThreadId | string;
  readonly env?: NodeJS.ProcessEnv;
}) {
  const tid = String(input.threadId).trim();
  if (!tid) return null;
  const configDir = resolveAgyConfigDir(input.path, input.env ?? process.env);
  const pins = yield* readThreadAccountsMap(input.fileSystem, input.path, configDir);
  const profile = pins[tid]?.codex;
  if (!profile || !isSafeProfileName(profile)) {
    return null;
  }
  const authPath = input.path.join(configDir, "codex_profiles", profile, "auth.json");
  const authStat = yield* input.fileSystem.stat(authPath).pipe(Effect.orElseSucceed(() => null));
  return authStat !== null && authStat.type === "File" ? profile : null;
});

export const AGY_SHARED_ACCOUNT_SESSION_MARKER = ":acct:";

export function makePinnedCodexSessionId(
  baseSessionId: ProviderSessionId,
  profile: string,
): ProviderSessionId {
  return `${baseSessionId}${AGY_PINNED_SESSION_MARKER}${profile}` as ProviderSessionId;
}

export function makeSharedCodexAccountSessionId(
  baseSessionId: ProviderSessionId,
  accountId: string,
): ProviderSessionId {
  return `${baseSessionId}${AGY_SHARED_ACCOUNT_SESSION_MARKER}${accountId}` as ProviderSessionId;
}

export function parsePinnedCodexProfile(
  providerSessionId: ProviderSessionId | string,
): string | null {
  const raw = String(providerSessionId);
  const idx = raw.lastIndexOf(AGY_PINNED_SESSION_MARKER);
  if (idx === -1) return null;
  const profile = raw.slice(idx + AGY_PINNED_SESSION_MARKER.length).trim();
  return isSafeProfileName(profile) ? profile : null;
}

/**
 * Reads the active ChatGPT account_id from the shared Codex home (`CODEX_HOME` or `~/.codex`)
 * when an AGY pool is configured, so parallel agents resuming after an account switch open a
 * fresh `codex app-server` immediately instead of landing back on a retiring exhausted server.
 */
export const readSharedCodexAccountIdForSession = Effect.fn(
  "AgyThreadAccounts.readSharedCodexAccountIdForSession",
)(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly env?: NodeJS.ProcessEnv;
}) {
  const env = input.env ?? process.env;
  const configDir = resolveAgyConfigDir(input.path, env);
  const poolStat = yield* input.fileSystem
    .stat(input.path.join(configDir, "pool.json"))
    .pipe(Effect.orElseSucceed(() => null));
  if (poolStat === null || poolStat.type !== "File") {
    return null;
  }
  const codexHomeOverride = env.CODEX_HOME?.trim();
  const authDir =
    codexHomeOverride && codexHomeOverride.length > 0
      ? input.path.resolve(codexHomeOverride)
      : input.path.join(NodeOS.homedir(), ".codex");
  const accountId = yield* readCodexAuthAccountId({
    fileSystem: input.fileSystem,
    path: input.path,
    authDir,
  });
  return accountId !== null && isSafeProfileName(accountId) ? accountId : null;
});

function parseCodexAuthMeta(text: string): {
  readonly accountId: string | null;
  readonly lastRefresh: string | null;
} {
  const decoded = decodeUnknownJson(text);
  if (Option.isNone(decoded)) {
    return { accountId: null, lastRefresh: null };
  }
  const raw = decoded.value;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { accountId: null, lastRefresh: null };
  }
  const parsed = raw as Record<string, unknown>;
  const tokens =
    parsed.tokens && typeof parsed.tokens === "object" && !Array.isArray(parsed.tokens)
      ? (parsed.tokens as Record<string, unknown>)
      : null;
  const accountId =
    tokens && typeof tokens.account_id === "string" && tokens.account_id.trim().length > 0
      ? tokens.account_id.trim()
      : null;
  const lastRefresh =
    typeof parsed.last_refresh === "string" && parsed.last_refresh.trim().length > 0
      ? parsed.last_refresh.trim()
      : null;
  return { accountId, lastRefresh };
}

export const readCodexAuthAccountId = Effect.fn("AgyThreadAccounts.readCodexAuthAccountId")(
  function* (input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly authDir: string;
  }) {
    const authPath = input.path.join(input.authDir, "auth.json");
    const raw = yield* input.fileSystem
      .readFileString(authPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return null;
    return parseCodexAuthMeta(raw).accountId;
  },
);

export const prepareAgyCodexShadowHome = Effect.fn("prepareAgyCodexShadowHome")(function* (input: {
  readonly sharedHomePath: string;
  readonly continuationKey: string;
  readonly profile: string;
  readonly env?: NodeJS.ProcessEnv;
}) {
  if (!isSafeProfileName(input.profile)) {
    return yield* new AgyCodexShadowHomeError({
      profile: input.profile,
      detail: `Invalid AGY Codex profile name: '${input.profile}'.`,
    });
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const envOverride = (input.env ?? process.env).AGY_CONFIG_DIR?.trim();
  const configDir =
    envOverride && envOverride.length > 0
      ? path.resolve(envOverride)
      : path.join(home, ".config", "agy");

  const profileAuthPath = path.join(configDir, "codex_profiles", input.profile, "auth.json");
  const shadowHomePath = path.join(configDir, "codex-shadow", input.profile);
  const shadowAuthPath = path.join(shadowHomePath, "auth.json");

  const profileAuthRaw = yield* fileSystem.readFileString(profileAuthPath).pipe(
    Effect.mapError(
      (cause) =>
        new AgyCodexShadowHomeError({
          profile: input.profile,
          detail: `AGY Codex profile '${input.profile}' is missing auth.json at '${profileAuthPath}': ${cause.message}`,
          cause,
        }),
    ),
  );

  const layout: CodexHomeLayout = {
    mode: "authOverlay",
    sharedHomePath: input.sharedHomePath,
    effectiveHomePath: shadowHomePath,
    continuationKey: input.continuationKey,
  };

  yield* materializeCodexShadowHome(layout).pipe(
    Effect.mapError(
      (cause) =>
        new AgyCodexShadowHomeError({
          profile: input.profile,
          detail: `Failed to materialize AGY Codex shadow home for '${input.profile}': ${cause.message}`,
          cause,
        }),
    ),
  );

  // Preserve newer refreshed tokens if Codex refreshed this shadow home's auth.json in place.
  const existingShadowRaw = yield* fileSystem
    .readFileString(shadowAuthPath)
    .pipe(Effect.orElseSucceed(() => null));

  let writeToShadow = true;
  if (existingShadowRaw !== null) {
    if (existingShadowRaw === profileAuthRaw) {
      writeToShadow = false;
    } else {
      const profileMeta = parseCodexAuthMeta(profileAuthRaw);
      const shadowMeta = parseCodexAuthMeta(existingShadowRaw);
      if (
        profileMeta.accountId !== null &&
        shadowMeta.accountId === profileMeta.accountId &&
        shadowMeta.lastRefresh !== null &&
        (profileMeta.lastRefresh === null || shadowMeta.lastRefresh > profileMeta.lastRefresh)
      ) {
        writeToShadow = false;
        yield* fileSystem
          .writeFileString(profileAuthPath, existingShadowRaw)
          .pipe(Effect.andThen(fileSystem.chmod(profileAuthPath, 0o600)), Effect.ignoreCause);
      }
    }
  }

  if (writeToShadow) {
    yield* fileSystem.writeFileString(shadowAuthPath, profileAuthRaw).pipe(
      Effect.mapError(
        (cause) =>
          new AgyCodexShadowHomeError({
            profile: input.profile,
            detail: `Failed to write AGY Codex shadow auth.json for '${input.profile}': ${cause.message}`,
            cause,
          }),
      ),
    );
    yield* fileSystem.chmod(shadowAuthPath, 0o600).pipe(Effect.ignoreCause);
  }

  return layout;
});
