import type { PreviewAnnotationPayload, PreviewAnnotationScreenshot } from "@t3tools/contracts";
import type {
  AndroidLogcatCrash,
  AndroidSourceMatch,
  AndroidViewBounds,
  AndroidViewNode,
  AndroidXmlResources,
  ComposeEntry,
  XmlLayoutNode,
} from "./androidLayoutApi";

interface TreeNode<T> {
  readonly id: string;
  readonly children: ReadonlyArray<T>;
}
function boundsContain(bounds: AndroidViewBounds, x: number, y: number): boolean {
  return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
}

function boundsArea(bounds: AndroidViewBounds): number {
  return Math.max(0, bounds.right - bounds.left) * Math.max(0, bounds.bottom - bounds.top);
}

function isMeaningfulHit(node: AndroidViewNode): boolean {
  return Boolean(
    node.text.trim() ||
    node.contentDesc.trim() ||
    node.hint.trim() ||
    node.shortId ||
    node.clickable ||
    node.focusable ||
    node.checkable ||
    node.scrollable,
  );
}

interface ChildHitBranch {
  readonly hits: AndroidViewNode[];
  readonly meaningful: boolean;
  readonly area: number;
  readonly index: number;
}

function collectPaintOrderHits(node: AndroidViewNode, x: number, y: number): AndroidViewNode[] {
  if (!boundsContain(node.bounds, x, y)) return [];
  const branches: ChildHitBranch[] = [];
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (!child || !boundsContain(child.bounds, x, y)) continue;
    const hits = collectPaintOrderHits(child, x, y);
    if (hits.length === 0) continue;
    branches.push({
      hits,
      meaningful: hits.length > 1 || isMeaningfulHit(child),
      area: boundsArea(child.bounds),
      index: i,
    });
  }
  branches.sort((a, b) => {
    if (a.meaningful !== b.meaningful) return a.meaningful ? -1 : 1;
    // Meaningful sibling subtrees follow Android paint order (later sibling is drawn on top,
    // e.g. an opaque sub-screen or dialog occluding a ViewPager behind it).
    if (a.meaningful) return b.index - a.index;
    // Empty decorative leaves prefer the tighter bounds first, then paint order.
    if (a.area !== b.area) return a.area - b.area;
    return b.index - a.index;
  });

  const out: AndroidViewNode[] = [];
  for (const branch of branches) {
    for (const hit of branch.hits) out.push(hit);
  }
  if (boundsArea(node.bounds) > 0) {
    out.push(node);
  }
  return out;
}

/**
 * Returns all non-empty nodes containing the pixel point, ordered topmost painted view first.
 * Children precede their parent, and later painted sibling subtrees occlude earlier ones.
 */
export function hitTestAndroidViewsAll(
  root: AndroidViewNode | null,
  pxX: number,
  pxY: number,
): AndroidViewNode[] {
  if (root === null) return [];
  return collectPaintOrderHits(root, pxX, pxY);
}

/** Returns the topmost painted non-empty node whose bounds contain the pixel point. */
export function hitTestAndroidView(
  root: AndroidViewNode | null,
  pxX: number,
  pxY: number,
): AndroidViewNode | null {
  return hitTestAndroidViewsAll(root, pxX, pxY)[0] ?? null;
}

export function collectVisibleNodes(root: AndroidViewNode | null, limit = 160): AndroidViewNode[] {
  if (root === null) return [];
  const result: AndroidViewNode[] = [];
  const stack: AndroidViewNode[] = [root];
  while (stack.length > 0 && result.length < limit) {
    const node = stack.pop();
    if (!node) break;
    if (boundsArea(node.bounds) > 0) {
      result.push(node);
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) stack.push(child);
    }
  }
  return result;
}

export function isSystemUiPackage(packageName: string): boolean {
  return packageName === "com.android.systemui";
}

function pruneSystemUi(node: AndroidViewNode): AndroidViewNode | null {
  if (
    isSystemUiPackage(node.packageName) &&
    node.children.every((child) => isSystemUiPackage(child.packageName))
  ) {
    return null;
  }
  const keptChildren: AndroidViewNode[] = [];
  for (const child of node.children) {
    const pruned = pruneSystemUi(child);
    if (pruned !== null) keptChildren.push(pruned);
  }
  if (isSystemUiPackage(node.packageName) && keptChildren.length === 0) {
    return null;
  }
  if (
    keptChildren.length === node.children.length &&
    keptChildren.every((child, index) => child === node.children[index])
  ) {
    return node;
  }
  return { ...node, children: keptChildren };
}

/** Removes `com.android.systemui` subtrees when inspecting a non-system app. */
export function filterSystemUiTree(
  root: AndroidViewNode | null,
  focusedPackage: string | null,
): AndroidViewNode | null {
  if (root === null) return null;
  if (focusedPackage === "com.android.systemui") return root;
  return pruneSystemUi(root) ?? root;
}

function isFrameworkResourceId(resourceId: string): boolean {
  return resourceId.startsWith("android:id/") || resourceId.startsWith("com.android.systemui:id/");
}

function isComposeHostNode(node: AndroidViewNode): boolean {
  return (
    node.shortClass === "ComposeView" ||
    node.className.includes("ComposeView") ||
    node.className.includes("AndroidComposeView")
  );
}

