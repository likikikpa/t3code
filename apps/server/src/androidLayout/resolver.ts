// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import type * as NodeFS from "node:fs";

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
  type ComposeEntry,
  type XmlLayoutDocument,
  type XmlLayoutNode,
} from "./types.ts";

const ignoredDirectories = new Set([
  "node_modules",
  "build",
  "dist",
  "out",
  "target",
  "vendor",
  "venv",
  "__pycache__",
  "Sdk",
  "platforms",
  "system-images",
  "ndk",
  "emulator",
  "build-tools",
  "cmdline-tools",
  "platform-tools",
  "sources",
  "skins",
]);
const gradleBuild = /^build\.gradle(?:\.kts)?$/;
const projectMarker = /^(?:(?:settings|build)\.gradle(?:\.kts)?|AndroidManifest\.xml)$/;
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

function isIgnoredDirectory(name: string) {
  return name.startsWith(".") || ignoredDirectories.has(name);
}

const readDirectory = (path: string): Promise<NodeFS.Dirent[]> =>
  NodeFSP.readdir(path, { withFileTypes: true });

function isMissing(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function isDirectory(path: string) {
  try {
    return (await NodeFSP.lstat(path)).isDirectory();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function hasProjectMarker(entries: readonly NodeFS.Dirent[]) {
  return entries.some((entry) => entry.isFile() && projectMarker.test(entry.name));
}

function projectDirectories(entries: readonly NodeFS.Dirent[]) {
  return entries
    .filter((entry) => entry.isDirectory() && !isIgnoredDirectory(entry.name))
    .map((entry) => entry.name)
    .sort();
}

async function projectMatchesPackage(root: string, packageName: string) {
  const modules = [root, NodePath.join(root, "app")];
  const markers = [
    "build.gradle",
    "build.gradle.kts",
    "AndroidManifest.xml",
    "src/main/AndroidManifest.xml",
  ];
  const matches = await Promise.all(
    modules.flatMap((module) =>
      markers.map(async (name) => {
        const path = NodePath.join(module, name);
        try {
          const stat = await NodeFSP.lstat(path);
          return stat.isFile() && declaredPackages(await readSource(path, stat)).has(packageName);
        } catch (error) {
          if (isMissing(error)) return false;
          throw error;
        }
      }),
    ),
  );
  if (matches.some(Boolean)) return true;
  const packagePath = packageName.replaceAll(".", "/");
  const sourcePaths = modules.flatMap((module) =>
    ["java", "kotlin"].map((language) => NodePath.join(module, "src/main", language, packagePath)),
  );
  return (await Promise.all(sourcePaths.map(isDirectory))).some(Boolean);
}

async function projectRoots(
  root: string,
  entriesAt: (directory: string) => Promise<NodeFS.Dirent[]>,
  packageName?: string,
) {
  const entries = await entriesAt("");
  if (hasProjectMarker(entries)) return [""];
  const children = projectDirectories(entries);
  const app = children.includes("app") ? await entriesAt("app") : [];
  if (
    hasProjectMarker(app) ||
    (entries.some((entry) => entry.isDirectory() && entry.name === "res") &&
      (await isDirectory(NodePath.join(root, "res/layout")))) ||
    (app.some((entry) => entry.isDirectory() && entry.name === "res") &&
      (await isDirectory(NodePath.join(root, "app/res/layout"))))
  ) {
    return [""];
  }

  const projects = (
    await Promise.all(
      children.map(async (child) => {
        const entries = await entriesAt(child);
        if (hasProjectMarker(entries)) return [child];
        const nested = await Promise.all(
          projectDirectories(entries).map(async (name) => {
            const directory = `${child}/${name}`;
            return hasProjectMarker(await entriesAt(directory)) ? [directory] : [];
          }),
        );
        return nested.flat();
      }),
    )
  ).flat();

  if (packageName && /^[\w]+(?:\.[\w]+)*$/.test(packageName)) {
    const matches = await Promise.all(
      projects.map((project) => projectMatchesPackage(NodePath.join(root, project), packageName)),
    );
    const matchedProject = projects.find((_, index) => matches[index]);
    if (matchedProject) return [matchedProject];
  }
  return projects.length ? projects : [""];
}

async function listWorkspaceFiles(cwd: string, packageName?: string): Promise<string[]> {
  const root = resolveSafeWorkspacePath(cwd, ".");
  const discoveredDirectories = new Map<string, Promise<NodeFS.Dirent[]>>();
  const entriesAt = (directory: string) => {
    const existing = discoveredDirectories.get(directory);
    if (existing) return existing;
    const entries = readDirectory(NodePath.join(root, directory));
    discoveredDirectories.set(directory, entries);
    return entries;
  };
  const files: string[] = [];
  const directories = await projectRoots(root, entriesAt, packageName);
  while (directories.length > 0) {
    const batch = directories.splice(-32);
    await Promise.all(
      batch.map(async (directory) => {
        const entries =
          discoveredDirectories.get(directory) ?? readDirectory(NodePath.join(root, directory));
        for (const entry of await entries) {
          const relative = directory ? `${directory}/${entry.name}` : entry.name;
          if (entry.isDirectory() && !isIgnoredDirectory(entry.name)) directories.push(relative);
          if (
            entry.isFile() &&
            (jvmPath.test(entry.name) ||
              projectMarker.test(entry.name) ||
              layoutPath.test(relative) ||
              valuesPath.test(relative))
          ) {
            files.push(relative);
          }
        }
      }),
    );
  }
  return files.sort();
}

type SourceFile = {
  relativePath: string;
  absolutePath: string;
  content: string;
  lines: string[];
};

interface CachedSource {
  file: Omit<SourceFile, "relativePath" | "lines">;
  lines?: string[];
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  xml?: ReturnType<typeof xmlSource>;
  resourceValues?: ResourceValue[];
  jvm?: ReturnType<typeof kotlinSource>;
  composables?: ComposeEntry[];
  packages?: Set<string>;
  searchableContent?: string;
  hasDynamicText?: boolean;
}

const sourceCache = new Map<string, CachedSource>();
const sourceCacheLimit = 2000;

async function readSource(absolutePath: string, knownStat?: NodeFS.Stats): Promise<CachedSource> {
  const { mtimeMs, ctimeMs, size } = knownStat ?? (await NodeFSP.stat(absolutePath));
  const cached = sourceCache.get(absolutePath);
  sourceCache.delete(absolutePath);
  if (cached?.mtimeMs === mtimeMs && cached.ctimeMs === ctimeMs && cached.size === size) {
    sourceCache.set(absolutePath, cached);
    return cached;
  }
  const content = await NodeFSP.readFile(absolutePath, "utf8");
  const entry: CachedSource = {
    file: { absolutePath, content },
    mtimeMs,
    ctimeMs,
    size,
  };
  if (sourceCache.size >= sourceCacheLimit) {
    const oldest = sourceCache.keys().next().value;
    if (oldest !== undefined) sourceCache.delete(oldest);
  }
  sourceCache.set(absolutePath, entry);
  return entry;
}

async function readWorkspaceSource(cwd: string, relativePath: string) {
  const source = await readSource(NodePath.resolve(cwd, relativePath));
  return {
    source,
    file: {
      ...source.file,
      relativePath,
      get lines() {
        return (source.lines ??= source.file.content.split(/\r\n|\r|\n/));
      },
    },
  };
}

function declaredPackages(source: CachedSource) {
  const { absolutePath, content } = source.file;
  return (source.packages ??= new Set(
    Array.from(
      absolutePath.endsWith(".xml")
        ? content
            .replace(/<!--[\s\S]*?-->/g, "")
            .matchAll(/<manifest\b[^>]*?\bpackage\s*=\s*["']([^"']+)["']/g)
        : kotlinCodeWithoutComments(content).matchAll(
            /\b(?:applicationId|namespace)\s*(?:[=(]\s*)?["']([^"']+)["']/g,
          ),
      (match) => match[1] ?? "",
    ),
  ));
}

function composeEntries(source: CachedSource) {
  return (source.composables ??= /@[^\r\n]*\b(?:Composable|Preview)\b/.test(source.file.content)
    ? extractComposeEntries(source.file.content, source.file.absolutePath)
    : []);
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
      const { file } = await readWorkspaceSource(cwd, relativePath);
      result.xmlLayouts.push({
        relativePath,
        name,
        folder: NodePath.posix.basename(NodePath.posix.dirname(relativePath)),
        lineCount: file.lines.length,
      });
    } else if (relativePath.endsWith(".kt")) {
      const { source } = await readWorkspaceSource(cwd, relativePath);
      const entries = composeEntries(source);
      if (entries.length) result.composeFiles.push({ relativePath, name, entries });
    } else if (!result.isAndroidProject && gradleBuild.test(name)) {
      const { file } = await readWorkspaceSource(cwd, relativePath);
      result.isAndroidProject =
        /\bcom\.android\.(?:application|library|test|dynamic-feature)\b/.test(file.content);
    }
  }
  result.isAndroidProject ||= result.composeFiles.length > 0;
  return result;
}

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
  values: ResourceValue[];
  isDefault: boolean;
}

type ResourceValue = AndroidResourceValue & { pattern: TextPattern };

async function readResourceFile(cwd: string, path: string): Promise<ResourceFile> {
  const { source, file } = await readWorkspaceSource(cwd, path);
  source.resourceValues ??= parseAndroidResourceValues(file.content).map((value) => ({
    ...value,
    pattern: formatPattern(value.value),
  }));
  return { file, values: source.resourceValues, isDefault: defaultValuesPath.test(path) };
}

async function readResourceFiles(cwd: string, files: readonly string[]) {
  const resources = await Promise.all(files.map((path) => readResourceFile(cwd, path)));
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

type TextPattern = {
  value: string;
  lower: string;
  segments?: string[];
  lowerSegments?: string[];
};

function textPattern(value: string, segments?: string[]): TextPattern {
  return segments && segments.join("").replace(/\s/g, "").length >= 3
    ? {
        value,
        lower: value.toLowerCase(),
        segments,
        lowerSegments: segments.map((part) => part.toLowerCase()),
      }
    : { value, lower: value.toLowerCase() };
}

function formatPattern(value: string): TextPattern {
  if (!value.includes("%")) return textPattern(value);
  const segments: string[] = [];
  let start = 0;
  for (const token of value.matchAll(
    /%%|%n|%(?:\d+\$)?[-#+ 0,(<]{0,8}\d*(?:\.\d+)?(?:[bBhHsScCdoxXeEfgGaA]|[tT][a-zA-Z])/g,
  )) {
    if (token[0] === "%%" || token[0] === "%n") continue;
    segments.push(value.slice(start, token.index).replaceAll("%%", "%").replaceAll("%n", "\n"));
    start = token.index + token[0].length;
  }
  if (start === 0) return textPattern(value.replaceAll("%%", "%").replaceAll("%n", "\n"));
  segments.push(value.slice(start).replaceAll("%%", "%").replaceAll("%n", "\n"));
  return textPattern(value, segments);
}

function kotlinTextPattern(literal: string): { value: string; segments?: string[] } | null {
  const value = decodeKotlinString(literal);
  if (value === null) return null;
  if (!literal.includes("$")) return { value };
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

function resourceKey(value: string) {
  if (!value.startsWith("@")) return undefined;
  const token = stringReference.exec(value);
  return token ? `${token[1]}/${token[2]}` : undefined;
}

function indexResourceVariants(resources: readonly ResourceFile[]) {
  const variants = new Map<string, ResourceValue[]>();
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
  const labelSet = new Set(labels);
  const lowerLabels = labels.map((value) => value.toLowerCase());
  const lowerSet = new Set(lowerLabels);
  const matches = ({ value, lower, segments, lowerSegments }: TextPattern) => {
    if (labelSet.has(value)) return 0;
    if (lowerSet.has(lower)) return 5;
    if (segments && labels.some((label) => matchesSegments(label, segments))) return 8;
    if (lowerSegments && lowerLabels.some((label) => matchesSegments(label, lowerSegments)))
      return 13;
    return Infinity;
  };
  const keys = new Map<string, number>();
  const definitions = new Map<AndroidResourceValue, number>();
  const matchText = (text: TextPattern | string) =>
    typeof text === "string" ? (keys.get(text) ?? Infinity) : matches(text);
  if (labels.length === 0) return { matches, keys, definitions, matchText };
  for (const [key, values] of variants) {
    const explicit = labelSet.has("@" + key);
    let best = Infinity;
    for (const value of values) {
      const alias = resourceKey(value.value);
      const penalty = explicit
        ? 0
        : alias
          ? (variants.get(alias) ?? []).reduce(
              (best, target) => Math.min(best, matches(target.pattern)),
              Infinity,
            )
          : matches(value.pattern);
      if (penalty < Infinity) definitions.set(value, penalty);
      best = Math.min(best, penalty);
    }
    if (best < Infinity) keys.set(key, best);
  }
  for (const label of labels) {
    const key = resourceKey(label);
    if (key) keys.set(key, 0);
  }
  return { matches, keys, definitions, matchText };
}

function distinctLabels(values: readonly (string | undefined)[]) {
  return [...new Set(values.flatMap((value) => (value?.trim() ? [value.trim()] : [])))];
}

function jvmTextPattern(literal: string, isKotlin: boolean) {
  if (!literal.startsWith('"')) return undefined;
  const kotlin = isKotlin ? kotlinTextPattern(literal) : undefined;
  const value = isKotlin ? kotlin?.value : decodeKotlinString(literal);
  if (value == null) return undefined;
  return {
    pattern: kotlin?.segments ? textPattern(value, kotlin.segments) : formatPattern(value),
    symbol: value,
  };
}

function kotlinSource(content: string, isKotlin: boolean) {
  const code = kotlinCodeWithoutComments(content);
  const literals = new Map(
    Array.from(code.matchAll(kotlinLiteral), ({ 0: literal, index }) => [index, literal]),
  );
  const identifiers = code.replace(kotlinLiteral, (literal) => literal.replace(/[^\r\n]/g, " "));
  const isCompose = isKotlin && /@(?:[\w.]+\.)?Composable\b/.test(identifiers);
  const values = new Map<string, string>();
  const tags: Array<{ index: number; tag: string }> = [];
  if (isKotlin && identifiers.includes("testTag")) {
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
  const strings = Array.from(literals).flatMap(([index, literal]) => {
    const text = jvmTextPattern(literal, isKotlin);
    return text ? [{ index, length: literal.length, ...text }] : [];
  });
  const references = Array.from(
    identifiers.matchAll(
      /\b(?:R\s*\.\s*(id|string|plurals|array)\s*\.\s*([\w$]+)|binding\s*\.\s*([\w$]+))/g,
    ),
    (match) => {
      const [value, type, name, binding] = match;
      return {
        type,
        name,
        binding,
        resource: type && type !== "id" && name ? `${type}/${name}` : undefined,
        index: match.index,
        length: value.length,
      };
    },
  );
  let lookup: ReturnType<typeof sourceLineLookup> | undefined;
  return {
    identifiers,
    tags,
    isCompose,
    isKotlin,
    strings,
    lineAt: (index: number) => (lookup ??= sourceLineLookup(content))(index),
    references,
    keys: new Set(references.flatMap(({ resource }) => (resource ? [resource] : []))),
    patterns: strings.map(({ pattern }) => pattern),
  };
}

type JvmSource = ReturnType<typeof kotlinSource> & {
  file: SourceFile;
  composables: () => ComposeEntry[];
};

function jvmSource({ source, file }: Awaited<ReturnType<typeof readWorkspaceSource>>): JvmSource {
  const jvm = (source.jvm ??= kotlinSource(file.content, file.relativePath.endsWith(".kt")));
  return { ...jvm, file, composables: () => (jvm.isCompose ? composeEntries(source) : []) };
}

function xmlSource(content: string) {
  const nodes = Array.from(layoutNodes(parseWorkspaceXmlLayout(content)));
  const patterns: TextPattern[] = [];
  const keys = new Set<string>();
  const texts = nodes.flatMap((node) =>
    distinctLabels([
      node.text,
      node.attributes["android:contentDescription"],
      node.attributes["android:hint"],
    ]).map((value) => {
      const key = resourceKey(value);
      if (key) {
        keys.add(key);
        return { node, value, text: key };
      }
      const pattern = formatPattern(value);
      patterns.push(pattern);
      return { node, value, text: pattern };
    }),
  );
  return {
    nodes,
    includes: nodes.filter(
      (node) => node.tag === "include" && node.attributes.layout?.startsWith("@layout/"),
    ),
    patterns,
    keys,
    texts,
  };
}

async function readXmlSource(cwd: string, path: string) {
  const { source, file } = await readWorkspaceSource(cwd, path);
  const xml = (source.xml ??= xmlSource(file.content));
  return { ...xml, file, name: NodePath.posix.basename(path, ".xml") };
}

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
    for (const entry of source.composables()) {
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
  descendantTexts?: readonly string[];
  nearbyTexts?: readonly string[];
  inCompose?: boolean;
}): Promise<AndroidSourceMatch[]> {
  const shortId = androidShortId(input.resourceId ?? "");
  const shortClass = shortClassName(input.className ?? "");
  const customClass =
    input.className && !frameworkClass.test(input.className) ? input.className : "";
  const labels = distinctLabels([input.text, input.contentDesc, input.hint]);
  const descendants = distinctLabels(input.descendantTexts ?? []);
  const nearby = distinctLabels(input.nearbyTexts ?? []);
  const siblings = distinctLabels(input.siblingTexts ?? []);
  const ancestorIds = new Set((input.ancestorIds ?? []).map(androidShortId).filter(Boolean));
  if (
    !shortId &&
    !labels.length &&
    !descendants.length &&
    !nearby.length &&
    !siblings.length &&
    !ancestorIds.size &&
    !customClass &&
    !input.activityName
  ) {
    return [];
  }

  const files = await listWorkspaceFiles(input.cwd, input.packageName);
  const [resources, xmlFiles, jvmSources] = await Promise.all([
    labels.length || descendants.length || nearby.length || siblings.length
      ? readResourceFiles(
          input.cwd,
          files.filter((path) => stringsPath.test(path)),
        )
      : [],
    Promise.all(
      files.filter((path) => layoutPath.test(path)).map((path) => readXmlSource(input.cwd, path)),
    ),
    Promise.all(
      files
        .filter((path) => jvmPath.test(path))
        .map((path) => readWorkspaceSource(input.cwd, path)),
    ),
  ]);
  const variants = indexResourceVariants(resources);
  const label = labelMatcher(labels, variants);
  const descendantMatchers = descendants.map((value) => labelMatcher([value], variants));
  const nearbyMatcher = labelMatcher(nearby, variants);
  let candidates = jvmSources;
  if (!shortId && !customClass && !input.activityName && siblings.length === 0) {
    const referenceNames = new Set(
      [label, ...descendantMatchers, nearbyMatcher].flatMap(({ keys }) =>
        Array.from(keys.keys(), (key) => key.slice(key.indexOf("/") + 1)),
      ),
    );
    const words = [...labels, ...descendants, ...nearby].map((value) => value.toLowerCase());
    candidates = words.length
      ? jvmSources.filter(({ source }) => {
          if (source.jvm) return true;
          const { content } = source.file;
          for (const name of referenceNames) {
            if (content.includes(name)) return true;
          }
          // Escapes, templates, and format specifiers can match without a literal label.
          source.hasDynamicText ??= /"""|"[^"\r\n]*[\\$%]/.test(content);
          if (source.hasDynamicText) return true;
          const searchable = (source.searchableContent ??= content.toLowerCase());
          return words.some((word) => searchable.includes(word));
        })
      : [];
  }
  const jvmFiles = candidates.map(jvmSource);

  const activity = input.activityName
    ? activitySources(jvmFiles, input.activityName, input.packageName ?? "")
    : undefined;
  const screen = activeScreen(jvmFiles, activity);
  const matches: Array<AndroidSourceMatch & { score: number }> = [];
  const deferred: Array<() => void> = [];
  const rowMatches: Array<() => void> = [];
  const matchedLayouts = new Set<string>();
  const pathBonuses = new Map<string, number>();
  let weakestUiScore = Infinity;
  type Span = { startLine: number; endLine: number };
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
    { startLine, endLine }: Span,
    kind: MatchKind,
    confidence: Confidence,
    base: number,
    symbol: string,
    reason?: string,
  ) {
    let score =
      base + (reason === "host container" ? 0 : (pathBonuses.get(file.relativePath) ?? 0));
    const isTest = isTestSource(file.relativePath);
    if (isTest) score -= 45;
    if (
      kind !== "strings-xml" &&
      kind !== "activity" &&
      (confidence !== "low" || reason === "screen context" || reason === "host container")
    ) {
      weakestUiScore = Math.min(weakestUiScore, score);
    }
    if (isTest) confidence = confidence === "high" ? "medium" : "low";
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

  function matchLabels<Location>(
    file: SourceFile,
    kind: "xml-text" | "compose-text",
    isUi: boolean,
    toSpan: (location: Location) => Span,
    layout?: string,
  ) {
    const childMatches: Array<{ location: Location; score: number; symbol: string }> = [];
    const matchedChildren = new Set<number>();
    const childBase = kind === "xml-text" ? 68 : isUi ? 66 : 26;
    const rowBase = kind === "xml-text" ? 62 : 60;
    const confidence = isUi ? "medium" : "low";

    return {
      match(
        location: Location,
        text: TextPattern | string,
        symbol: string,
        directBase: number,
        directConfidence: Confidence = confidence,
      ) {
        if (directBase && labels.length) {
          const penalty = label.matchText(text);
          if (penalty < Infinity) {
            add(file, toSpan(location), kind, directConfidence, directBase - penalty, symbol);
            if (layout) matchedLayouts.add(layout);
          }
        }

        let childScore = -Infinity;
        let index = 0;
        for (const matcher of descendantMatchers) {
          const penalty = matcher.matchText(text);
          if (penalty < Infinity) {
            matchedChildren.add(index);
            childScore = Math.max(childScore, childBase - penalty + (index === 0 ? 4 : 0));
          }
          index++;
        }
        if (childScore > -Infinity) childMatches.push({ location, score: childScore, symbol });

        if (isUi && nearby.length) {
          const penalty = nearbyMatcher.matchText(text);
          if (penalty < Infinity) {
            rowMatches.push(() => {
              add(file, toSpan(location), kind, "medium", rowBase - penalty, symbol, "row label");
              if (layout) matchedLayouts.add(layout);
            });
          }
        }
      },
      addChildren() {
        const bonus = Math.min(28, (matchedChildren.size - 1) * 14);
        for (const { location, score, symbol } of childMatches) {
          add(file, toSpan(location), kind, confidence, score + bonus, symbol, "child text");
          if (layout) matchedLayouts.add(layout);
        }
      },
    };
  }

  for (const { file, name, nodes, texts, patterns, keys } of xmlFiles) {
    const ancestors = nodes.filter((node) => ancestorIds.has(node.viewId));
    const matchedIds = new Set(ancestors.map((node) => node.viewId));
    const hits = siblingHits(patterns, keys);
    pathBonuses.set(
      file.relativePath,
      (screen.layouts.has(name) ? 25 : 0) +
        Math.min(30, matchedIds.size * 15) +
        Math.min(24, hits.count * 8),
    );
    const fileLabels = matchLabels(file, "xml-text", true, (node: XmlLayoutNode) => node, name);
    for (const { node, value, text } of texts) {
      fileLabels.match(node, text, value, 70 + (node.shortTag === shortClass ? 10 : 0));
    }
    for (const node of nodes) {
      if (shortId && node.viewId === shortId) {
        const declaration = node.attributes["android:id"] === `@+id/${shortId}`;
        add(file, node, "xml-id", declaration ? "high" : "medium", declaration ? 100 : 75, shortId);
        matchedLayouts.add(name);
      }
      if (
        customClass &&
        (node.tag === customClass || (node.tag === "view" && node.attributes.class === customClass))
      ) {
        add(file, node, "activity", "low", 20, customClass);
      }
    }
    fileLabels.addChildren();

    const closest = Array.from(ancestorIds, (id) =>
      ancestors.find((node) => node.viewId === id),
    ).find((node) => node !== undefined);
    const root = nodes[0];
    if (closest) {
      deferred.push(() =>
        input.inCompose
          ? add(file, closest, "xml-id", "low", 25, closest.viewId, "host container")
          : add(
              file,
              closest,
              "xml-id",
              "medium",
              50,
              closest.viewId,
              `ancestor #${closest.viewId}`,
            ),
      );
    } else if (hits.hasContext && root) {
      deferred.push(() => add(file, root, "xml-text", "low", 40, name, "screen context"));
    }
  }

  const bindingId = bindingName(shortId);
  const ancestorBindings = new Map([...ancestorIds].map((id) => [bindingName(id), id]));
  for (const {
    file,
    identifiers,
    strings,
    tags,
    isCompose,
    isKotlin,
    composables,
    references,
    patterns,
    keys,
    lineAt,
  } of jvmFiles) {
    const span = (index: number, length = 1) => ({
      startLine: lineAt(index),
      endLine: lineAt(index + length - 1),
    });
    const matchedIds = new Set<string>();
    if (isKotlin && ancestorIds.size) {
      for (const { type, name, binding } of references) {
        const id = binding ? ancestorBindings.get(binding) : name;
        if ((binding || type === "id") && id && ancestorIds.has(id)) matchedIds.add(id);
      }
      for (const { tag } of tags) {
        if (ancestorIds.has(tag)) matchedIds.add(tag);
      }
    }
    const hits = isKotlin ? siblingHits(patterns, keys) : { count: 0, hasContext: false };
    pathBonuses.set(
      file.relativePath,
      (screen.screens.has(file.relativePath) ? 25 : 0) +
        Math.min(30, matchedIds.size * 15) +
        Math.min(24, hits.count * 8),
    );

    for (const { index, tag } of tags) {
      if (shortId && tag === shortId) add(file, span(index), "compose-tag", "high", 100, shortId);
    }
    const fileLabels = matchLabels(
      file,
      "compose-text",
      isCompose,
      ({ index, length }: { index: number; length: number }) => span(index, length),
    );
    const directBase = isCompose ? 68 : isKotlin ? 28 : 0;
    for (const string of strings) {
      fileLabels.match(string, string.pattern, string.symbol, directBase);
    }
    for (const ref of references) {
      const { type, name, binding, resource } = ref;
      if (shortId && ((type === "id" && name === shortId) || binding === bindingId)) {
        add(file, span(ref.index, ref.length), "kotlin-id", "medium", 72, shortId);
      } else if (resource && name) {
        fileLabels.match(ref, resource, name, 68, "medium");
      }
    }
    fileLabels.addChildren();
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
    if (
      isCompose &&
      (hits.hasContext || (input.inCompose && screen.screens.has(file.relativePath)))
    ) {
      deferred.push(() => {
        const entry = composables()[0];
        add(
          file,
          entry ?? span(0),
          "compose-text",
          "low",
          input.inCompose ? 48 : 40,
          entry?.name ?? NodePath.posix.basename(file.relativePath),
          "screen context",
        );
      });
    }
  }

  const hasUiMatch = () =>
    matches.some(({ kind, confidence }) => kind !== "activity" && confidence !== "low");
  if (!hasUiMatch()) {
    for (const rowMatch of rowMatches) rowMatch();
  }
  if (!hasUiMatch()) {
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
    actualRelative.split(NodePath.sep).slice(0, -1).some(isIgnoredDirectory)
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
