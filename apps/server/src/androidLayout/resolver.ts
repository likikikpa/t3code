// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import {
  androidShortId,
  decodeKotlinString,
  extractComposeEntries,
  kotlinCodeWithoutComments,
  parseAndroidResourceValues,
  parseWorkspaceXmlLayout,
  shortClassName,
  sourceLineLookup,
  updateXmlNodeAttribute,
  type AndroidResourceValue,
} from "./parser.ts";
import {
  AndroidLayoutRequestError,
  type AndroidSourceMatch,
  type AndroidWorkspaceLayouts,
  type AndroidXmlResources,
  type XmlLayoutDocument,
  type XmlLayoutNode,
} from "./types.ts";

const ignoredDirectories = new Set([
  ".git",
  "node_modules",
  "build",
  ".gradle",
  ".idea",
  "dist",
  ".cxx",
  "out",
]);
const layoutPath = /(?:^|\/)res\/layout(?:-[^/]+)?\/[^/]+\.xml$/;
const valuesPath = /(?:^|\/)res\/values(?:-[^/]+)?\/(?:strings|colors|dimens)[^/]*\.xml$/;
const stringsPath = /(?:^|\/)res\/values(?:-[^/]+)?\/strings[^/]*\.xml$/;
const defaultValuesPath = /(?:^|\/)res\/values\//;
const jvmPath = /\.(?:kt|java)$/;
const testPath = /(?:^|\/)src\/(?:test|androidTest|commonTest|jvmTest)\//i;
const testFileName = /(?:Test|Spec)\.(?:kt|java)$/;
const frameworkClass = /^(?:android|androidx|com\.android|com\.google\.android\.material)\./;
const kotlinLiteral = /"""[\s\S]*?"""|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/g;
const stringReference = /^@(string|plurals|array)\/([\w.]+)$/;

export function resolveSafeWorkspacePath(cwd: string, relativePath: string): string {
  if (
    !cwd ||
    !relativePath ||
    cwd.includes("\0") ||
    relativePath.includes("\0") ||
    NodePath.posix.isAbsolute(relativePath) ||
    NodePath.win32.parse(relativePath).root ||
    relativePath.split(/[\\/]/).includes("..")
  ) {
    throw new AndroidLayoutRequestError({ message: "Invalid workspace path" });
  }
  const root = NodePath.resolve(cwd);
  const absolute = NodePath.resolve(root, relativePath);
  const relative = NodePath.relative(root, absolute);
  if (
    relative === ".." ||
    relative.startsWith(`..${NodePath.sep}`) ||
    NodePath.isAbsolute(relative)
  ) {
    throw new AndroidLayoutRequestError({ message: "Path is outside the workspace" });
  }
  return absolute;
}

export function isAndroidLayoutPath(relativePath: string): boolean {
  return layoutPath.test(relativePath.split(NodePath.sep).join("/"));
}

async function listWorkspaceFiles(cwd: string): Promise<string[]> {
  const root = resolveSafeWorkspacePath(cwd, ".");
  const files: string[] = [];
  const directories = [""];
  while (directories.length > 0) {
    const directory = directories.pop() ?? "";
    const entries = await NodeFSP.readdir(NodePath.join(root, directory), { withFileTypes: true });
    for (const entry of entries) {
      const relative = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) directories.push(relative);
      if (entry.isFile()) files.push(relative);
    }
  }
  return files.sort();
}

async function readSource(cwd: string, relativePath: string) {
  const absolutePath = resolveSafeWorkspacePath(cwd, relativePath);
  const content = await NodeFSP.readFile(absolutePath, "utf8");
  return { relativePath, absolutePath, content, lines: content.split(/\r\n|\r|\n/) };
}

