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
}

export interface AndroidResolveRequest {
  readonly cwd: string;
  readonly resourceId?: string;
  readonly text?: string;
  readonly contentDesc?: string;
  readonly className?: string;
  readonly packageName?: string;
  readonly activityName?: string;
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
): Promise<ApiResult<AndroidScreenSnapshot>> {
  return settle(
    androidLayoutRequest<AndroidScreenSnapshot>(
      environmentId,
      `/api/android-layout/snapshot?serial=${encodeURIComponent(serial)}`,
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
