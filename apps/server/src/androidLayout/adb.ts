// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";

import {
  parseAdbDevicesOutput,
  parseFocusedActivityOutput,
  parseUiAutomatorXml,
} from "./parser.ts";
import {
  AndroidLayoutRequestError,
  type AndroidDeviceSummary,
  type AndroidScreenSnapshot,
} from "./types.ts";

export function resolveAdbBinary(): string | null {
  const name = HostProcess.Platform.defaultValue() === "win32" ? "adb.exe" : "adb";
  const candidates = [
    ...[process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]
      .filter((root): root is string => Boolean(root))
      .map((root) => NodePath.join(root, "platform-tools", name)),
    NodePath.join(NodeOS.homedir(), "Android", "Sdk", "platform-tools", name),
    "/usr/bin/adb",
    ...(process.env.PATH ?? process.env.Path ?? "")
      .split(NodePath.delimiter)
      .filter(Boolean)
      .map((dir) => NodePath.resolve(dir.replace(/^"|"$/g, ""), name)),
  ];
  for (const candidate of candidates) {
    try {
      if (!NodeFS.statSync(candidate).isFile()) continue;
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      return NodePath.resolve(candidate);
    } catch {
      // Keep looking when a candidate is missing or cannot be executed.
    }
  }
  return null;
}

function adbBinary(): string {
  const adb = resolveAdbBinary();
  if (!adb) throw new Error("ADB was not found. Install Android SDK Platform-Tools.");
  return adb;
}