export async function scanAndroidWorkspace(cwd: string): Promise<AndroidWorkspaceLayouts> {
  const files = await listWorkspaceFiles(cwd);
  const result: AndroidWorkspaceLayouts = {
    cwd: NodePath.resolve(cwd),
    isAndroidProject: files.some(
      (file) => isAndroidLayoutPath(file) || /(?:^|\/)AndroidManifest\.xml$/.test(file),
    ),
    xmlLayouts: [],
    composeFiles: [],
  };
  for (const relativePath of files) {
    const name = NodePath.posix.basename(relativePath);
    if (isAndroidLayoutPath(relativePath)) {
      const { lines } = await readSource(cwd, relativePath);
      result.xmlLayouts.push({
        relativePath,
        name,
        folder: NodePath.posix.basename(NodePath.posix.dirname(relativePath)),
        lineCount: lines.length,
      });
    } else if (relativePath.endsWith(".kt")) {
      const { content } = await readSource(cwd, relativePath);
      if (!/@[^\r\n]*\b(?:Composable|Preview)\b/.test(content)) continue;
      const entries = extractComposeEntries(content, relativePath);
      if (entries.length) result.composeFiles.push({ relativePath, name, entries });
    } else if (!result.isAndroidProject && /^build\.gradle(?:\.kts)?$/.test(name)) {
      const { content } = await readSource(cwd, relativePath);
      result.isAndroidProject =
        /\bcom\.android\.(?:application|library|test|dynamic-feature)\b/.test(content);
    }
  }
  result.isAndroidProject ||= result.composeFiles.length > 0;
  return result;
}

type SourceFile = Awaited<ReturnType<typeof readSource>>;
type MatchKind = AndroidSourceMatch["kind"];
type Confidence = AndroidSourceMatch["confidence"];

function* layoutNodes(root: XmlLayoutNode | null) {
  const pending = root ? [root] : [];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node) break;
    yield node;
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) pending.push(child);
    }
  }
}

interface ResourceFile {
  file: SourceFile;
  values: AndroidResourceValue[];
  isDefault: boolean;
}