/** Collects distinct visible text/contentDesc/hint strings from descendants of `node`. */
export function extractDescendantTexts(node: AndroidViewNode, limit = 12): string[] {
  const texts: string[] = [];
  const seen = new Set<string>(
    [node.text, node.contentDesc, node.hint].map((value) => value.trim()).filter(Boolean),
  );
  const addText = (candidate: string) => {
    const trimmed = candidate.trim();
    if (trimmed.length === 0 || trimmed.length > 140 || seen.has(trimmed)) return;
    seen.add(trimmed);
    texts.push(trimmed);
  };
  const stack: AndroidViewNode[] = [];
  for (let i = node.children.length - 1; i >= 0; i--) {
    const child = node.children[i];
    if (child) stack.push(child);
  }
  while (stack.length > 0 && texts.length < limit) {
    const current = stack.pop();
    if (!current) break;
    addText(current.text);
    addText(current.contentDesc);
    addText(current.hint);
    for (let i = current.children.length - 1; i >= 0; i--) {
      const child = current.children[i];
      if (child) stack.push(child);
    }
  }
  return texts;
}

export interface AndroidResolveContext {
  readonly ancestorIds: string[];
  readonly descendantTexts: string[];
  readonly nearbyTexts: string[];
  readonly siblingTexts: string[];
  readonly inCompose: boolean;
}

/**
 * Extracts ancestor short IDs (closest first), clicked container descendant texts,
 * immediate row sibling texts (for textless switches/icons), active-screen sibling texts,
 * and whether the node is hosted inside a Jetpack Compose view.
 */
export function extractResolveContext(
  root: AndroidViewNode | null,
  node: AndroidViewNode,
): AndroidResolveContext {
  const breadcrumb = getNodeBreadcrumb(root, node.id);
  const composeHostIndex = breadcrumb.findIndex((entry) => isComposeHostNode(entry));
  const inCompose = composeHostIndex >= 0;

  const ancestorIds: string[] = [];
  const seenAncestors = new Set<string>();
  for (let i = breadcrumb.length - 2; i >= 0; i--) {
    const ancestor = breadcrumb[i];
    if (!ancestor?.shortId || isFrameworkResourceId(ancestor.resourceId)) continue;
    if (!seenAncestors.has(ancestor.shortId)) {
      seenAncestors.add(ancestor.shortId);
      ancestorIds.push(ancestor.shortId);
    }
  }

  const descendantTexts = extractDescendantTexts(node, 12);
  const hasOwnText = Boolean(node.text.trim() || node.contentDesc.trim() || node.hint.trim());

  const collectScopedTexts = (
    subtree: AndroidViewNode,
    excludeId: string,
    limit: number,
    minLen: number,
    seedSeen?: ReadonlySet<string>,
  ): string[] => {
    const result: string[] = [];
    const seen = new Set<string>(seedSeen);
    const addText = (candidate: string) => {
      const trimmed = candidate.trim();
      if (trimmed.length < minLen || trimmed.length > 100 || seen.has(trimmed)) return;
      seen.add(trimmed);
      result.push(trimmed);
    };
    const stack: AndroidViewNode[] = [subtree];
    while (stack.length > 0 && result.length < limit) {
      const current = stack.pop();
      if (!current) break;
      if (current.id === excludeId) continue;
      addText(current.text);
      addText(current.contentDesc);
      addText(current.hint);
      for (let i = current.children.length - 1; i >= 0; i--) {
        const child = current.children[i];
        if (child) stack.push(child);
      }
    }
    return result;
  };

  // For textless leaf controls (e.g. a Switch or icon button inside a Row), grab the immediate
  // row's texts without walking up to the whole screen.
  const nearbyTexts: string[] = [];
  if (!hasOwnText && descendantTexts.length === 0 && !node.shortId) {
    const stopIndex = inCompose ? composeHostIndex : 0;
    for (let i = breadcrumb.length - 2; i >= stopIndex && i >= breadcrumb.length - 4; i--) {
      const ancestor = breadcrumb[i];
      if (!ancestor) continue;
      if (ancestor.scrollable || ancestor.bounds.height > 460) break;
      const rowTexts = collectScopedTexts(ancestor, node.id, 8, 2);
      if (rowTexts.length > 0 && rowTexts.length <= 6) {
        nearbyTexts.push(...rowTexts);
        break;
      }
    }
  }

  // Collect broader screen context texts while staying inside the active ComposeView or
  // screen container so occluded ViewPager siblings behind a sub-screen don't pollute context.
  const siblingTexts: string[] = [];
  const seenTexts = new Set<string>(
    [node.text, node.contentDesc, node.hint, ...descendantTexts]
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const stopAtIndex = inCompose ? composeHostIndex : 0;
  for (let i = breadcrumb.length - 2; i >= stopAtIndex && siblingTexts.length < 16; i--) {
    const ancestor = breadcrumb[i];
    if (!ancestor) continue;
    const added = collectScopedTexts(ancestor, node.id, 16 - siblingTexts.length, 2, seenTexts);
    for (const value of added) {
      seenTexts.add(value);
      siblingTexts.push(value);
    }
    // Once we have enough texts from an enclosing screen container (e.g. ScrollView/subScreen),
    // avoid walking above it into sibling tabs/screens.
    if (siblingTexts.length >= 6 && (ancestor.scrollable || ancestor.shortId)) break;
  }
  if (!inCompose && root && siblingTexts.length === 0) {
    const added = collectScopedTexts(root, node.id, 16, 2, seenTexts);
    siblingTexts.push(...added);
  }

  return { ancestorIds, descendantTexts, nearbyTexts, siblingTexts, inCompose };
}

export function resolveAndroidResourceToken(
  value: string,
  resources: AndroidXmlResources | undefined,
): string {
  if (!resources) return value;
  const trimmed = value.trim();
  if (trimmed.startsWith("@string/")) {
    return resources.strings[trimmed.slice(8)] ?? value;
  }
  if (trimmed.startsWith("@color/")) {
    return resources.colors[trimmed.slice(7)] ?? value;
  }
  if (trimmed.startsWith("@dimen/")) {
    return resources.dimens[trimmed.slice(7)] ?? value;
  }
  return value;
}

/** Converts Android `#RGB`, `#ARGB`, `#RRGGBB`, or `#AARRGGBB` into a safe CSS color string. */
export function androidColorToCss(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^#[0-9a-f]{3}$/i.test(trimmed) || /^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^#[0-9a-f]{4}$/i.test(trimmed)) {
    const a = trimmed[1]!;
    const rgb = trimmed.slice(2);
    return `#${rgb}${a}`;
  }
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) {
    const aa = trimmed.slice(1, 3);
    const rrggbb = trimmed.slice(3);
    return `#${rrggbb}${aa}`;
  }
  return undefined;
}

