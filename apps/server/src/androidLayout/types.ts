import * as Schema from "effect/Schema";

export interface AndroidDeviceSummary {
  serial: string;
  state: string;
  model: string | null;
  product: string | null;
  device: string | null;
}

export interface AndroidViewBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface AndroidViewNode {
  id: string;
  index: number;
  className: string;
  shortClass: string;
  packageName: string;
  resourceId: string;
  shortId: string;
  text: string;
  contentDesc: string;
  hint: string;
  clickable: boolean;
  enabled: boolean;
  focusable: boolean;
  focused: boolean;
  scrollable: boolean;
  selected: boolean;
  checkable: boolean;
  checked: boolean;
  bounds: AndroidViewBounds;
  children: AndroidViewNode[];
}

export interface AndroidScreenSnapshot {
  serial: string;
  width: number;
  height: number;
  rotation: number;
  capturedAt: string;
  screenshotDataUrl: string;
  focusedPackage: string | null;
  focusedActivity: string | null;
  root: AndroidViewNode | null;
  nodeCount: number;
  hierarchyError: string | null;
}

export interface AndroidSourceMatch {
  relativePath: string;
  absolutePath: string;
  startLine: number;
  endLine: number;
  kind:
    | "xml-id"
    | "xml-text"
    | "xml-include"
    | "strings-xml"
    | "kotlin-id"
    | "compose-tag"
    | "compose-text"
    | "activity";
  confidence: "high" | "medium" | "low";
  score?: number;
  reason?: string;
  symbol: string;
  snippet: string;
}

export interface XmlLayoutNode {
  id: string;
  tag: string;
  shortTag: string;
  viewId: string;
  text: string;
  attributes: Record<string, string>;
  startLine: number;
  endLine: number;
  rawSnippet: string;
  children: XmlLayoutNode[];
}

export interface AndroidXmlResources {
  strings: Record<string, string>;
  colors: Record<string, string>;
  dimens: Record<string, string>;
}

export interface XmlLayoutDocument {
  relativePath: string;
  absolutePath: string;
  root: XmlLayoutNode | null;
  lineCount: number;
  resources?: AndroidXmlResources;
}

export type AndroidLogLevel = "E" | "W" | "I" | "D";

export interface AndroidLogEntry {
  timestamp: string;
  pid: string;
  level: string;
  tag: string;
  message: string;
}

export interface AndroidLogcat {
  pid: string | null;
  entries: AndroidLogEntry[];
  crashes: Array<{ summary: string; stackTrace: string }>;
}

export interface ComposeEntry {
  name: string;
  isPreview: boolean;
  previewName: string | null;
  widthDp: number | null;
  heightDp: number | null;
  startLine: number;
  endLine: number;
  signature: string;
}

export interface AndroidWorkspaceLayouts {
  cwd: string;
  isAndroidProject: boolean;
  xmlLayouts: Array<{ relativePath: string; name: string; folder: string; lineCount: number }>;
  composeFiles: Array<{ relativePath: string; name: string; entries: ComposeEntry[] }>;
}

export class AndroidLayoutRequestError extends Schema.TaggedError<
  AndroidLayoutRequestError,
  { readonly brand: unique symbol }
>()("AndroidLayoutRequestError", { message: Schema.String }) {}