async function readResourceFiles(cwd: string, files: readonly string[]) {
  const resources: ResourceFile[] = [];
  for (const path of files) {
    const file = await readSource(cwd, path);
    resources.push({
      file,
      values: parseAndroidResourceValues(file.content),
      isDefault: defaultValuesPath.test(path),
    });
  }
  return resources.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

function isTestSource(path: string) {
  return testPath.test(path) || testFileName.test(path);
}

function bindingName(id: string) {
  return id.replace(/_+([a-z\d])/gi, (_, char: string) => char.toUpperCase());
}

function layoutName(binding: string) {
  return binding
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

type TextPattern = { value: string; segments?: string[] };

function formatPattern(value: string): TextPattern {
  const segments: string[] = [];
  let start = 0;
  for (const token of value.matchAll(
    /%%|%n|%(?:\d+\$)?[-#+ 0,(<]{0,8}\d*(?:\.\d+)?(?:[bBhHsScCdoxXeEfgGaA]|[tT][a-zA-Z])/g,
  )) {
    if (token[0] === "%%" || token[0] === "%n") continue;
    segments.push(value.slice(start, token.index).replaceAll("%%", "%").replaceAll("%n", "\n"));
    start = token.index + token[0].length;
  }
  if (start === 0) return { value: value.replaceAll("%%", "%").replaceAll("%n", "\n") };
  segments.push(value.slice(start).replaceAll("%%", "%").replaceAll("%n", "\n"));
  return { value, segments };
}

function kotlinTextPattern(literal: string): TextPattern | null {
  const value = decodeKotlinString(literal);
  if (value === null) return null;
  const raw = literal.startsWith('"""') ? literal.slice(3, -3) : literal.slice(1, -1);
  const tokens = literal.startsWith('"""')
    ? /\$(?:\{[^{}]+\}|[\p{L}_][\p{L}\p{N}_]*)/gu
    : /\\[\s\S]|\$(?:\{[^{}]+\}|[\p{L}_][\p{L}\p{N}_]*)/gu;
  const segments: string[] = [];
  let start = 0;
  const decode = (part: string) =>
    literal.startsWith('"""') ? part : (decodeKotlinString(`"${part}"`) ?? part);
  for (const token of raw.matchAll(tokens)) {
    if (!token[0].startsWith("$")) continue;
    segments.push(decode(raw.slice(start, token.index)));
    start = token.index + token[0].length;
  }
  if (start === 0) return { value };
  segments.push(decode(raw.slice(start)));
  return { value, segments };
}

function matchesSegments(label: string, segments: readonly string[]) {
  const first = segments[0] ?? "";
  const last = segments.at(-1) ?? "";
  if (!label.startsWith(first) || !label.endsWith(last)) return false;
  let offset = first.length;
  const end = label.length - last.length;
  for (const segment of segments.slice(1, -1)) {
    const index = label.indexOf(segment, offset);
    if (index < 0) return false;
    offset = index + segment.length;
  }
  return offset <= end;
}

function textPenalty(pattern: TextPattern, label: string) {
  const { value, segments } = pattern;
  if (value === label) return 0;
  const lower = label.toLowerCase();
  if (value.toLowerCase() === lower) return 5;
  if (segments && segments.join("").replace(/\s/g, "").length >= 3) {
    if (matchesSegments(label, segments)) return 8;
    if (
      matchesSegments(
        lower,
        segments.map((segment) => segment.toLowerCase()),
      )
    )
      return 13;
  }
  return Infinity;
}

function resourceKey(value: string) {
  const token = stringReference.exec(value);
  return token ? `${token[1]}/${token[2]}` : undefined;
}

function indexResourceVariants(resources: readonly ResourceFile[]) {
  const variants = new Map<string, AndroidResourceValue[]>();
  for (const { values } of resources) {
    for (const value of values) {
      const key = `${value.type}/${value.name}`;
      const group = variants.get(key);
      if (group) group.push(value);
      else variants.set(key, [value]);
    }
  }
  return variants;
}

function labelMatcher(
  labels: readonly string[],
  variants: ReturnType<typeof indexResourceVariants>,
) {
  const matches = (pattern: TextPattern) =>
    labels.reduce((best, label) => Math.min(best, textPenalty(pattern, label)), Infinity);
  const keys = new Map<string, number>();
  const definitions = new Map<AndroidResourceValue, number>();
  for (const [key, values] of variants) {
    const explicit = labels.includes("@" + key);
    let best = Infinity;
    for (const value of values) {
      const alias = resourceKey(value.value);
      const targets = alias ? (variants.get(alias) ?? []) : [value];
      const penalty = targets.reduce(
        (best, target) => Math.min(best, matches(formatPattern(target.value))),
        explicit ? 0 : Infinity,
      );
      if (penalty < Infinity) definitions.set(value, penalty);
      best = Math.min(best, penalty);
    }
    if (best < Infinity) keys.set(key, best);
  }
  for (const label of labels) {
    const key = resourceKey(label);
    if (key) keys.set(key, 0);
  }
  return { matches, keys, definitions };
}

function distinctLabels(values: readonly (string | undefined)[]) {
  return [...new Set(values.flatMap((value) => (value?.trim() ? [value.trim()] : [])))];
}

function kotlinSource(file: SourceFile, inspectComposables: boolean) {
  const code = kotlinCodeWithoutComments(file.content);
  const literals = new Map(
    Array.from(code.matchAll(kotlinLiteral), ({ 0: literal, index }) => [index, literal]),
  );
  const identifiers = code.replace(kotlinLiteral, (literal) => literal.replace(/[^\r\n]/g, " "));
  const isKotlin = file.relativePath.endsWith(".kt");
  const isCompose = isKotlin && /@(?:[\w.]+\.)?Composable\b/.test(identifiers);
  const values = new Map<string, string>();
  const tags: Array<{ index: number; tag: string }> = [];
  if (isKotlin) {
    const initializer = /\bval\s+(\w+)(?:\s*:\s*(?:kotlin\.)?String)?\s*=/g;
    for (const match of identifiers.matchAll(initializer)) {
      const offset = match.index + match[0].length;
      const start = offset + (code.slice(offset).match(/^\s*/)?.[0].length ?? 0);
      const literal = literals.get(start);
      const name = match[1];
      if (!literal?.startsWith('"') || !name) continue;
      const remainder = code.slice(start + literal.length);
      if (!/^[^\S\r\n]*(?:$|[;\r\n},])/.test(remainder) || /^\s*\+/.test(remainder)) continue;
      const pattern = kotlinTextPattern(literal);
      if (pattern && !pattern.segments) values.set(name, pattern.value);
    }
    for (const match of identifiers.matchAll(/\btestTag\s*\((?:\s*tag\s*=)?/g)) {
      const offset = match.index + match[0].length;
      const start = offset + (code.slice(offset).match(/^\s*/)?.[0].length ?? 0);
      const literal = literals.get(start);
      const reference = /^(?:\w+\.)*(\w+)\s*[,)]/.exec(code.slice(start))?.[1];
      const pattern =
        literal?.startsWith('"') && /^\s*[,)]/.test(code.slice(start + literal.length))
          ? kotlinTextPattern(literal)
          : null;
      const tag = pattern && !pattern.segments ? pattern.value : values.get(reference ?? "");
      if (tag) tags.push({ index: match.index, tag });
    }
  }
  return {
    file,
    identifiers,
    literals,
    tags,
    isCompose,
    isKotlin,
    composables:
      isCompose && inspectComposables ? extractComposeEntries(file.content, file.relativePath) : [],
  };
}

type JvmSource = ReturnType<typeof kotlinSource>;

function activitySources(sources: readonly JvmSource[], activityName: string, packageName: string) {
  const separator = activityName.lastIndexOf("/");
  const component = activityName.slice(separator + 1).split("$")[0] ?? "";
  const activity = shortClassName(component);
  const expectedPackage =
    component.startsWith(".") || !component.includes(".")
      ? packageName || (separator >= 0 ? activityName.slice(0, separator) : "")
      : component.slice(0, component.lastIndexOf("."));
  const candidates = sources.flatMap((source) => {
    const declaration = Array.from(
      source.identifiers.matchAll(/\b(?:class|object)\s+([\w$]+)/g),
    ).find((match) => match[1] === activity);
    if (
      !declaration &&
      NodePath.posix.basename(source.file.relativePath).replace(jvmPath, "") !== activity
    ) {
      return [];
    }
    const actualPackage = /\bpackage\s+([\w.]+)/.exec(source.identifiers)?.[1];
    return [
      {
        ...source,
        name: activity,
        index: declaration?.index ?? 0,
        expectedPackage: actualPackage === expectedPackage,
      },
    ];
  });
  return candidates.sort(
    (a, b) =>
      Number(b.expectedPackage) - Number(a.expectedPackage) ||
      Number(isTestSource(a.file.relativePath)) - Number(isTestSource(b.file.relativePath)),
  )[0];
}

function activeScreen(sources: readonly JvmSource[], activity: ReturnType<typeof activitySources>) {
  const layouts = new Set<string>();
  const screens = new Set<string>();
  if (!activity) return { layouts, screens };
  for (const ref of activity.identifiers.matchAll(
    /\b(?:R\s*\.\s*layout\s*\.\s*([\w$]+)|([A-Z]\w*)Binding)\b/g,
  )) {
    if (ref[1]) layouts.add(ref[1]);
    else if (ref[2]) layouts.add(layoutName(ref[2]));
  }
  const byComposable = new Map<string, JvmSource[]>();
  for (const source of sources) {
    if (isTestSource(source.file.relativePath)) continue;
    for (const entry of source.composables) {
      const owners = byComposable.get(entry.name);
      if (owners) owners.push(source);
      else byComposable.set(entry.name, [source]);
    }
  }
  if (activity.isCompose || /\bsetContent\s*[({]/.test(activity.identifiers)) {
    screens.add(activity.file.relativePath);
  }
  const pending: JvmSource[] = [activity];
  const visited = new Set([activity.file.relativePath]);
  for (const source of pending) {
    for (const call of source.identifiers.matchAll(/\b(fun\s+)?(\w+)\s*[({]/g)) {
      if (call[1]) continue;
      for (const screen of byComposable.get(call[2] ?? "") ?? []) {
        screens.add(screen.file.relativePath);
        if (!visited.has(screen.file.relativePath)) {
          visited.add(screen.file.relativePath);
          pending.push(screen);
        }
      }
    }
  }
  return { layouts, screens };
}

export async function resolveViewToSource(input: {
  cwd: string;
  resourceId?: string;
  text?: string;
  contentDesc?: string;
  hint?: string;
  className?: string;
  packageName?: string;
  activityName?: string;
  ancestorIds?: readonly string[];
  siblingTexts?: readonly string[];
}): Promise<AndroidSourceMatch[]> {
  const shortId = androidShortId(input.resourceId ?? "");
  const shortClass = shortClassName(input.className ?? "");
  const customClass =
    input.className && !frameworkClass.test(input.className) ? input.className : "";
  const labels = distinctLabels([input.text, input.contentDesc, input.hint]);
  const siblings = distinctLabels(input.siblingTexts ?? []);
  const ancestorIds = new Set((input.ancestorIds ?? []).map(androidShortId).filter(Boolean));
  if (
    !shortId &&
    !labels.length &&
    !siblings.length &&
    !ancestorIds.size &&
    !customClass &&
    !input.activityName
  ) {
    return [];
  }

  const files = await listWorkspaceFiles(input.cwd);
  const resources =
    labels.length || siblings.length
      ? await readResourceFiles(
          input.cwd,
          files.filter((path) => stringsPath.test(path)),
        )
      : [];
  const variants = indexResourceVariants(resources);
  const label = labelMatcher(labels, variants);
  const xmlFiles: Array<{
    file: SourceFile;
    name: string;
    nodes: XmlLayoutNode[];
    includes: XmlLayoutNode[];
  }> = [];
  const jvmFiles: JvmSource[] = [];
  for (const path of files) {
    if (isAndroidLayoutPath(path)) {
      const file = await readSource(input.cwd, path);
      const nodes = Array.from(layoutNodes(parseWorkspaceXmlLayout(file.content)));
      xmlFiles.push({
        file,
        name: NodePath.posix.basename(path, ".xml"),
        nodes,
        includes: nodes.filter(
          (node) => node.tag === "include" && node.attributes.layout?.startsWith("@layout/"),
        ),
      });
    } else if (jvmPath.test(path)) {
      jvmFiles.push(
        kotlinSource(
          await readSource(input.cwd, path),
          Boolean(input.activityName) || siblings.length >= 2,
        ),
      );
    }
  }

  const activity = input.activityName
    ? activitySources(jvmFiles, input.activityName, input.packageName ?? "")
    : undefined;
  const screen = activeScreen(jvmFiles, activity);
  const matches: Array<AndroidSourceMatch & { score: number }> = [];
  const deferred: Array<() => void> = [];
  const matchedLayouts = new Set<string>();
  const pathBonuses = new Map<string, number>();
  let weakestUiScore = Infinity;
  const textValues = (node: XmlLayoutNode) =>
    distinctLabels([
      node.text,
      node.attributes["android:contentDescription"],
      node.attributes["android:hint"],
    ]);
  const workspaceLayouts = new Map<string, typeof xmlFiles>();
  for (const layout of xmlFiles) {
    const variants = workspaceLayouts.get(layout.name);
    if (variants) variants.push(layout);
    else workspaceLayouts.set(layout.name, [layout]);
  }
  for (const name of screen.layouts) {
    for (const layout of workspaceLayouts.get(name) ?? []) {
      for (const include of layout.includes) {
        const child = include.attributes.layout?.slice(8);
        if (child) screen.layouts.add(child);
      }
    }
  }

  const siblingMatchers = siblings.map((value) => ({ value, ...labelMatcher([value], variants) }));
  function siblingHits(patterns: readonly TextPattern[], keys: ReadonlySet<string>) {
    let count = 0;
    const sources = new Set<string>();
    for (const sibling of siblingMatchers) {
      let matched = false;
      for (const key of keys) {
        if (sibling.keys.has(key) || sibling.value === key.split("/")[1]) {
          sources.add(key);
          matched = true;
        }
      }
      for (const pattern of patterns) {
        if (sibling.matches(pattern) < Infinity) {
          sources.add(pattern.value);
          matched = true;
        }
      }
      if (matched) count++;
      if (count >= 3 && sources.size >= 2) break;
    }
    return { count, hasContext: count >= 2 && sources.size >= 2 };
  }

  function add(
    file: SourceFile,
    { startLine, endLine }: { startLine: number; endLine: number },
    kind: MatchKind,
    confidence: Confidence,
    base: number,
    symbol: string,
    reason?: string,
  ) {
    let score = base + (pathBonuses.get(file.relativePath) ?? 0);
    if (isTestSource(file.relativePath)) {
      score -= 45;
      confidence = confidence === "high" ? "medium" : "low";
    }
    if (kind !== "strings-xml" && kind !== "activity" && !(kind === "compose-text" && base <= 28)) {
      weakestUiScore = Math.min(weakestUiScore, score);
    }
    matches.push({
      relativePath: file.relativePath,
      absolutePath: file.absolutePath,
      startLine,
      endLine,
      kind,
      confidence,
      score,
      symbol,
      snippet: file.lines.slice(startLine - 1, Math.min(endLine, startLine + 39)).join("\n"),
      ...(reason ? { reason } : {}),
    });
  }

  for (const { file, name, nodes } of xmlFiles) {
    const ancestors = nodes.filter((node) => ancestorIds.has(node.viewId));
    const matchedIds = new Set(ancestors.map((node) => node.viewId));
    const patterns: TextPattern[] = [];
    const keys = new Set<string>();
    for (const node of nodes) {
      for (const value of textValues(node)) {
        const key = resourceKey(value);
        if (key) keys.add(key);
        else patterns.push(formatPattern(value));
      }
    }
    const hits = siblingHits(patterns, keys);
    pathBonuses.set(
      file.relativePath,
      (screen.layouts.has(name) ? 25 : 0) +
        Math.min(30, matchedIds.size * 15) +
        Math.min(24, hits.count * 8),
    );
    const directStart = matches.length;
    for (const node of nodes) {
      if (shortId && node.viewId === shortId) {
        const declaration = node.attributes["android:id"] === `@+id/${shortId}`;
        add(file, node, "xml-id", declaration ? "high" : "medium", declaration ? 100 : 75, shortId);
      }
      for (const value of textValues(node)) {
        const key = resourceKey(value);
        const penalty = key
          ? (label.keys.get(key) ?? Infinity)
          : label.matches(formatPattern(value));
        if (penalty < Infinity) {
          add(
            file,
            node,
            "xml-text",
            "medium",
            70 + (node.shortTag === shortClass ? 10 : 0) - penalty,
            value,
          );
        }
      }
      if (
        customClass &&
        (node.tag === customClass || (node.tag === "view" && node.attributes.class === customClass))
      ) {
        add(file, node, "activity", "low", 20, customClass);
      }
    }
    if (matches.slice(directStart).some(({ kind }) => kind === "xml-id" || kind === "xml-text")) {
      matchedLayouts.add(name);
    }

    const closest = Array.from(ancestorIds, (id) =>
      ancestors.find((node) => node.viewId === id),
    ).find((node) => node !== undefined);
    const root = nodes[0];
    if (closest) {
      deferred.push(() =>
        add(file, closest, "xml-id", "medium", 50, closest.viewId, `ancestor #${closest.viewId}`),
      );
    } else if (hits.hasContext && root) {
      deferred.push(() => add(file, root, "xml-text", "low", 40, name, "screen context"));
    }
  }

  const bindingId = bindingName(shortId);
  const ancestorBindings = new Map([...ancestorIds].map((id) => [bindingName(id), id]));
  for (const { file, identifiers, literals, tags, isCompose, isKotlin, composables } of jvmFiles) {
    const lineAt = sourceLineLookup(file.content);
    const span = (index: number, length = 1) => ({
      startLine: lineAt(index),
      endLine: lineAt(index + length - 1),
    });
    const references = Array.from(
      identifiers.matchAll(
        /\b(?:R\s*\.\s*(id|string|plurals|array)\s*\.\s*([\w$]+)|binding\s*\.\s*([\w$]+))/g,
      ),
    );
    const keys = new Set<string>();
    const matchedIds = new Set<string>();
    for (const [, type, name, binding] of references) {
      if (isKotlin) {
        const id = binding ? ancestorBindings.get(binding) : name;
        if ((binding || type === "id") && id && ancestorIds.has(id)) matchedIds.add(id);
      }
      if (name && type && type !== "id") keys.add(`${type}/${name}`);
    }
    for (const { tag } of tags) {
      if (ancestorIds.has(tag)) matchedIds.add(tag);
    }
    const strings = Array.from(literals, ([index, literal]) => ({
      index,
      length: literal.length,
      pattern: literal.startsWith('"') && isKotlin ? kotlinTextPattern(literal) : null,
    })).flatMap(({ index, length, pattern }) => (pattern ? [{ index, length, pattern }] : []));
    const hits = isKotlin
      ? siblingHits(
          strings.map(({ pattern }) => pattern),
          keys,
        )
      : { count: 0, hasContext: false };
    pathBonuses.set(
      file.relativePath,
      (screen.screens.has(file.relativePath) ? 25 : 0) +
        Math.min(30, matchedIds.size * 15) +
        Math.min(24, hits.count * 8),
    );

    for (const { index, tag } of tags) {
      if (shortId && tag === shortId) add(file, span(index), "compose-tag", "high", 100, shortId);
    }
    for (const { index, length, pattern } of strings) {
      const penalty = label.matches(pattern.segments ? pattern : formatPattern(pattern.value));
      if (penalty < Infinity) {
        add(
          file,
          span(index, length),
          "compose-text",
          isCompose ? "medium" : "low",
          (isCompose ? 68 : 28) - penalty,
          pattern.value,
        );
      }
    }
    for (const ref of references) {
      const [, type, name, binding] = ref;
      const location = span(ref.index, ref[0].length);
      if (shortId && ((type === "id" && name === shortId) || binding === bindingId)) {
        add(file, location, "kotlin-id", "medium", 72, shortId);
      } else if (name && type && type !== "id") {
        const penalty = label.keys.get(`${type}/${name}`);
        if (penalty !== undefined)
          add(file, location, "compose-text", "medium", 68 - penalty, name);
      }
    }
    if (file.relativePath === activity?.file.relativePath) {
      add(file, span(activity.index), "activity", "low", 20, activity.name);
    } else if (
      customClass &&
      NodePath.posix.basename(file.relativePath).replace(jvmPath, "") === shortClass
    ) {
      const declaration = Array.from(identifiers.matchAll(/\b(?:class|object)\s+([\w$]+)/g)).find(
        (match) => match[1] === shortClass,
      );
      add(file, span(declaration?.index ?? 0), "activity", "low", 20, shortClass);
    }
    if (isCompose && hits.hasContext) {
      const entry = composables[0];
      deferred.push(() =>
        add(
          file,
          entry ?? span(0),
          "compose-text",
          "low",
          40,
          entry?.name ?? NodePath.posix.basename(file.relativePath),
          "screen context",
        ),
      );
    }
  }

  if (!matches.some(({ kind, confidence }) => kind !== "activity" && confidence !== "low")) {
    for (const contextMatch of deferred) contextMatch();
  }
  for (const { file, includes } of xmlFiles) {
    for (const node of includes) {
      const target = node.attributes.layout?.slice(8);
      if (target && matchedLayouts.has(target))
        add(file, node, "xml-include", "medium", 55, target);
    }
  }
  const defaultDefinitions = new Set<string>();
  for (const { file, values, isDefault } of resources) {
    for (const value of values) {
      const penalty = label.definitions.get(value);
      if (penalty === undefined) continue;
      const key = JSON.stringify([value.type, value.name, value.value]);
      if (!isDefault && defaultDefinitions.has(key)) continue;
      if (isDefault) defaultDefinitions.add(key);
      add(
        file,
        value,
        "strings-xml",
        "low",
        Math.min(35 - penalty, weakestUiScore - 1),
        value.name,
      );
    }
  }

  const confidenceOrder = { high: 0, medium: 1, low: 2 };
  const seen = new Set<string>();
  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        confidenceOrder[a.confidence] - confidenceOrder[b.confidence] ||
        a.relativePath.localeCompare(b.relativePath) ||
        a.startLine - b.startLine,
    )
    .filter(({ relativePath, startLine, endLine, kind, symbol }) => {
      const key = JSON.stringify([relativePath, startLine, endLine, kind, symbol]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 12);
}

export async function resolveAndroidLayoutFile(cwd: string, relativePath: string): Promise<string> {
  const requestedPath = resolveSafeWorkspacePath(cwd, relativePath);
  const root = await NodeFSP.realpath(NodePath.resolve(cwd));
  const absolutePath = await NodeFSP.realpath(requestedPath);
  const actualRelative = NodePath.relative(root, absolutePath);
  if (
    resolveSafeWorkspacePath(root, actualRelative) !== absolutePath ||
    !isAndroidLayoutPath(relativePath) ||
    !isAndroidLayoutPath(actualRelative) ||
    actualRelative.split(NodePath.sep).some((segment) => ignoredDirectories.has(segment))
  ) {
    throw new AndroidLayoutRequestError({
      message: "Expected an Android XML layout inside the workspace",
    });
  }
  return absolutePath;
}

async function xmlLayoutDocument(
  relativePath: string,
  absolutePath: string,
  content: string,
  cwd?: string,
): Promise<XmlLayoutDocument> {
  const resources = cwd === undefined ? undefined : await readXmlResources(cwd);
  return {
    relativePath,
    absolutePath,
    root: parseWorkspaceXmlLayout(content),
    lineCount: content.split(/\r\n|\r|\n/).length,
    ...(resources ? { resources } : {}),
  };
}

async function readXmlResources(cwd: string): Promise<AndroidXmlResources> {
  const files = await listWorkspaceFiles(cwd);
  const resourceFiles = await readResourceFiles(
    cwd,
    files.filter((path) => valuesPath.test(path)),
  );
  const types = ["string", "color", "dimen"] as const;
  const values = new Map<string, string>();
  for (const { values: entries } of resourceFiles) {
    for (const { type, name, value } of entries) {
      const key = type + "/" + name;
      if (!values.has(key)) values.set(key, value);
    }
  }
  const resources: AndroidXmlResources = { strings: {}, colors: {}, dimens: {} };
  for (const type of types) {
    resources[(type + "s") as keyof AndroidXmlResources] = Object.fromEntries(
      Array.from(values).flatMap(([key, value]) => {
        if (!key.startsWith(type + "/")) return [];
        const alias = /^@(string|color|dimen)\/([\w.]+)$/.exec(value);
        const target = alias ? values.get(value.slice(1)) : undefined;
        return [
          [
            key.slice(type.length + 1),
            target !== undefined && !target.startsWith("@") ? target : value,
          ],
        ];
      }),
    );
  }
  return resources;
}

async function readLayoutFile(absolutePath: string) {
  const file = await NodeFSP.open(
    absolutePath,
    NodeFSP.constants.O_RDONLY |
      (NodeFSP.constants.O_NOFOLLOW ?? 0) |
      (NodeFSP.constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile())
      throw new AndroidLayoutRequestError({ message: "Expected an Android XML layout file" });
    return { content: await file.readFile("utf8"), mode: stat.mode & 0o777 };
  } finally {
    await file.close();
  }
}

export async function readAndroidLayout(
  relativePath: string,
  absolutePath: string,
  cwd?: string,
): Promise<XmlLayoutDocument> {
  const { content } = await readLayoutFile(absolutePath);
  return xmlLayoutDocument(relativePath, absolutePath, content, cwd);
}

export async function updateAndroidLayoutAttribute(input: {
  cwd?: string;
  relativePath: string;
  absolutePath: string;
  startLine: number;
  endLine: number;
  name: string;
  value: string | null;
}): Promise<XmlLayoutDocument> {
  const { relativePath, absolutePath, startLine, endLine, name, value } = input;
  const { content, mode } = await readLayoutFile(absolutePath);
  const updated = updateXmlNodeAttribute(content, startLine, endLine, name, value);
  const document = await xmlLayoutDocument(relativePath, absolutePath, updated, input.cwd);
  if (!document.root)
    throw new AndroidLayoutRequestError({ message: "The edit produced an invalid XML layout" });
  if (updated === content) return document;
  const temporaryDirectory = await NodeFSP.mkdtemp(
    NodePath.join(NodePath.dirname(absolutePath), ".layout-edit-"),
  );
  const temporaryPath = NodePath.join(temporaryDirectory, "layout.xml");
  try {
    await NodeFSP.writeFile(temporaryPath, updated, { flag: "wx", mode });
    await NodeFSP.chmod(temporaryPath, mode);
    await NodeFSP.rename(temporaryPath, absolutePath);
  } finally {
    await NodeFSP.rm(temporaryDirectory, { recursive: true, force: true });
  }
  return document;
}