function runAdb(adb: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      adb,
      args,
      {
        encoding: "buffer",
        timeout: 15_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        ...(signal ? { signal } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(
              stderr.toString("utf8").trim() ||
                `ADB ${args[0] === "-s" ? args[2] : args[0]} failed (${error.code ?? "terminated"})`,
            ),
          );
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

export async function listAdbDevices(signal?: AbortSignal): Promise<{
  adbAvailable: boolean;
  adbPath: string | null;
  devices: AndroidDeviceSummary[];
}> {
  const adbPath = resolveAdbBinary();
  return {
    adbAvailable: adbPath !== null,
    adbPath,
    devices: adbPath
      ? parseAdbDevicesOutput((await runAdb(adbPath, ["devices", "-l"], signal)).toString("utf8"))
      : [],
  };
}

function validateSerial(serial: string): void {
  if (serial.length > 255 || !/^[A-Za-z0-9_[][-A-Za-z0-9_.:[\]%]*$/.test(serial)) {
    throw new AndroidLayoutRequestError({ message: "Invalid ADB device serial" });
  }
}

async function captureHierarchy(
  adb: string,
  serial: string,
  signal?: AbortSignal,
): Promise<ReturnType<typeof parseUiAutomatorXml>> {
  const prefix = ["-s", serial];
  try {
    const stdout = await runAdb(
      adb,
      [...prefix, "exec-out", "uiautomator", "dump", "/dev/tty"],
      signal,
    );
    const hierarchy = parseUiAutomatorXml(stdout.toString("utf8"));
    if (hierarchy.root) return hierarchy;
  } catch (error) {
    if (signal?.aborted) throw error;
  }

  // A unique file keeps concurrent requests from reading each other's dump.
  const path = `/sdcard/window_dump-${NodeCrypto.randomUUID()}.xml`;
  try {
    await runAdb(adb, [...prefix, "shell", "uiautomator", "dump", path], signal);
    const stdout = await runAdb(adb, [...prefix, "exec-out", "cat", path], signal);
    const hierarchy = parseUiAutomatorXml(stdout.toString("utf8"));
    if (!hierarchy.root) throw new Error("UI Automator returned no view hierarchy");
    return hierarchy;
  } finally {
    await runAdb(adb, [...prefix, "shell", "rm", "-f", path]).catch(() => undefined);
  }
}

export async function captureAdbSnapshot(
  serial: string,
  signal?: AbortSignal,
): Promise<AndroidScreenSnapshot> {
  validateSerial(serial);
  const adb = adbBinary();
  const prefix = ["-s", serial];
  const [screenshot, hierarchy, focus, size] = await Promise.allSettled([
    runAdb(adb, [...prefix, "exec-out", "screencap", "-p"], signal).then((png) => ({
      png,
      capturedAt: DateTime.formatIso(DateTime.nowUnsafe()),
    })),
    captureHierarchy(adb, serial, signal),
    runAdb(adb, [...prefix, "shell", "dumpsys", "window"], signal),
    runAdb(adb, [...prefix, "shell", "wm", "size"], signal),
  ]);
  if (screenshot.status === "rejected") throw screenshot.reason;
  const { png, capturedAt } = screenshot.value;
  if (
    png.length < 24 ||
    png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
    png.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new Error("ADB screencap returned an invalid PNG");
  }
  const parsed = hierarchy.status === "fulfilled" ? hierarchy.value : null;
  const displaySize =
    size.status === "fulfilled"
      ? Array.from(
          size.value.toString("utf8").matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g),
        ).at(-1)
      : undefined;
  const activity = parseFocusedActivityOutput(
    focus.status === "fulfilled" ? focus.value.toString("utf8") : "",
  );
  return {
    serial,
    width: png.readUInt32BE(16) || parsed?.width || Number(displaySize?.[1] ?? 0),
    height: png.readUInt32BE(20) || parsed?.height || Number(displaySize?.[2] ?? 0),
    rotation: parsed?.rotation ?? 0,
    capturedAt,
    screenshotDataUrl: `data:image/png;base64,${png.toString("base64")}`,
    focusedPackage: activity.packageName,
    focusedActivity: activity.activityName,
    root: parsed?.root ?? null,
    nodeCount: parsed?.nodeCount ?? 0,
    hierarchyError: hierarchy.status === "rejected" ? String(hierarchy.reason) : null,
  };
}

function inputNumber(value: number | undefined, name: string): string {
  if (value === undefined || !Number.isInteger(value) || value < 0 || value > 2_147_483_647) {
    throw new AndroidLayoutRequestError({ message: `Invalid ${name}` });
  }
  return String(value);
}

export async function sendAdbInput(
  input: {
    serial: string;
    action: "tap" | "swipe" | "key" | "text";
    x?: number | undefined;
    y?: number | undefined;
    x2?: number | undefined;
    y2?: number | undefined;
    durationMs?: number | undefined;
    keycode?: string | number | undefined;
    text?: string | undefined;
  },
  signal?: AbortSignal,
): Promise<void> {
  validateSerial(input.serial);
  let args: string[];
  switch (input.action) {
    case "tap":
      args = ["tap", inputNumber(input.x, "x"), inputNumber(input.y, "y")];
      break;
    case "swipe":
      args = [
        "swipe",
        inputNumber(input.x, "x"),
        inputNumber(input.y, "y"),
        inputNumber(input.x2, "x2"),
        inputNumber(input.y2, "y2"),
      ];
      if (input.durationMs !== undefined) args.push(inputNumber(input.durationMs, "durationMs"));
      break;
    case "key": {
      const keycode =
        typeof input.keycode === "number" ? inputNumber(input.keycode, "keycode") : input.keycode;
      if (!keycode || !/^(?:\d{1,10}|[A-Z][A-Z0-9_]{0,63})$/.test(keycode)) {
        throw new AndroidLayoutRequestError({ message: "Invalid Android keycode" });
      }
      args = ["keyevent", keycode];
      break;
    }
    case "text":
      if (!input.text || input.text.length > 1000 || /[\p{Cc}]/u.test(input.text)) {
        throw new AndroidLayoutRequestError({ message: "Invalid Android input text" });
      }
      // ADB joins shell arguments on the device. Quote the complete text argument there.
      args = ["text", "'" + input.text.replaceAll("'", "'\\''") + "'"];
      break;
    default:
      throw new AndroidLayoutRequestError({ message: "Invalid Android input action" });
  }
  await runAdb(adbBinary(), ["-s", input.serial, "shell", "input", ...args], signal);
}
