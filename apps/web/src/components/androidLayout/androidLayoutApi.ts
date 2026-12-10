import type { EnvironmentId } from "@t3tools/contracts";
import { readPreparedConnection } from "../../state/session";

export interface AndroidDeviceSummary {
  readonly serial: string;
  readonly state: string;
  readonly model: string | null;
  readonly product: string | null;
  readonly device: string | null;
}

export interface AndroidDevicesResponse {
  readonly adbAvailable: boolean;
  readonly adbPath: string | null;
  readonly devices: ReadonlyArray<AndroidDeviceSummary>;
}

export interface AndroidViewBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface AndroidViewNode {
  readonly id: string;
  readonly index: number;
  readonly className: string;
  readonly shortClass: string;
  readonly packageName: string;
  readonly resourceId: string;
  readonly shortId: string;
  readonly text: string;
  readonly contentDesc: string;
  readonly hint: string;
  readonly clickable: boolean;
  readonly enabled: boolean;
  readonly focusable: boolean;
  readonly focused: boolean;
  readonly scrollable: boolean;
  readonly selected: boolean;
  readonly checkable: boolean;
  readonly checked: boolean;
  readonly bounds: AndroidViewBounds;
  readonly children: ReadonlyArray<AndroidViewNode>;
}

export interface AndroidScreenSnapshot {
  readonly serial: string;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly capturedAt: string;
  readonly screenshotDataUrl: string;
  readonly focusedPackage: string | null;
  readonly focusedActivity: string | null;
  readonly root: AndroidViewNode | null;
  readonly nodeCount: number;
  readonly hierarchyError: string | null;
}

export type AndroidInputAction = "tap" | "swipe" | "key" | "text";

export interface AndroidInputRequest {
  readonly serial: string;
  readonly action: AndroidInputAction;
  readonly x?: number;
  readonly y?: number;
  readonly x2?: number;
  readonly y2?: number;
  readonly durationMs?: number;
  readonly keycode?: number;
  readonly text?: string;
}

export type AndroidSourceMatchKind =
  | "xml-id"
  | "xml-text"
  | "xml-include"
  | "strings-xml"
  | "kotlin-id"
  | "compose-tag"
  | "compose-text"
  | "activity";

export type AndroidSourceMatchConfidence = "high" | "medium" | "low";

export interface AndroidSourceMatch {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly kind: AndroidSourceMatchKind;
  readonly confidence: AndroidSourceMatchConfidence;
  readonly symbol: string;
  readonly snippet: string;
  readonly score?: number;
  readonly reason?: string;
}

export interface AndroidResolveRequest {
  readonly cwd: string;
  readonly resourceId?: string;
  readonly text?: string;
  readonly contentDesc?: string;
  readonly hint?: string;
  readonly className?: string;
  readonly packageName?: string;
  readonly activityName?: string;
  readonly ancestorIds?: ReadonlyArray<string>;
  readonly siblingTexts?: ReadonlyArray<string>;
  readonly descendantTexts?: ReadonlyArray<string>;
  readonly nearbyTexts?: ReadonlyArray<string>;
  readonly inCompose?: boolean;
}

export type AndroidDeviceActionKind =
  | "dark-mode"
  | "light-mode"
  | "font-scale"
  | "rotate-portrait"
  | "rotate-landscape"
  | "rotate-auto"
  | "relaunch";

export interface AndroidDeviceActionRequest {
  readonly serial: string;
  readonly action: AndroidDeviceActionKind;
  readonly value?: number;
  readonly packageName?: string;
}

export interface AndroidLogcatEntry {
  readonly timestamp: string;
  readonly pid: string;
  readonly level: string;
  readonly tag: string;
  readonly message: string;
}

export interface AndroidLogcatCrash {
  readonly summary: string;
  readonly stackTrace: string;
}

export interface AndroidLogcatResponse {
  readonly pid: string | null;
  readonly entries: ReadonlyArray<AndroidLogcatEntry>;
  readonly crashes: ReadonlyArray<AndroidLogcatCrash>;
}

export interface AndroidBuildInstallRequest {
  readonly cwd: string;
  readonly serial: string;
  readonly task?: string;
  readonly packageName?: string;
}

export interface AndroidBuildInstallResponse {
  readonly ok: boolean;
  readonly task: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly outputTail: string;
  readonly launched: boolean;
}

export interface AndroidXmlResources {
  readonly strings: Readonly<Record<string, string>>;
  readonly colors: Readonly<Record<string, string>>;
  readonly dimens: Readonly<Record<string, string>>;
}

export interface XmlLayoutNode {
  readonly id: string;
  readonly tag: string;
  readonly shortTag: string;
  readonly viewId: string;
  readonly text: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly startLine: number;
  readonly endLine: number;
  readonly rawSnippet: string;
  readonly children: ReadonlyArray<XmlLayoutNode>;
}

export interface XmlLayoutDocument {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly root: XmlLayoutNode | null;
  readonly lineCount: number;
  readonly resources?: AndroidXmlResources;
}

export interface ComposeEntry {
  readonly name: string;
  readonly isPreview: boolean;
  readonly previewName: string | null;
  readonly widthDp: number | null;
  readonly heightDp: number | null;
  readonly startLine: number;
  readonly endLine: number;
  readonly signature: string;
}