export function findNodeById<T extends TreeNode<T>>(root: T | null, id: string): T | null {
  if (root === null) return null;
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findNodeById(child, id);
    if (found !== null) return found;
  }
  return null;
}

function findPath<T extends TreeNode<T>>(node: T, targetId: string): T[] | null {
  if (node.id === targetId) return [node];
  for (const child of node.children) {
    const path = findPath(child, targetId);
    if (path !== null) return [node, ...path];
  }
  return null;
}

/** Root-to-target chain (inclusive). Empty when the target is not in the tree. */
export function getNodeBreadcrumb<T extends TreeNode<T>>(root: T | null, targetId: string): T[] {
  if (root === null) return [];
  return findPath(root, targetId) ?? [];
}

export function countNodes<T extends TreeNode<T>>(root: T | null): number {
  if (root === null) return 0;
  let total = 1;
  for (const child of root.children) total += countNodes(child);
  return total;
}
const MAX_SNIPPET_LINES = 10;
const MAX_SNIPPET_CHARS = 600;
const MAX_VALUE_CHARS = 120;

function truncate(value: string, max: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return singleLine.length > max ? `${singleLine.slice(0, max - 1)}…` : singleLine;
}

function trimSnippet(snippet: string): string {
  const lines = snippet.replace(/\s+$/, "").split(/\r?\n/);
  let clipped = lines.slice(0, MAX_SNIPPET_LINES).join("\n");
  let truncated = lines.length > MAX_SNIPPET_LINES;
  if (clipped.length > MAX_SNIPPET_CHARS) {
    clipped = clipped.slice(0, MAX_SNIPPET_CHARS);
    truncated = true;
  }
  return truncated ? `${clipped}\n…` : clipped;
}

function codeLink(relativePath: string, absolutePath: string, startLine: number, endLine: number) {
  const range = endLine > startLine ? `${startLine}-${endLine}` : `${startLine}`;
  return `[${relativePath}:${range}](${absolutePath}:${startLine})`;
}

function appendFencedSnippet(lines: string[], snippet: string | null | undefined, lang: string) {
  const trimmed = snippet ? trimSnippet(snippet) : "";
  if (trimmed.length === 0) return;
  lines.push("- snippet:", `\`\`\`${lang}`, trimmed, "```");
}

function viewNodeLabel(node: AndroidViewNode): string {
  return node.shortId ? `${node.shortClass}#${node.shortId}` : node.shortClass;
}

function xmlNodeLabel(node: XmlLayoutNode): string {
  const id = normalizeViewId(node.viewId);
  return id ? `${node.shortTag}#${id.replace(/^@\+?id\//, "")}` : node.shortTag;
}

function normalizeViewId(viewId: string): string {
  const trimmed = viewId.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.startsWith("@")) return trimmed;
  return `@+id/${trimmed}`;
}

