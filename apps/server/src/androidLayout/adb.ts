// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeReadline from "node:readline";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  parseAdbDevicesOutput,
  parseFocusedActivityOutput,
  parseLogcatOutput,
  parseUiAutomatorXml,
} from "./parser.ts";
import {
  AndroidLayoutRequestError,
  type AndroidDeviceSummary,
  type AndroidLogLevel,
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
  const path = `/sdcard/window_dump-${SecureRandom.uuidV4Unsafe()}.xml`;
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
  includeHierarchy = true,
): Promise<AndroidScreenSnapshot> {
  validateSerial(serial);
  const adb = adbBinary();
  const prefix = ["-s", serial];
  const [screenshot, hierarchy, focus, size] = await Promise.allSettled([
    runAdb(adb, [...prefix, "exec-out", "screencap", "-p"], signal).then((png) => ({
      png,
      capturedAt: DateTime.formatIso(DateTime.nowUnsafe()),
    })),
    includeHierarchy ? captureHierarchy(adb, serial, signal) : null,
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

const packagePattern = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/;
const gradleTaskPattern = /^:?[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*$/;

async function relaunchApp(adb: string, serial: string, packageName: string, signal?: AbortSignal) {
  const output = await runAdb(
    adb,
    [
      "-s",
      serial,
      "shell",
      "monkey",
      "-p",
      packageName,
      "-c",
      "android.intent.category.LAUNCHER",
      "1",
    ],
    signal,
  );
  if (
    /\b(?:monkey aborted|No activities found|Events injected: 0)\b/i.test(output.toString("utf8"))
  ) {
    throw new Error("ADB could not launch " + packageName);
  }
}

export async function runAdbDeviceAction(
  input: {
    serial: string;
    action:
      | "dark-mode"
      | "light-mode"
      | "font-scale"
      | "rotate-portrait"
      | "rotate-landscape"
      | "rotate-auto"
      | "relaunch";
    value?: number;
    packageName?: string;
  },
  signal?: AbortSignal,
): Promise<{ ok: true }> {
  validateSerial(input.serial);
  if (input.action === "relaunch") {
    if (!input.packageName || !packagePattern.test(input.packageName)) {
      throw new AndroidLayoutRequestError({ message: "Invalid Android package name" });
    }
    await relaunchApp(adbBinary(), input.serial, input.packageName, signal);
    return { ok: true };
  }

  const commands: string[][] = [];
  switch (input.action) {
    case "dark-mode":
    case "light-mode":
      commands.push(["cmd", "uimode", "night", input.action === "dark-mode" ? "yes" : "no"]);
      break;
    case "font-scale":
      if (
        input.value === undefined ||
        !Number.isFinite(input.value) ||
        input.value < 0.5 ||
        input.value > 2
      ) {
        throw new AndroidLayoutRequestError({ message: "Font scale must be between 0.5 and 2.0" });
      }
      commands.push(["settings", "put", "system", "font_scale", String(input.value)]);
      break;
    case "rotate-auto":
      commands.push(["settings", "put", "system", "accelerometer_rotation", "1"]);
      break;
    case "rotate-portrait":
    case "rotate-landscape":
      commands.push(
        ["settings", "put", "system", "accelerometer_rotation", "0"],
        [
          "settings",
          "put",
          "system",
          "user_rotation",
          input.action === "rotate-portrait" ? "0" : "1",
        ],
      );
      break;
  }

  const adb = adbBinary();
  for (const args of commands) {
    await runAdb(adb, ["-s", input.serial, "shell", ...args], signal);
  }
  return { ok: true };
}

export async function readAdbLogcat(
  input: { serial: string; packageName?: string; level?: AndroidLogLevel; limit?: string | number },
  signal?: AbortSignal,
) {
  validateSerial(input.serial);
  const { packageName, level = "E", limit = 80 } = input;
  if (packageName !== undefined && !packagePattern.test(packageName)) {
    throw new AndroidLayoutRequestError({ message: "Invalid Android package name" });
  }
  if (typeof limit === "string" ? !/^[+-]?\d+$/.test(limit) : !Number.isInteger(limit)) {
    throw new AndroidLayoutRequestError({ message: "Logcat limit must be an integer" });
  }
  const adb = adbBinary();
  const prefix = ["-s", input.serial];
  let pid: string | null = null;
  if (packageName) {
    const output = await runAdb(adb, [...prefix, "shell", "pidof", "-s", packageName], signal).then(
      (stdout) => stdout.toString("utf8").trim(),
      (error: unknown) => {
        if (signal?.aborted) throw error;
        return "";
      },
    );
    if (/^[1-9]\d*$/.test(output)) pid = output;
  }
  const args = [
    ...prefix,
    "logcat",
    "-d",
    "-v",
    "threadtime",
    "-t",
    String(Math.min(300, Math.max(1, Number(limit)))),
  ];
  if (pid !== null) args.push(`--pid=${pid}`);
  args.push(`*:${level}`);
  const output = await runAdb(adb, args, signal);
  return parseLogcatOutput(output.toString("utf8"), pid, packageName);
}

export async function buildAndInstallAndroidApp(
  input: { cwd: string; serial: string; task?: string; packageName?: string },
  signal?: AbortSignal,
) {
  validateSerial(input.serial);
  const { task = "installDebug", serial, packageName } = input;
  if (!gradleTaskPattern.test(task)) {
    throw new AndroidLayoutRequestError({ message: "Invalid Gradle task" });
  }
  const windows = HostProcess.Platform.defaultValue() === "win32";
  const wrapperName = windows ? "gradlew.bat" : "gradlew";
  const cwd = await NodeFS.promises.realpath(input.cwd);
  const wrapper = NodePath.join(cwd, wrapperName);
  const actualWrapper = await NodeFS.promises.realpath(wrapper);
  const relative = NodePath.relative(cwd, actualWrapper);
  if (
    NodePath.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(`..${NodePath.sep}`) ||
    !(await NodeFS.promises.stat(actualWrapper)).isFile()
  ) {
    throw new AndroidLayoutRequestError({
      message: `Expected ${wrapperName} inside the workspace`,
    });
  }

  const outputTail: string[] = [];
  const startedAt = performance.now();
  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      windows ? (process.env.ComSpec ?? "cmd.exe") : wrapper,
      windows ? ["/d", "/c", ".\\gradlew.bat", task] : [task],
      {
        cwd,
        env: { ...process.env, ANDROID_SERIAL: serial },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 180_000,
        killSignal: "SIGKILL",
        windowsHide: true,
        ...(signal ? { signal } : {}),
      },
    );
    for (const stream of [child.stdout, child.stderr]) {
      NodeReadline.createInterface({ input: stream, crlfDelay: Infinity }).on("line", (line) => {
        outputTail.push(line);
        if (outputTail.length > 80) outputTail.shift();
      });
    }
    child.once("error", reject);
    child.once("close", (code, termination) =>
      resolve(code ?? (termination === "SIGKILL" ? 124 : 1)),
    );
  });
  const durationMs = Math.round(performance.now() - startedAt);

  let launched = false;
  if (exitCode === 0 && packageName && packagePattern.test(packageName)) {
    try {
      await relaunchApp(adbBinary(), serial, packageName, signal);
      launched = true;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return {
    ok: exitCode === 0,
    task,
    exitCode,
    durationMs,
    outputTail: outputTail.join("\n"),
    launched,
  };
}
