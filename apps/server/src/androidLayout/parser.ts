import {
  AndroidLayoutRequestError,
  type AndroidDeviceSummary,
  type AndroidLogcat,
  type AndroidLogEntry,
  type AndroidViewBounds,
  type AndroidViewNode,
  type ComposeEntry,
  type XmlLayoutNode,
} from "./types.ts";

const namedEntities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (entity, code: string) => {
    if (!code.startsWith("#")) return namedEntities[code] ?? entity;
    const numeric = code.startsWith("#x")
      ? Number.parseInt(code.slice(2), 16)
      : Number(code.slice(1));
    return numeric > 0 && numeric <= 0x10ffff && !(numeric >= 0xd800 && numeric <= 0xdfff)
      ? String.fromCodePoint(numeric)
      : entity;
  });
}

export function androidShortId(id: string): string {
  if (id.startsWith("android:id/") || id.startsWith("com.android.systemui:id/")) return "";
  return id.slice(id.lastIndexOf("/") + 1);
}

export function shortClassName(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

export function parseAdbDevicesOutput(stdout: string): AndroidDeviceSummary[] {
  const lines = stdout.split(/\r?\n/);
  const header = lines.findIndex((line) => line.trim() === "List of devices attached");
  const devices: AndroidDeviceSummary[] = [];
  for (const line of lines.slice(header + 1)) {
    const match = /^(\S+)\s+(no permissions|[\w-]+)(?:\s+(.*))?$/.exec(line.trim());
    if (!match?.[1] || !match[2] || match[1].startsWith("*")) continue;
    const properties = new Map(
      Array.from((match[3] ?? "").matchAll(/(?:^|\s)(model|product|device):(\S+)/g), (property) => [
        property[1],
        property[2],
      ]),
    );
    devices.push({
      serial: match[1],
      state: match[2],
      model: properties.get("model") ?? null,
      product: properties.get("product") ?? null,
      device: properties.get("device") ?? null,
    });
  }
  return devices;
}

export function parseLogcatOutput(stdout: string, pid: string | null = null, packageName?: string) {
  const result: AndroidLogcat = { pid, entries: [], crashes: [] };
  const active = new Map<string, { summary: string; lines: string[]; tag: string }>();
  const blocks: Array<{ summary: string; lines: string[] }> = [];
  const crashTags = new Set(["AndroidRuntime", "FATAL", "DEBUG"]);
  for (const line of stdout.split(/\r?\n/)) {
    const row =
      /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+)\s+(\d+)\s+\d+\s+([VDIWEFAS])\s+([^:]+?)\s*: ?(.*)$/.exec(
        line,
      );
    if (!row) continue;
    const [, timestamp = "", processId = "", level = "", tag = "", message = ""] = row;
    const entry: AndroidLogEntry = { timestamp, pid: processId, level, tag, message };
    const crashTag = crashTags.has(tag);
    const keepEntry =
      pid !== null ||
      !packageName ||
      crashTag ||
      message.includes(packageName) ||
      tag.includes(packageName);
    if (keepEntry) result.entries.push(entry);

    let block = active.get(entry.pid);
    const detail = message.trim();
    const startsCrash = /^(?:FATAL EXCEPTION\b|Fatal signal\b|\*\*\* \*\*\*)/i.test(detail);
    const frame = /^(?:at\s|Caused by:|Suppressed:|\.{3}\s+\d+\s+more|#\d+\s+pc\b)/.test(detail);
    if (
      (startsCrash && keepEntry) ||
      (!block && detail && (tag === "FATAL" || (tag === "AndroidRuntime" && /[EF]/.test(level))))
    ) {
      block = { summary: detail || tag, lines: [], tag };
      active.set(entry.pid, block);
      blocks.push(block);
    }
    if (block && (tag === block.tag || frame)) block.lines.push(message);
    else active.delete(entry.pid);
  }
  result.crashes = blocks.map(({ summary, lines }) => ({ summary, stackTrace: lines.join("\n") }));
  return result;
}

interface XmlElement {
  tag: string;
  openingTag: string;
  start: number;
  end: number;
  children: XmlElement[];
}

function parseXmlElements(content: string): XmlElement | null {
  const tokens =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:"[^"]*"|'[^']*'|\[[\s\S]*?\]|[^>"'[])*>|<\/?[\w:.-]+(?:"[^"]*"|'[^']*'|[^<>"'])*>/g;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  for (const match of content.matchAll(tokens)) {
    const openingTag = match[0];
    const tag = /^<\/?([\w:.-]+)/.exec(openingTag)?.[1];
    if (!tag) continue;
    const end = match.index + openingTag.length;
    if (openingTag.startsWith("</")) {
      const element = stack.pop();
      if (element?.tag !== tag) return null;
      element.end = end;
      continue;
    }
    const element: XmlElement = { tag, openingTag, start: match.index, end, children: [] };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else if (root) return null;
    else root = element;
    if (!openingTag.endsWith("/>")) stack.push(element);
  }
  return stack.length ? null : root;
}

function xmlAttributes(openingTag: string) {
  return openingTag.matchAll(/(\s+)([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g);
}

function attributesFor(element: XmlElement): Record<string, string> {
  return Object.fromEntries(
    Array.from(xmlAttributes(element.openingTag), (match) => [
      match[2],
      decodeXmlEntities(match[3] ?? match[4] ?? ""),
    ]),
  );
}

export function sourceLineLookup(content: string): (offset: number) => number {
  const starts = [
    0,
    ...Array.from(content.matchAll(/\r\n|\r|\n/g), (match) => match.index + match[0].length),
  ];
  return (offset) => {
    let lower = 0;
    let upper = starts.length;
    while (lower + 1 < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if ((starts[middle] ?? 0) <= offset) lower = middle;
      else upper = middle;
    }
    return lower + 1;
  };
}

function parseBounds(value: string): AndroidViewBounds {
  const match = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(value);
  const left = Number(match?.[1] ?? 0);
  const top = Number(match?.[2] ?? 0);
  const right = Number(match?.[3] ?? 0);
  const bottom = Number(match?.[4] ?? 0);
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function parseUiAutomatorXml(xml: string, fallbackWidth = 0, fallbackHeight = 0) {
  const hierarchyStart = xml.search(/<hierarchy\b/);
  const hierarchy = hierarchyStart < 0 ? null : parseXmlElements(xml.slice(hierarchyStart));
  let maxRight = 0;
  let maxBottom = 0;
  let nodeCount = 0;
  function parseNode(element: XmlElement, id: string): AndroidViewNode {
    const attrs = attributesFor(element);
    const bounds = parseBounds(attrs.bounds ?? "");
    const className = attrs.class ?? "";
    const resourceId = attrs["resource-id"] ?? "";
    maxRight = Math.max(maxRight, bounds.right);
    maxBottom = Math.max(maxBottom, bounds.bottom);
    nodeCount++;
    return {
      id,
      index: Number(attrs.index) || 0,
      className,
      shortClass: shortClassName(className),
      packageName: attrs.package ?? "",
      resourceId,
      shortId: androidShortId(resourceId),
      text: attrs.text ?? "",
      contentDesc: attrs["content-desc"] ?? "",
      hint: attrs.hint ?? "",
      clickable: attrs.clickable === "true",
      enabled: attrs.enabled === "true",
      focusable: attrs.focusable === "true",
      focused: attrs.focused === "true",
      scrollable: attrs.scrollable === "true",
      selected: attrs.selected === "true",
      checkable: attrs.checkable === "true",
      checked: attrs.checked === "true",
      bounds,
      children: element.children
        .filter((child) => child.tag === "node")
        .map((child, index) => parseNode(child, `${id}.${index}`)),
    };
  }
  const rotation = hierarchy ? Number(attributesFor(hierarchy).rotation) || 0 : 0;
  const firstNode = hierarchy?.children.find((element) => element.tag === "node");
  const root = firstNode ? parseNode(firstNode, "0") : null;
  return {
    width: Math.max(fallbackWidth, maxRight),
    height: Math.max(fallbackHeight, maxBottom),
    rotation,
    root,
    nodeCount,
  };
}

export function parseFocusedActivityOutput(stdout: string) {
  for (const field of ["mCurrentFocus", "mFocusedApp"]) {
    const rows = new RegExp(`^\\s*${field}\\s*=([^\\r\\n]*)`, "gm");
    for (const row of stdout.matchAll(rows)) {
      const component = /(?:^|\s)([\w.]+)\/([\w.$]+)(?=\s|}|$)/.exec(row[1] ?? "");
      if (component?.[1] && component[2]) {
        return { packageName: component[1], activityName: component[2] };
      }
    }
  }
  return { packageName: null, activityName: null };
}

export function parseWorkspaceXmlLayout(xmlContent: string): XmlLayoutNode | null {
  const root = parseXmlElements(xmlContent);
  if (!root) return null;
  const lineAt = sourceLineLookup(xmlContent);
  const lines = xmlContent.split(/\r\n|\r|\n/);
  function parseNode(element: XmlElement, id: string): XmlLayoutNode {
    const attributes = attributesFor(element);
    const startLine = lineAt(element.start);
    const endLine = lineAt(element.end - 1);
    return {
      id,
      tag: element.tag,
      shortTag: shortClassName(element.tag),
      viewId: (attributes["android:id"] ?? "").replace(/^@\+?id\//, ""),
      text: attributes["android:text"] ?? attributes["tools:text"] ?? "",
      attributes,
      startLine,
      endLine,
      rawSnippet: lines.slice(startLine - 1, Math.min(endLine, startLine + 39)).join("\n"),
      children: element.children.map((child, index) => parseNode(child, `${id}.${index}`)),
    };
  }
  return parseNode(root, "0");
}

export function updateXmlNodeAttribute(
  xmlContent: string,
  startLine: number,
  endLine: number,
  attrName: string,
  attrValue: string | null,
): string {
  if (
    attrValue !== null &&
    /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(attrValue)
  ) {
    throw new AndroidLayoutRequestError({ message: "Invalid XML attribute value" });
  }
  if (!/^[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?$/u.test(attrName)) {
    throw new AndroidLayoutRequestError({ message: "Invalid XML attribute name" });
  }
  const root = parseXmlElements(xmlContent);
  const lineAt = sourceLineLookup(xmlContent);
  const pending = root ? [root] : [];
  const candidates = [];
  while (pending.length > 0) {
    const element = pending.pop();
    if (!element) break;
    if (lineAt(element.start) === startLine && lineAt(element.end - 1) === endLine) {
      candidates.push(element);
    }
    pending.push(...element.children);
  }
  if (candidates.length !== 1 || !candidates[0]) {
    throw new AndroidLayoutRequestError({
      message: "The line range must identify exactly one XML element",
    });
  }
  const { openingTag, start } = candidates[0];
  const existing = Array.from(xmlAttributes(openingTag)).find((match) => match[2] === attrName);
  const escaped = attrValue?.replace(/[&"<>\r\n\t]/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case '"':
        return "&quot;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      default:
        return `&#${character.charCodeAt(0)};`;
    }
  });
  let updated = openingTag;
  if (existing) {
    const offset = existing.index;
    const attribute = existing[0];
    const quoteOffset = attribute.search(/["']/);
    const value =
      escaped === undefined
        ? ""
        : attribute[quoteOffset] === "'"
          ? `${attribute.slice(0, quoteOffset + 1)}${escaped.replaceAll("'", "&apos;")}'`
          : `${attribute.slice(0, quoteOffset + 1)}${escaped}"`;
    updated = openingTag.slice(0, offset) + value + openingTag.slice(offset + attribute.length);
  } else if (escaped !== undefined) {
    const closing = /\s*\/?>$/.exec(openingTag);
    if (!closing) throw new Error("Invalid XML opening tag");
    const indentation = Array.from(xmlAttributes(openingTag))
      .at(-1)?.[1]
      ?.match(/(?:\r\n|\r|\n)[ \t]*$/)?.[0];
    updated =
      openingTag.slice(0, closing.index) +
      (indentation ?? " ") +
      `${attrName}="${escaped}"` +
      closing[0];
  }
  return xmlContent.slice(0, start) + updated + xmlContent.slice(start + openingTag.length);
}

export function kotlinCodeWithoutComments(content: string): string {
  const tokens =
    /"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|`[^`\r\n]*`|\/\/[^\r\n]*|\/\*/g;
  let pieces = "";
  let previous = 0;
  for (let match = tokens.exec(content); match; match = tokens.exec(content)) {
    if (!match[0].startsWith("//") && match[0] !== "/*") continue;
    if (match[0] === "/*") {
      const delimiters = /\/\*|\*\//g;
      delimiters.lastIndex = tokens.lastIndex;
      let depth = 1;
      for (
        let delimiter = delimiters.exec(content);
        delimiter;
        delimiter = delimiters.exec(content)
      ) {
        depth += delimiter[0] === "/*" ? 1 : -1;
        if (depth === 0) break;
      }
      tokens.lastIndex = depth === 0 ? delimiters.lastIndex : content.length;
    }
    pieces +=
      content.slice(previous, match.index) +
      content.slice(match.index, tokens.lastIndex).replace(/[^\r\n]/g, " ");
    previous = tokens.lastIndex;
  }
  return pieces + content.slice(previous);
}

export function decodeKotlinString(literal: string): string | null {
  if (literal.startsWith('"""')) return literal.slice(3, -3);
  try {
    return JSON.parse(literal.replace(/\\([$'])/g, "$1")) as string;
  } catch {
    return null;
  }
}

const kotlinModifiers = new Set([
  "private",
  "public",
  "internal",
  "protected",
  "actual",
  "expect",
  "open",
  "override",
  "final",
  "abstract",
  "inline",
  "tailrec",
  "suspend",
  "operator",
  "infix",
  "external",
]);
const expressionContinuations = new Set([
  "=",
  ".",
  "?.",
  "?:",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&&",
  "||",
  "as",
  "is",
  "in",
  "->",
  ":",
]);

interface KotlinToken {
  text: string;
  start: number;
}

function matchingToken(tokens: KotlinToken[], start: number, open: string, close: string): number {
  let depth = 0;
  for (let index = start; index < tokens.length; index++) {
    const text = tokens[index]?.text;
    if (text === open) depth++;
    if (text === close && --depth === 0) return index;
  }
  return -1;
}

function composeFunctionEnd(
  tokens: KotlinToken[],
  start: number,
  lineAt: (offset: number) => number,
): number {
  let end = start - 1;
  let expression = false;
  for (let index = start; index < tokens.length; index++) {
    const token = tokens[index];
    const previous = tokens[index - 1];
    if (!token || !previous || ["}", ";", "@"].includes(token.text)) break;
    const newline = lineAt(token.start) > lineAt(previous.start + previous.text.length - 1);
    if (
      newline &&
      !expressionContinuations.has(token.text) &&
      !expressionContinuations.has(previous.text) &&
      !["{", "(", "[", "where"].includes(token.text)
    )
      break;
    if (token.text === "=") expression = true;
    const close =
      token.text === "{" ? "}" : token.text === "(" ? ")" : token.text === "[" ? "]" : null;
    if (close) {
      const closingIndex = matchingToken(tokens, index, token.text, close);
      if (closingIndex < 0) break;
      index = closingIndex;
      if (token.text === "{" && !expression) return index;
    }
    end = index;
  }
  return end;
}

export function extractComposeEntries(
  kotlinContent: string,
  _relativePath: string,
): ComposeEntry[] {
  const code = kotlinCodeWithoutComments(kotlinContent);
  const tokens = Array.from(
    code.matchAll(
      /"""[\s\S]*?"""|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|`[^`\r\n]*`|[\p{L}_][\p{L}\p{N}_]*|\d+|\?\.|\?:|&&|\|\||->|\S/gu,
    ),
    (match): KotlinToken => ({ text: match[0], start: match.index }),
  );
  const lineAt = sourceLineLookup(kotlinContent);
  const lines = kotlinContent.split(/\r\n|\r|\n/);
  const entries: ComposeEntry[] = [];
  let declarationStart: number | null = null;
  let composable = false;
  let preview: KotlinToken[] | null = null;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) break;
    if (token.text === "@") {
      declarationStart ??= token.start;
      let name = tokens[++index]?.text;
      while (tokens[index + 1]?.text === ".") {
        index += 2;
        name = tokens[index]?.text;
      }
      let args: KotlinToken[] = [];
      if (tokens[index + 1]?.text === "(") {
        const end = matchingToken(tokens, index + 1, "(", ")");
        if (end < 0) break;
        args = tokens.slice(index + 2, end);
        index = end;
      }
      if (name === "Composable") composable = true;
      if (name === "Preview") preview ??= args;
      continue;
    }
    if (kotlinModifiers.has(token.text)) {
      declarationStart ??= token.start;
      continue;
    }
    if (token.text === "fun" && (composable || preview !== null)) {
      let parameters = index + 1;
      while (parameters < tokens.length) {
        const part = tokens[parameters]?.text;
        if (part === "(" || part === "{" || part === "=") break;
        if (part === "<") {
          const end = matchingToken(tokens, parameters, "<", ">");
          if (end < 0) break;
          parameters = end;
        }
        parameters++;
      }
      const name = tokens[parameters - 1]?.text;
      const parameterEnd =
        tokens[parameters]?.text === "(" ? matchingToken(tokens, parameters, "(", ")") : -1;
      if (name && parameterEnd >= 0) {
        function previewArgument(key: string): string | undefined {
          const argumentIndex =
            preview?.findIndex(
              (argument, position) =>
                argument.text === key && preview?.[position + 1]?.text === "=",
            ) ?? -1;
          if (argumentIndex < 0) return undefined;
          return preview?.[argumentIndex + 2]?.text;
        }
        const previewName = previewArgument("name") ?? preview?.[0]?.text;
        const width = previewArgument("widthDp");
        const height = previewArgument("heightDp");
        const end = tokens[composeFunctionEnd(tokens, parameterEnd + 1, lineAt)] ?? token;
        entries.push({
          name: name.replace(/^`|`$/g, ""),
          isPreview: preview !== null,
          previewName: previewName?.startsWith('"') ? decodeKotlinString(previewName) : null,
          widthDp: width && /^\d+$/.test(width) ? Number(width) : null,
          heightDp: height && /^\d+$/.test(height) ? Number(height) : null,
          startLine: lineAt(declarationStart ?? token.start),
          endLine: lineAt(end.start + end.text.length - 1),
          signature: lines[lineAt(token.start) - 1]?.trim() ?? "",
        });
      }
    }
    declarationStart = null;
    preview = null;
    composable = false;
  }
  return entries;
}

export interface AndroidResourceValue {
  type: "string" | "plurals" | "array" | "color" | "dimen";
  name: string;
  value: string;
  startLine: number;
  endLine: number;
}

export function parseAndroidResourceValues(content: string): AndroidResourceValue[] {
  const root = parseXmlElements(content);
  if (root?.tag !== "resources") return [];
  const lineAt = sourceLineLookup(content);
  const resources: AndroidResourceValue[] = [];
  for (const element of root.children) {
    const attributes = attributesFor(element);
    const type = element.tag === "item" ? attributes.type : element.tag;
    const { name } = attributes;
    if (!name) continue;
    const resourceType = type === "string-array" ? "array" : type;
    if (
      resourceType !== "string" &&
      resourceType !== "plurals" &&
      resourceType !== "array" &&
      resourceType !== "color" &&
      resourceType !== "dimen"
    )
      continue;
    const items =
      resourceType === "plurals" || resourceType === "array"
        ? element.children.filter((item) => item.tag === "item")
        : [element];
    for (const item of items) {
      const raw = content.slice(item.start + item.openingTag.length, item.end);
      const value = raw
        .replace(
          /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\/?[\w:.-]+(?:"[^"]*"|'[^']*'|[^<>"'])*>|[^<]+|</g,
          (token, cdata: string | undefined) =>
            cdata ?? (token.startsWith("<") ? "" : decodeXmlEntities(token)),
        )
        .trim()
        .replace(/^"|"$/g, "")
        .replace(/\\(n|t|'|"|\\|@|\?)/g, (_, escaped: string) =>
          escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped,
        );
      resources.push({
        type: resourceType,
        name,
        value,
        startLine: lineAt(item.start),
        endLine: lineAt(item.end - 1),
      });
    }
  }
  return resources;
}