export function formatLiveViewAiLink(input: {
  node: AndroidViewNode;
  breadcrumb: ReadonlyArray<AndroidViewNode>;
  matches: ReadonlyArray<AndroidSourceMatch>;
  focusedActivity?: string | null;
}): string {
  const { node, breadcrumb, matches, focusedActivity } = input;
  const top = matches[0] ?? null;
  const header = focusedActivity
    ? `Android live view element (${focusedActivity})`
    : "Android live view element";
  const lines: string[] = [header];

  if (top) {
    lines.push(
      `- source: ${codeLink(top.relativePath, top.absolutePath, top.startLine, top.endLine)} (${top.kind}, ${top.confidence} confidence)`,
    );
  } else {
    lines.push("- source: not resolved");
  }
  if (node.shortId) lines.push(`- id: @+id/${node.shortId}`);
  lines.push(`- widget: ${node.className || node.shortClass}`);
  if (node.text) lines.push(`- text: "${truncate(node.text, MAX_VALUE_CHARS)}"`);
  if (node.contentDesc)
    lines.push(`- content-desc: "${truncate(node.contentDesc, MAX_VALUE_CHARS)}"`);
  if (node.hint) lines.push(`- hint: "${truncate(node.hint, MAX_VALUE_CHARS)}"`);
  if (!node.text && !node.contentDesc && !node.hint) {
    const childTexts = extractDescendantTexts(node, 4);
    if (childTexts.length > 0) {
      lines.push(`- child-text: "${truncate(childTexts.join(" · "), MAX_VALUE_CHARS)}"`);
    }
  }
  const { bounds } = node;
  lines.push(
    `- bounds: [${bounds.left},${bounds.top}][${bounds.right},${bounds.bottom}] (${bounds.width}×${bounds.height}px)`,
  );
  if (breadcrumb.length > 0) {
    lines.push(`- hierarchy: ${breadcrumb.map(viewNodeLabel).join(" > ")}`);
  }
  appendFencedSnippet(lines, top?.snippet, "xml");
  return lines.join("\n");
}

const KEY_XML_ATTRIBUTES: ReadonlyArray<string> = [
  "android:text",
  "android:hint",
  "android:contentDescription",
  "android:layout_width",
  "android:layout_height",
  "android:orientation",
  "android:visibility",
  "android:padding",
  "android:layout_margin",
  "android:background",
  "android:src",
  "android:textSize",
  "style",
];

export function formatXmlNodeAiLink(input: {
  relativePath: string;
  absolutePath: string;
  node: XmlLayoutNode;
  breadcrumb: ReadonlyArray<XmlLayoutNode>;
}): string {
  const { relativePath, absolutePath, node, breadcrumb } = input;
  const lines: string[] = [
    "Android XML layout element",
    `- source: ${codeLink(relativePath, absolutePath, node.startLine, node.endLine)}`,
  ];
  const viewId = normalizeViewId(node.viewId);
  if (viewId) lines.push(`- id: ${viewId}`);
  lines.push(`- tag: <${node.tag || node.shortTag}>`);
  if (breadcrumb.length > 0) {
    lines.push(`- hierarchy: ${breadcrumb.map(xmlNodeLabel).join(" > ")}`);
  }
  const attributeParts: string[] = [];
  for (const name of KEY_XML_ATTRIBUTES) {
    const value = node.attributes[name];
    if (value !== undefined && value !== "") {
      attributeParts.push(`${name}="${truncate(value, 60)}"`);
    }
  }
  if (attributeParts.length > 0) lines.push(`- attributes: ${attributeParts.join(" ")}`);
  appendFencedSnippet(lines, node.rawSnippet, "xml");
  return lines.join("\n");
}

export function formatComposeEntryAiLink(input: {
  relativePath: string;
  absolutePath: string;
  entry: ComposeEntry;
}): string {
  const { relativePath, absolutePath, entry } = input;
  const lines: string[] = [
    entry.isPreview ? "Jetpack Compose preview" : "Jetpack Compose composable",
    `- source: ${codeLink(relativePath, absolutePath, entry.startLine, entry.endLine)}`,
  ];
  if (entry.isPreview) {
    const label = entry.previewName ? ` "${entry.previewName}"` : "";
    const size =
      entry.widthDp !== null && entry.heightDp !== null
        ? ` ${entry.widthDp}×${entry.heightDp}dp`
        : "";
    lines.push(`- annotation: @Preview${label}${size}`);
  } else {
    lines.push("- annotation: @Composable");
  }
  lines.push(`- name: ${entry.name}`);
  if (entry.signature) lines.push(`- signature: \`${truncate(entry.signature, 200)}\``);
  return lines.join("\n");
}

function fileBasename(filePath: string): string {
  return filePath.split(/[\\/]/).at(-1) ?? filePath;
}

let androidAnnotationCounter = 0;

function createAndroidAnnotationId(kind: "live" | "xml" | "compose"): string {
  androidAnnotationCounter += 1;
  const suffix = Math.random().toString(36).slice(2, 10) || "0";
  return `android_${kind}_${Date.now().toString(36)}_${androidAnnotationCounter}_${suffix}`;
}

function formatChipLabel(primary: string, location?: string | null): string {
  if (!location) return truncate(primary, 48);
  const maxPrimary = Math.max(12, 48 - location.length - 3);
  return `${truncate(primary, maxPrimary)} · ${location}`;
}

function liveViewFallbackPreview(node: AndroidViewNode): string {
  const parts = [`<${node.shortClass || "View"}`];
  if (node.shortId) parts.push(`android:id="@+id/${node.shortId}"`);
  if (node.text) parts.push(`android:text="${truncate(node.text, 60)}"`);
  if (node.contentDesc) {
    parts.push(`android:contentDescription="${truncate(node.contentDesc, 60)}"`);
  }
  return `${parts.join(" ")} />`;
}

export interface CroppedElementImage {
  readonly file: File;
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
}