export interface AndroidXmlLayoutFile {
  readonly relativePath: string;
  readonly name: string;
  readonly folder: string;
  readonly lineCount: number;
}

export interface AndroidComposeFile {
  readonly relativePath: string;
  readonly name: string;
  readonly entries: ReadonlyArray<ComposeEntry>;
}

export interface AndroidWorkspaceLayouts {
  readonly cwd: string;
  readonly isAndroidProject: boolean;
  readonly xmlLayouts: ReadonlyArray<AndroidXmlLayoutFile>;
  readonly composeFiles: ReadonlyArray<AndroidComposeFile>;
}

export type ApiResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: string };

async function androidLayoutRequest<T>(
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

/** Converts a rejected request into a value so callers never need try/finally. */
async function settle<T>(request: Promise<T>): Promise<ApiResult<T>> {
  return request.then(
    (data): ApiResult<T> => ({ ok: true, data }),
    (error: unknown): ApiResult<T> => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

export function fetchAndroidDevices(
  environmentId: EnvironmentId,
): Promise<ApiResult<AndroidDevicesResponse>> {
  return settle(
    androidLayoutRequest<AndroidDevicesResponse>(environmentId, "/api/android-layout/devices"),
  );
}

export function fetchAndroidSnapshot(
  environmentId: EnvironmentId,
  serial: string,
  options?: { readonly includeHierarchy?: boolean },
): Promise<ApiResult<AndroidScreenSnapshot>> {
  const params = new URLSearchParams({ serial });
  if (options?.includeHierarchy === false) {
    params.set("includeHierarchy", "false");
  }
  return settle(
    androidLayoutRequest<AndroidScreenSnapshot>(
      environmentId,
      `/api/android-layout/snapshot?${params.toString()}`,
    ),
  );
}

export function sendAndroidInput(
  environmentId: EnvironmentId,
  input: AndroidInputRequest,
): Promise<ApiResult<{ readonly ok: true }>> {
  return settle(
    androidLayoutRequest<{ readonly ok: true }>(environmentId, "/api/android-layout/input", {
      method: "POST",
      body: input,
    }),
  );
}

export function sendAndroidDeviceAction(
  environmentId: EnvironmentId,
  input: AndroidDeviceActionRequest,
): Promise<ApiResult<{ readonly ok: true }>> {
  return settle(
    androidLayoutRequest<{ readonly ok: true }>(
      environmentId,
      "/api/android-layout/device-action",
      { method: "POST", body: input },
    ),
  );
}

export function fetchAndroidLogcat(
  environmentId: EnvironmentId,
  input: {
    readonly serial: string;
    readonly packageName?: string;
    readonly level?: "E" | "W" | "I" | "D";
    readonly limit?: number;
  },
): Promise<ApiResult<AndroidLogcatResponse>> {
  const params = new URLSearchParams({ serial: input.serial });
  if (input.packageName) params.set("packageName", input.packageName);
  if (input.level) params.set("level", input.level);
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  return settle(
    androidLayoutRequest<AndroidLogcatResponse>(
      environmentId,
      `/api/android-layout/logcat?${params.toString()}`,
    ),
  );
}

export function runAndroidBuildInstall(
  environmentId: EnvironmentId,
  input: AndroidBuildInstallRequest,
): Promise<ApiResult<AndroidBuildInstallResponse>> {
  return settle(
    androidLayoutRequest<AndroidBuildInstallResponse>(
      environmentId,
      "/api/android-layout/build-install",
      { method: "POST", body: input },
    ),
  );
}

export function resolveAndroidSource(
  environmentId: EnvironmentId,
  input: AndroidResolveRequest,
): Promise<ApiResult<{ readonly matches: ReadonlyArray<AndroidSourceMatch> }>> {
  return settle(
    androidLayoutRequest<{ readonly matches: ReadonlyArray<AndroidSourceMatch> }>(
      environmentId,
      "/api/android-layout/resolve",
      { method: "POST", body: input },
    ),
  );
}

export function fetchAndroidWorkspace(
  environmentId: EnvironmentId,
  cwd: string,
): Promise<ApiResult<AndroidWorkspaceLayouts>> {
  return settle(
    androidLayoutRequest<AndroidWorkspaceLayouts>(
      environmentId,
      `/api/android-layout/workspace?cwd=${encodeURIComponent(cwd)}`,
    ),
  );
}

export function fetchAndroidXmlLayout(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): Promise<ApiResult<XmlLayoutDocument>> {
  return settle(
    androidLayoutRequest<XmlLayoutDocument>(
      environmentId,
      `/api/android-layout/xml?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(relativePath)}`,
    ),
  );
}

export function saveAndroidXmlAttribute(
  environmentId: EnvironmentId,
  input: {
    readonly cwd: string;
    readonly path: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly name: string;
    readonly value: string | null;
  },
): Promise<ApiResult<XmlLayoutDocument>> {
  return settle(
    androidLayoutRequest<XmlLayoutDocument>(environmentId, "/api/android-layout/xml/attribute", {
      method: "POST",
      body: input,
    }),
  );
}
