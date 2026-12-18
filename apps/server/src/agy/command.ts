// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

export interface ResolvedAgyInvocation {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

function findExecutableOnPath(
  names: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
  pathDelimiter: string = NodePath.delimiter,
): string | null {
  const pathValue = env.PATH ?? env.Path ?? "";
  if (!pathValue) return null;
  for (const dir of pathValue.split(pathDelimiter)) {
    const trimmed = dir.trim().replace(/^"|"$/g, "");
    if (!trimmed) continue;
    for (const name of names) {
      const candidate = NodePath.join(trimmed, name);
      try {
        if (NodeFS.existsSync(candidate)) {
          return candidate;
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function resolveWindowsPython(env: NodeJS.ProcessEnv = process.env): {
  readonly command: string;
  readonly prefixArgs: ReadonlyArray<string>;
} {
  const envPy = env.AGY_PYTHON?.trim();
  if (envPy) {
    return { command: envPy, prefixArgs: [] };
  }
  const pyExe = findExecutableOnPath(["python.exe", "python3.exe"], env, ";");
  if (pyExe) {
    return { command: pyExe, prefixArgs: [] };
  }
  const pyLauncher = findExecutableOnPath(["py.exe"], env, ";");
  if (pyLauncher) {
    return { command: pyLauncher, prefixArgs: ["-3"] };
  }
  return { command: "python", prefixArgs: [] };
}

export function resolveAgyBinary(
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): string | null {
  const envBin = process.env.AGY_BIN?.trim();
  const home = NodeOS.homedir();
  const moduleDir = typeof import.meta.dirname === "string" ? import.meta.dirname : null;
  const workspaceParents = moduleDir
    ? [
        // When nested at <agy-harness>/packages/t3code/apps/server/dist
        NodePath.resolve(moduleDir, "..", "..", "..", "..", "..", "agy"),
        // When nested at <agy-harness>/packages/t3code/apps/server/src/agy
        NodePath.resolve(moduleDir, "..", "..", "..", "..", "..", "..", "agy"),
      ]
    : [];
  const candidates =
    platform === "win32"
      ? [
          ...(envBin ? [envBin] : []),
          ...workspaceParents,
          NodePath.join(home, "agy-harness", "agy"),
          NodePath.join(home, ".local", "bin", "agy"),
          NodePath.join(home, ".local", "bin", "agy.cmd"),
          NodePath.join(home, "agy-harness", "agy.cmd"),
        ]
      : [
          ...(envBin ? [envBin] : []),
          ...workspaceParents,
          NodePath.join(home, ".local", "bin", "agy"),
          NodePath.join(home, "agy-harness", "agy"),
          "/usr/local/bin/agy",
        ];
  for (const candidate of candidates) {
    try {
      if (NodeFS.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function buildAgyCommandInvocation(input: {
  readonly bin: string;
  readonly args: ReadonlyArray<string>;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
}): ResolvedAgyInvocation {
  const platform = input.platform ?? HostProcess.Platform.defaultValue();
  const env = input.env ?? process.env;
  if (platform !== "win32") {
    return { command: input.bin, args: [...input.args] };
  }

  const lower = input.bin.toLowerCase();
  if (lower.endsWith(".exe")) {
    return { command: input.bin, args: [...input.args] };
  }
  if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    const comspec = env.ComSpec?.trim() || env.COMSPEC?.trim() || "cmd.exe";
    return { command: comspec, args: ["/d", "/s", "/c", input.bin, ...input.args] };
  }

  // Bare command name fallback (`"agy"`) when no file path was resolved: let cmd.exe resolve `agy.cmd` on PATH.
  if (!input.bin.includes("\\") && !input.bin.includes("/") && !lower.endsWith(".py")) {
    const comspec = env.ComSpec?.trim() || env.COMSPEC?.trim() || "cmd.exe";
    return { command: comspec, args: ["/d", "/s", "/c", input.bin, ...input.args] };
  }

  // Extensionless `agy` Python script (or `.py` file): Windows ignores `#!` shebangs, so invoke Python directly.
  const py = resolveWindowsPython(env);
  return { command: py.command, args: [...py.prefixArgs, input.bin, ...input.args] };
}