export function buildLiveViewAnnotation(input: {
  node: AndroidViewNode;
  breadcrumb: ReadonlyArray<AndroidViewNode>;
  matches: ReadonlyArray<AndroidSourceMatch>;
  focusedActivity?: string | null;
  screenshot?: CroppedElementImage | null;
}): PreviewAnnotationPayload {
  const { node, breadcrumb, matches, focusedActivity, screenshot } = input;
  const top = matches[0] ?? null;
  const createdAt = new Date().toISOString();
  const id = createAndroidAnnotationId("live");
  const pageTitle = focusedActivity ? `Android Live · ${focusedActivity}` : "Android Live Device";
  const pageUrl = `android://device/${encodeURIComponent(focusedActivity || node.packageName || "screen")}`;

  const childTexts =
    !node.text && !node.contentDesc && !node.hint ? extractDescendantTexts(node, 4) : [];
  const primary = node.shortId
    ? `${node.shortClass}#${node.shortId}`
    : node.text
      ? `${node.shortClass} "${truncate(node.text, 18)}"`
      : node.contentDesc
        ? `${node.shortClass} "${truncate(node.contentDesc, 18)}"`
        : node.hint
          ? `${node.shortClass} "${truncate(node.hint, 18)}"`
          : childTexts[0]
            ? `${node.shortClass} "${truncate(childTexts[0], 18)}"`
            : node.shortClass || "View";
  const location = top ? `${fileBasename(top.relativePath)}:${top.startLine}` : null;
  const comment = formatChipLabel(primary, location);

  const metaLines: string[] = [];
  if (top) {
    const range =
      top.endLine > top.startLine ? `${top.startLine}-${top.endLine}` : `${top.startLine}`;
    metaLines.push(
      `file: ${top.absolutePath}:${range} (${top.kind}, ${top.confidence} confidence)`,
    );
  } else {
    metaLines.push("file: not resolved");
  }
  if (node.shortId) metaLines.push(`id: @+id/${node.shortId}`);
  metaLines.push(`widget: ${node.className || node.shortClass}`);
  if (node.text) metaLines.push(`text: "${truncate(node.text, MAX_VALUE_CHARS)}"`);
  if (node.contentDesc) {
    metaLines.push(`content-desc: "${truncate(node.contentDesc, MAX_VALUE_CHARS)}"`);
  }
  if (node.hint) metaLines.push(`hint: "${truncate(node.hint, MAX_VALUE_CHARS)}"`);
  if (childTexts.length > 0) {
    metaLines.push(`child-text: "${truncate(childTexts.join(" · "), MAX_VALUE_CHARS)}"`);
  }
  const { bounds } = node;
  metaLines.push(
    `bounds: [${bounds.left},${bounds.top}][${bounds.right},${bounds.bottom}] (${bounds.width}×${bounds.height}px)`,
  );
  if (breadcrumb.length > 0) {
    metaLines.push(`hierarchy: ${breadcrumb.map(viewNodeLabel).join(" > ")}`);
  }

  const rect = {
    x: bounds.left,
    y: bounds.top,
    width: bounds.width,
    height: bounds.height,
  };
  const annotationScreenshot: PreviewAnnotationScreenshot | null = screenshot
    ? {
        dataUrl: screenshot.dataUrl,
        width: screenshot.width,
        height: screenshot.height,
        cropRect: rect,
      }
    : null;

  return {
    id,
    pageUrl,
    pageTitle,
    comment,
    elements: [
      {
        id: "element_1",
        rect,
        element: {
          pageUrl,
          pageTitle,
          tagName: node.shortClass || "view",
          selector: viewNodeLabel(node),
          htmlPreview: top?.snippet ? trimSnippet(top.snippet) : liveViewFallbackPreview(node),
          componentName: top?.symbol || node.className || node.shortClass,
          source: top
            ? {
                functionName: top.symbol || null,
                fileName: top.relativePath,
                lineNumber: top.startLine,
                columnNumber: null,
              }
            : null,
          stack: [],
          styles: metaLines.join("\n"),
          pickedAt: createdAt,
        },
      },
    ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: annotationScreenshot,
    createdAt,
  };
}

export function buildXmlNodeAnnotation(input: {
  relativePath: string;
  absolutePath: string;
  node: XmlLayoutNode;
  breadcrumb: ReadonlyArray<XmlLayoutNode>;
}): PreviewAnnotationPayload {
  const { relativePath, absolutePath, node, breadcrumb } = input;
  const createdAt = new Date().toISOString();
  const id = createAndroidAnnotationId("xml");
  const pageTitle = relativePath;
  const pageUrl = `android://layout/${relativePath}`;
  const location = `${fileBasename(relativePath)}:${node.startLine}`;
  const comment = formatChipLabel(xmlNodeLabel(node), location);

  const range =
    node.endLine > node.startLine ? `${node.startLine}-${node.endLine}` : `${node.startLine}`;
  const metaLines: string[] = [`file: ${absolutePath}:${range}`];
  const viewId = normalizeViewId(node.viewId);
  if (viewId) metaLines.push(`id: ${viewId}`);
  metaLines.push(`tag: <${node.tag || node.shortTag}>`);
  if (breadcrumb.length > 0) {
    metaLines.push(`hierarchy: ${breadcrumb.map(xmlNodeLabel).join(" > ")}`);
  }
  const attributeParts: string[] = [];
  for (const name of KEY_XML_ATTRIBUTES) {
    const value = node.attributes[name];
    if (value !== undefined && value !== "") {
      attributeParts.push(`${name}="${truncate(value, 60)}"`);
    }
  }
  if (attributeParts.length > 0) metaLines.push(`attributes: ${attributeParts.join(" ")}`);

  return {
    id,
    pageUrl,
    pageTitle,
    comment,
    elements: [
      {
        id: "element_1",
        rect: { x: 0, y: 0, width: 0, height: 0 },
        element: {
          pageUrl,
          pageTitle,
          tagName: node.shortTag || "view",
          selector: xmlNodeLabel(node),
          htmlPreview: trimSnippet(node.rawSnippet),
          componentName: node.tag || node.shortTag,
          source: {
            functionName: null,
            fileName: relativePath,
            lineNumber: node.startLine,
            columnNumber: null,
          },
          stack: [],
          styles: metaLines.join("\n"),
          pickedAt: createdAt,
        },
      },
    ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt,
  };
}

export function buildComposeEntryAnnotation(input: {
  relativePath: string;
  absolutePath: string;
  entry: ComposeEntry;
}): PreviewAnnotationPayload {
  const { relativePath, absolutePath, entry } = input;
  const createdAt = new Date().toISOString();
  const id = createAndroidAnnotationId("compose");
  const pageTitle = relativePath;
  const pageUrl = `android://compose/${relativePath}`;
  const prefix = entry.isPreview ? "@Preview" : "@Composable";
  const location = `${fileBasename(relativePath)}:${entry.startLine}`;
  const comment = formatChipLabel(`${prefix} ${entry.name}`, location);

  const range =
    entry.endLine > entry.startLine ? `${entry.startLine}-${entry.endLine}` : `${entry.startLine}`;
  const metaLines: string[] = [`file: ${absolutePath}:${range}`];
  if (entry.isPreview) {
    const label = entry.previewName ? ` "${entry.previewName}"` : "";
    const size =
      entry.widthDp !== null && entry.heightDp !== null
        ? ` ${entry.widthDp}×${entry.heightDp}dp`
        : "";
    metaLines.push(`annotation: @Preview${label}${size}`);
  } else {
    metaLines.push("annotation: @Composable");
  }
  metaLines.push(`name: ${entry.name}`);

  return {
    id,
    pageUrl,
    pageTitle,
    comment,
    elements: [
      {
        id: "element_1",
        rect: { x: 0, y: 0, width: entry.widthDp ?? 0, height: entry.heightDp ?? 0 },
        element: {
          pageUrl,
          pageTitle,
          tagName: entry.isPreview ? "preview" : "composable",
          selector: `${prefix} ${entry.name}`,
          htmlPreview: entry.signature
            ? truncate(entry.signature, 200)
            : `${prefix} fun ${entry.name}()`,
          componentName: entry.name,
          source: {
            functionName: entry.name,
            fileName: relativePath,
            lineNumber: entry.startLine,
            columnNumber: null,
          },
          stack: [],
          styles: metaLines.join("\n"),
          pickedAt: createdAt,
        },
      },
    ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt,
  };
}

export interface MultiLiveViewItem {
  readonly node: AndroidViewNode;
  readonly breadcrumb: ReadonlyArray<AndroidViewNode>;
  readonly matches: ReadonlyArray<AndroidSourceMatch>;
}

export function buildMultiLiveViewAnnotation(input: {
  items: ReadonlyArray<MultiLiveViewItem>;
  focusedActivity?: string | null;
  screenshot?: CroppedElementImage | null;
}): PreviewAnnotationPayload {
  const { items, focusedActivity, screenshot } = input;
  const createdAt = new Date().toISOString();
  const id = createAndroidAnnotationId("live");
  const pageTitle = focusedActivity ? `Android Live · ${focusedActivity}` : "Android Live Device";
  const firstPackage = items[0]?.node.packageName || "screen";
  const pageUrl = `android://device/${encodeURIComponent(focusedActivity || firstPackage)}`;

  const labels = items.slice(0, 3).map(({ node }) => viewNodeLabel(node));
  const summaryPrefix =
    items.length <= 2
      ? labels.join(" + ")
      : `${items.length} views (${labels.slice(0, 2).join(", ")}…)`;
  const comment = truncate(summaryPrefix, 48);

  const elements = items.map(({ node, breadcrumb, matches }, index) => {
    const top = matches[0] ?? null;
    const metaLines: string[] = [];
    if (top) {
      const range =
        top.endLine > top.startLine ? `${top.startLine}-${top.endLine}` : `${top.startLine}`;
      metaLines.push(
        `file: ${top.absolutePath}:${range} (${top.kind}, ${top.confidence} confidence)`,
      );
    } else {
      metaLines.push("file: not resolved");
    }
    if (node.shortId) metaLines.push(`id: @+id/${node.shortId}`);
    metaLines.push(`widget: ${node.className || node.shortClass}`);
    if (node.text) metaLines.push(`text: "${truncate(node.text, MAX_VALUE_CHARS)}"`);
    if (node.contentDesc) {
      metaLines.push(`content-desc: "${truncate(node.contentDesc, MAX_VALUE_CHARS)}"`);
    }
    if (node.hint) metaLines.push(`hint: "${truncate(node.hint, MAX_VALUE_CHARS)}"`);
    if (!node.text && !node.contentDesc && !node.hint) {
      const childTexts = extractDescendantTexts(node, 4);
      if (childTexts.length > 0) {
        metaLines.push(`child-text: "${truncate(childTexts.join(" · "), MAX_VALUE_CHARS)}"`);
      }
    }
    const { bounds } = node;
    metaLines.push(
      `bounds: [${bounds.left},${bounds.top}][${bounds.right},${bounds.bottom}] (${bounds.width}×${bounds.height}px)`,
    );
    if (breadcrumb.length > 0) {
      metaLines.push(`hierarchy: ${breadcrumb.map(viewNodeLabel).join(" > ")}`);
    }
    return {
      id: `element_${index + 1}`,
      rect: {
        x: bounds.left,
        y: bounds.top,
        width: bounds.width,
        height: bounds.height,
      },
      element: {
        pageUrl,
        pageTitle,
        tagName: node.shortClass || "view",
        selector: `#${index + 1} ${viewNodeLabel(node)}`,
        htmlPreview: top?.snippet ? trimSnippet(top.snippet) : liveViewFallbackPreview(node),
        componentName: top?.symbol || node.className || node.shortClass,
        source: top
          ? {
              functionName: top.symbol || null,
              fileName: top.relativePath,
              lineNumber: top.startLine,
              columnNumber: null,
            }
          : null,
        stack: [],
        styles: metaLines.join("\n"),
        pickedAt: createdAt,
      },
    };
  });

  const unionRect = elements.reduce(
    (acc, { rect }) => {
      const right = Math.max(acc.x + acc.width, rect.x + rect.width);
      const bottom = Math.max(acc.y + acc.height, rect.y + rect.height);
      const x = Math.min(acc.x, rect.x);
      const y = Math.min(acc.y, rect.y);
      return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
    },
    elements[0]?.rect ?? { x: 0, y: 0, width: 0, height: 0 },
  );

  const annotationScreenshot: PreviewAnnotationScreenshot | null = screenshot
    ? {
        dataUrl: screenshot.dataUrl,
        width: screenshot.width,
        height: screenshot.height,
        cropRect: unionRect,
      }
    : null;

  return {
    id,
    pageUrl,
    pageTitle,
    comment,
    elements,
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: annotationScreenshot,
    createdAt,
  };
}

export function buildLogcatCrashAnnotation(input: {
  packageName?: string | null;
  crash: AndroidLogcatCrash;
}): PreviewAnnotationPayload {
  const { packageName, crash } = input;
  const createdAt = new Date().toISOString();
  const id = createAndroidAnnotationId("live");
  const target = packageName || "device";
  const pageUrl = `android://logcat/${encodeURIComponent(target)}`;
  const pageTitle = packageName ? `Android Logcat · ${packageName}` : "Android Logcat";
  const comment = truncate(`Crash: ${crash.summary}`, 48);

  return {
    id,
    pageUrl,
    pageTitle,
    comment,
    elements: [
      {
        id: "crash_1",
        rect: { x: 0, y: 0, width: 0, height: 0 },
        element: {
          pageUrl,
          pageTitle,
          tagName: "logcat",
          selector: truncate(crash.summary, 120),
          htmlPreview: crash.stackTrace.slice(0, 3500),
          componentName: packageName ?? null,
          source: null,
          stack: [],
          styles: `package: ${target}`,
          pickedAt: createdAt,
        },
      },
    ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt,
  };
}

export function buildGradleErrorAnnotation(input: {
  task: string;
  exitCode: number;
  outputTail: string;
}): PreviewAnnotationPayload {
  const { task, exitCode, outputTail } = input;
  const createdAt = new Date().toISOString();
  const id = createAndroidAnnotationId("xml");
  const pageUrl = `android://gradle/${encodeURIComponent(task)}`;
  const pageTitle = `Gradle · ${task}`;
  const comment = truncate(`Gradle failed: ${task} (exit ${exitCode})`, 48);

  return {
    id,
    pageUrl,
    pageTitle,
    comment,
    elements: [
      {
        id: "gradle_1",
        rect: { x: 0, y: 0, width: 0, height: 0 },
        element: {
          pageUrl,
          pageTitle,
          tagName: "gradle",
          selector: `./gradlew ${task}`,
          htmlPreview: outputTail.slice(-3500),
          componentName: task,
          source: null,
          stack: [],
          styles: `task: ${task}\nexitCode: ${exitCode}`,
          pickedAt: createdAt,
        },
      },
    ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt,
  };
}

/** Appends a block to the draft with blank-line separation, preserving existing text. */
export function appendTextToComposerPrompt(currentPrompt: string, snippet: string): string {
  const block = snippet.replace(/^\s+|\s+$/g, "");
  if (block.length === 0) return currentPrompt;
  if (currentPrompt.trim().length === 0) return block;
  if (currentPrompt.endsWith("\n\n")) return `${currentPrompt}${block}`;
  if (currentPrompt.endsWith("\n")) return `${currentPrompt}\n${block}`;
  return `${currentPrompt}\n\n${block}`;
}

export function joinWorkspacePath(cwd: string, relativePath: string): string {
  const separator = cwd.includes("\\") && !cwd.includes("/") ? "\\" : "/";
  return `${cwd.replace(/[\\/]+$/, "")}${separator}${relativePath.replace(/^[\\/]+/, "")}`;
}
const CROP_PADDING_PX = 16;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/png"));
}

/**
 * Crops the union of one or more elements (plus padding) out of a full-screen screenshot
 * and draws numbered highlight outlines around each element.
 */
export async function cropMultiElementsImageFromDataUrl(
  imageDataUrl: string,
  boundsList: ReadonlyArray<AndroidViewBounds>,
  screenWidth: number,
  screenHeight: number,
  fileName: string,
): Promise<CroppedElementImage | null> {
  if (
    typeof document === "undefined" ||
    boundsList.length === 0 ||
    screenWidth <= 0 ||
    screenHeight <= 0
  ) {
    return null;
  }
  const image = await loadImage(imageDataUrl);
  if (image === null) return null;

  const scaleX = image.naturalWidth / screenWidth;
  const scaleY = image.naturalHeight / screenHeight;
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

  const rects = boundsList
    .map((bounds) => ({
      left: clamp(bounds.left * scaleX, 0, image.naturalWidth),
      top: clamp(bounds.top * scaleY, 0, image.naturalHeight),
      right: clamp(bounds.right * scaleX, 0, image.naturalWidth),
      bottom: clamp(bounds.bottom * scaleY, 0, image.naturalHeight),
    }))
    .filter((rect) => rect.right - rect.left >= 1 && rect.bottom - rect.top >= 1);
  if (rects.length === 0) return null;

  const unionLeft = Math.min(...rects.map((rect) => rect.left));
  const unionTop = Math.min(...rects.map((rect) => rect.top));
  const unionRight = Math.max(...rects.map((rect) => rect.right));
  const unionBottom = Math.max(...rects.map((rect) => rect.bottom));

  const cropLeft = clamp(unionLeft - CROP_PADDING_PX, 0, image.naturalWidth);
  const cropTop = clamp(unionTop - CROP_PADDING_PX, 0, image.naturalHeight);
  const cropRight = clamp(unionRight + CROP_PADDING_PX, 0, image.naturalWidth);
  const cropBottom = clamp(unionBottom + CROP_PADDING_PX, 0, image.naturalHeight);
  const cropWidth = Math.max(1, Math.round(cropRight - cropLeft));
  const cropHeight = Math.max(1, Math.round(cropBottom - cropTop));

  const canvas = document.createElement("canvas");
  canvas.width = cropWidth;
  canvas.height = cropHeight;
  const context = canvas.getContext("2d");
  if (context === null) return null;

  context.drawImage(image, cropLeft, cropTop, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
  const showNumbers = rects.length > 1;
  rects.forEach((rect, index) => {
    const outlineX = rect.left - cropLeft;
    const outlineY = rect.top - cropTop;
    const outlineWidth = rect.right - rect.left;
    const outlineHeight = rect.bottom - rect.top;
    context.lineWidth = 2;
    context.strokeStyle = "rgba(59, 130, 246, 0.95)";
    context.fillStyle = "rgba(59, 130, 246, 0.12)";
    context.fillRect(outlineX, outlineY, outlineWidth, outlineHeight);
    context.strokeRect(outlineX + 1, outlineY + 1, outlineWidth - 2, outlineHeight - 2);
    if (showNumbers) {
      const badgeText = String(index + 1);
      context.font = "bold 12px sans-serif";
      const badgeSize = 18;
      const bx = clamp(outlineX, 0, cropWidth - badgeSize);
      const by = clamp(outlineY, 0, cropHeight - badgeSize);
      context.fillStyle = "rgba(37, 99, 235, 0.95)";
      context.fillRect(bx, by, badgeSize, badgeSize);
      context.fillStyle = "#ffffff";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(badgeText, bx + badgeSize / 2, by + badgeSize / 2);
    }
  });

  const dataUrl = canvas.toDataURL("image/png");
  const blob = await canvasToBlob(canvas);
  if (blob === null) return null;
  const safeName = fileName.endsWith(".png") ? fileName : `${fileName}.png`;
  return {
    file: new File([blob], safeName, { type: "image/png" }),
    dataUrl,
    width: cropWidth,
    height: cropHeight,
  };
}

/**
 * Crops the element (plus padding) out of a full-screen screenshot and draws a
 * highlight outline around the element itself.
 */
export async function cropElementImageFromDataUrl(
  imageDataUrl: string,
  bounds: AndroidViewBounds,
  screenWidth: number,
  screenHeight: number,
  fileName: string,
): Promise<CroppedElementImage | null> {
  return cropMultiElementsImageFromDataUrl(
    imageDataUrl,
    [bounds],
    screenWidth,
    screenHeight,
    fileName,
  );
}

export async function cropElementFromDataUrl(
  imageDataUrl: string,
  bounds: AndroidViewBounds,
  screenWidth: number,
  screenHeight: number,
  fileName: string,
): Promise<File | null> {
  const cropped = await cropElementImageFromDataUrl(
    imageDataUrl,
    bounds,
    screenWidth,
    screenHeight,
    fileName,
  );
  return cropped?.file ?? null;
}
