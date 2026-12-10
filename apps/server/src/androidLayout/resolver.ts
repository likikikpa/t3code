// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import {
  androidShortId,
  decodeKotlinString,
  extractComposeEntries,
  kotlinCodeWithoutComments,
  parseAndroidStringResources,
  parseWorkspaceXmlLayout,
  shortClassName,
  sourceLineLookup,
  updateXmlNodeAttribute,
} from "./parser.ts";
import {
  AndroidLayoutRequestError,
  type AndroidSourceMatch,
  type AndroidWorkspaceLayouts,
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
const stringsPath = /(?:^|\/)res\/values(?:-[^/]+)?\/strings\.xml$/;
const jvmPath = /\.(?:kt|java)$/;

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

export async function resolveViewToSource(input: {
  cwd: string;
  resourceId?: string;
  text?: string;
  contentDesc?: string;
  className?: string;
  packageName?: string;
  activityName?: string;
}): Promise<AndroidSourceMatch[]> {
  const files = await listWorkspaceFiles(input.cwd);
  const shortId = androidShortId(input.resourceId ?? "");
  const bindingId = shortId.replace(/_+([a-z\d])/gi, (_, char: string) => char.toUpperCase());
  const activity = shortClassName(input.activityName ?? "").split("$")[0];
  const shortClass = shortClassName(input.className ?? "");
  const labels = new Set([input.text, input.contentDesc].filter((label) => Boolean(label?.trim())));
  const stringKeys = new Set<string>();
  const matchedLayouts = new Set<string>();
  const includes: Array<{ file: SourceFile; node: XmlLayoutNode; layout: string }> = [];
  const matches: AndroidSourceMatch[] = [];
  const confidenceOrder = { high: 0, medium: 1, low: 2 };
  function add(
    file: SourceFile,
    startLine: number,
    endLine: number,
    kind: MatchKind,
    confidence: Confidence,
    symbol: string,
  ) {
    matches.push({
      relativePath: file.relativePath,
      absolutePath: file.absolutePath,
      startLine,
      endLine,
      kind,
      confidence,
      symbol,
      snippet: file.lines.slice(startLine - 1, Math.min(endLine, startLine + 39)).join("\n"),
    });
  }
  for (const relativePath of files) {
    if (!labels.size || !stringsPath.test(relativePath)) continue;
    const file = await readSource(input.cwd, relativePath);
    for (const resource of parseAndroidStringResources(file.content)) {
      if (!labels.has(resource.value)) continue;
      stringKeys.add(resource.name);
      add(file, resource.startLine, resource.endLine, "strings-xml", "medium", resource.name);
    }
  }
  for (const relativePath of files) {
    if (isAndroidLayoutPath(relativePath)) {
      const file = await readSource(input.cwd, relativePath);
      for (const node of layoutNodes(parseWorkspaceXmlLayout(file.content))) {
        const { attributes, startLine, endLine } = node;
        let matched = false;
        if (shortId && node.viewId === shortId) {
          const declaration = attributes["android:id"] === `@+id/${shortId}`;
          add(file, startLine, endLine, "xml-id", declaration ? "high" : "medium", shortId);
          matched = true;
        }
        for (const value of [
          node.text,
          attributes["android:contentDescription"],
          attributes["android:hint"],
        ]) {
          if (!value) continue;
          if (
            labels.has(value) ||
            (value.startsWith("@string/") && stringKeys.has(value.slice(8)))
          ) {
            add(file, startLine, endLine, "xml-text", "medium", value);
            matched = true;
          }
        }
        if (matched) matchedLayouts.add(NodePath.posix.basename(relativePath, ".xml"));
        const include = attributes.layout?.match(/^@layout\/(.+)$/)?.[1];
        if (node.tag === "include" && include) includes.push({ file, node, layout: include });
        if (shortClass && node.shortTag === shortClass) {
          add(file, startLine, endLine, "activity", "low", shortClass);
        }
      }
      continue;
    }
    if (!jvmPath.test(relativePath)) continue;
    const file = await readSource(input.cwd, relativePath);
    const code = kotlinCodeWithoutComments(file.content);
    const lineAt = sourceLineLookup(code);
    const literals = /"""[\s\S]*?"""|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/g;
    const identifiersOnly = code.replace(literals, (literal) => literal.replace(/[^\r\n]/g, " "));
    if (relativePath.endsWith(".kt")) {
      for (const match of code.matchAll(literals)) {
        if (!match[0].startsWith('"')) continue;
        const value = decodeKotlinString(match[0]);
        const startLine = lineAt(match.index);
        const endLine = lineAt(match.index + match[0].length - 1);
        if (
          shortId &&
          value === shortId &&
          /\btestTag\s*\(\s*(?:tag\s*=\s*)?$/.test(
            identifiersOnly.slice(Math.max(0, match.index - 160), match.index),
          )
        ) {
          add(file, startLine, endLine, "compose-tag", "high", shortId);
        }
        if (value && labels.has(value))
          add(file, startLine, endLine, "compose-text", "medium", value);
      }
    }
    const references = /\b(?:R\s*\.\s*(id|string)\s*\.\s*([\w$]+)|binding\s*\.\s*([\w$]+))/g;
    for (const match of identifiersOnly.matchAll(references)) {
      const line = lineAt(match.index);
      if (shortId && ((match[1] === "id" && match[2] === shortId) || match[3] === bindingId)) {
        add(file, line, lineAt(match.index + match[0].length - 1), "kotlin-id", "medium", shortId);
      } else if (match[1] === "string" && match[2] && stringKeys.has(match[2])) {
        add(
          file,
          line,
          lineAt(match.index + match[0].length - 1),
          "compose-text",
          "medium",
          match[2],
        );
      }
    }
    const className = NodePath.posix.basename(relativePath).replace(jvmPath, "");
    if (className === activity || className === shortClass) {
      const declaration = Array.from(
        identifiersOnly.matchAll(/\b(?:class|object)\s+([\w$]+)/g),
      ).find((match) => match[1] === className);
      const line = declaration ? lineAt(declaration.index) : 1;
      add(file, line, line, "activity", "low", className);
    }
  }
  for (const { file, node, layout } of includes) {
    if (matchedLayouts.has(layout))
      add(file, node.startLine, node.endLine, "xml-include", "medium", layout);
  }
  const seen = new Set<string>();
  return matches
    .sort((a, b) => confidenceOrder[a.confidence] - confidenceOrder[b.confidence])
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

function xmlLayoutDocument(
  relativePath: string,
  absolutePath: string,
  content: string,
): XmlLayoutDocument {
  return {
    relativePath,
    absolutePath,
    root: parseWorkspaceXmlLayout(content),
    lineCount: content.split(/\r\n|\r|\n/).length,
  };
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
): Promise<XmlLayoutDocument> {
  const { content } = await readLayoutFile(absolutePath);
  return xmlLayoutDocument(relativePath, absolutePath, content);
}

export async function updateAndroidLayoutAttribute(input: {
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
  const document = xmlLayoutDocument(relativePath, absolutePath, updated);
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
