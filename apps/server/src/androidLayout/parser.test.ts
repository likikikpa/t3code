// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildAndInstallAndroidApp,
  captureAdbSnapshot,
  readAdbLogcat,
  runAdbDeviceAction,
} from "./adb.ts";
import {
  extractComposeEntries,
  parseAdbDevicesOutput,
  parseFocusedActivityOutput,
  parseLogcatOutput,
  parseUiAutomatorXml,
  parseWorkspaceXmlLayout,
  updateXmlNodeAttribute,
} from "./parser.ts";
import {
  readAndroidLayout,
  resolveAndroidLayoutFile,
  resolveSafeWorkspacePath,
  resolveViewToSource,
  scanAndroidWorkspace,
  updateAndroidLayoutAttribute,
} from "./resolver.ts";

describe("ADB output", () => {
  it("reads long device listings, including devices without metadata", () => {
    expect(
      parseAdbDevicesOutput(
        [
          "* daemon started successfully",
          "List of devices attached",
          "emulator-5554\tdevice product:sdk_phone model:Pixel_8 device:emu transport_id:1",
          "usb-1\tunauthorized transport_id:2",
          "usb-2\tno permissions (missing udev rules)",
        ].join("\r\n"),
      ),
    ).toEqual([
      {
        serial: "emulator-5554",
        state: "device",
        product: "sdk_phone",
        model: "Pixel_8",
        device: "emu",
      },
      { serial: "usb-1", state: "unauthorized", product: null, model: null, device: null },
      { serial: "usb-2", state: "no permissions", product: null, model: null, device: null },
    ]);
    expect(parseAdbDevicesOutput("List of devices attached\n\n")).toEqual([]);
  });

  it("prefers the focused window and falls back to the focused app", () => {
    const app = "  mFocusedApp=ActivityRecord{abc u0 io.demo/.MainActivity t17}";
    expect(
      parseFocusedActivityOutput(`${app}\n  mCurrentFocus=Window{abc u0 io.other/io.other.Dialog}`),
    ).toEqual({ packageName: "io.other", activityName: "io.other.Dialog" });
    expect(parseFocusedActivityOutput(`mCurrentFocus=null\n${app}`)).toEqual({
      packageName: "io.demo",
      activityName: ".MainActivity",
    });
    expect(parseFocusedActivityOutput("mCurrentFocus=null")).toEqual({
      packageName: null,
      activityName: null,
    });
  });

  it("parses threadtime and groups separate crashes when the app has no running PID", () => {
    const output = [
      "--------- beginning of crash",
      "12-10 14:15:16.123  800  800 E AndroidRuntime: FATAL EXCEPTION: main",
      "12-10 14:15:16.124  800  800 E AndroidRuntime: Process: io.demo, PID: 800",
      "12-10 14:15:16.125  800  800 E AndroidRuntime: java.lang.RuntimeException: Could not start",
      "12-10 14:15:16.126  999  999 E OtherTag: unrelated",
      "12-10 14:15:16.127  800  800 E AndroidRuntime:     at io.demo.Main.run(Main.kt:9)",
      "12-10 14:15:16.128  800  800 E AndroidRuntime: Caused by: java.lang.IllegalStateException",
      "12-10 14:15:16.129  801  801 F DEBUG   : *** *** *** ***",
      "12-10 14:15:16.130  801  801 F DEBUG   :     #00 pc 000000000001",
      "12-10 14:15:16.131  999  999 W ActivityManager: Restarting io.demo",
    ].join("\r\n");
    const result = parseLogcatOutput(output, null, "io.demo");
    expect(result.pid).toBeNull();
    expect(result.entries).toHaveLength(8);
    expect(result.entries[0]).toEqual({
      timestamp: "12-10 14:15:16.123",
      pid: "800",
      level: "E",
      tag: "AndroidRuntime",
      message: "FATAL EXCEPTION: main",
    });
    expect(result.crashes).toEqual([
      {
        summary: "FATAL EXCEPTION: main",
        stackTrace: [
          "FATAL EXCEPTION: main",
          "Process: io.demo, PID: 800",
          "java.lang.RuntimeException: Could not start",
          "    at io.demo.Main.run(Main.kt:9)",
          "Caused by: java.lang.IllegalStateException",
        ].join("\n"),
      },
      { summary: "*** *** *** ***", stackTrace: "*** *** *** ***\n    #00 pc 000000000001" },
    ]);
    expect(parseLogcatOutput(output, "800", "io.demo").entries).toHaveLength(9);
  });
});

describe("UI Automator XML", () => {
  it("parses hierarchy, bounds, flags, entities, and stable node IDs", () => {
    const parsed = parseUiAutomatorXml(
      [
        '<?xml version="1.0" ?>',
        '<hierarchy rotation="1">',
        '<node index="0" class="android.widget.FrameLayout" bounds="[0,0][800,400]">',
        '<node index="3" resource-id="io.demo:id/send_button" class="android.widget.Button" package="io.demo"',
        ' text="Send &amp; &lt;save&gt; &quot;it&quot; &apos;now&apos; &#65; &#x1F44B;" hint="Message" content-desc="Send" ',
        ' clickable="true" enabled="true" focused="true" focusable="true" checkable="true" checked="true" selected="true" bounds="[-4,20][220,80]"/>',
        '<node resource-id="id/list" scrollable="true"><node /></node>',
        "</node></hierarchy>",
        "UI hierarchy dumped to: /dev/tty",
      ].join("\n"),
      640,
      480,
    );
    expect(parsed).toMatchObject({
      width: 800,
      height: 480,
      rotation: 1,
      nodeCount: 4,
      root: { id: "0" },
    });
    expect(parsed.root?.children[0]).toMatchObject({
      id: "0.0",
      index: 3,
      shortId: "send_button",
      shortClass: "Button",
      packageName: "io.demo",
      contentDesc: "Send",
      hint: "Message",
      text: `Send & <save> "it" 'now' A 👋`,
      clickable: true,
      enabled: true,
      focused: true,
      focusable: true,
      checkable: true,
      checked: true,
      selected: true,
      scrollable: false,
      bounds: { left: -4, top: 20, right: 220, bottom: 80, width: 224, height: 60 },
    });
    expect(parsed.root?.children[1]).toMatchObject({
      id: "0.1",
      shortId: "list",
      scrollable: true,
      children: [{ id: "0.1.0" }],
    });
  });

  it("retains fallback dimensions when the hierarchy is truncated", () => {
    expect(parseUiAutomatorXml("<hierarchy><node>", 1080, 1920)).toEqual({
      width: 1080,
      height: 1920,
      rotation: 0,
      root: null,
      nodeCount: 0,
    });
  });
});

const layout = [
  '<?xml version="1.0" encoding="utf-8"?>',
  "<!-- <ignored />",
  "     <ignored /> -->",
  '<android.widget.LinearLayout xmlns:android="urn:android" xmlns:tools="urn:tools">',
  "    <TextView",
  '        android:id="@+id/title_text"',
  '        tools:text="A &amp; B > C" />',
  "    <Button android:id='@id/send' android:text='Send'/>",
  "</android.widget.LinearLayout>",
].join("\r\n");

describe("workspace XML layouts", () => {
  it("tracks line spans across comments, multiline tags, and self-closing tags", () => {
    expect(parseWorkspaceXmlLayout(layout)).toMatchObject({
      id: "0",
      tag: "android.widget.LinearLayout",
      shortTag: "LinearLayout",
      startLine: 4,
      endLine: 9,
      attributes: { "xmlns:android": "urn:android", "xmlns:tools": "urn:tools" },
      children: [
        {
          id: "0.0",
          startLine: 5,
          endLine: 7,
          viewId: "title_text",
          text: "A & B > C",
          rawSnippet: layout.split("\r\n").slice(4, 7).join("\n"),
        },
        { id: "0.1", startLine: 8, endLine: 8, viewId: "send", text: "Send" },
      ],
    });
    expect(parseWorkspaceXmlLayout("<!-- no root -->")).toBeNull();
    expect(parseWorkspaceXmlLayout("<root><leaf></root>")).toBeNull();
    expect(
      parseWorkspaceXmlLayout(
        `<!DOCTYPE root [<!ENTITY demo "value">]><root><![CDATA[<fake />]]><leaf /></root>`,
      )?.children,
    ).toHaveLength(1);
  });

  it("replaces a quoted attribute in the chosen opening tag and preserves the file format", () => {
    const edited = updateXmlNodeAttribute(layout, 8, 8, "android:text", `A & B < "C" > 'D'`);
    expect(edited).toBe(
      layout.replace("'Send'", "'A &amp; B &lt; &quot;C&quot; &gt; &apos;D&apos;'"),
    );
    expect(parseWorkspaceXmlLayout(edited)?.children[1]?.text).toBe(`A & B < "C" > 'D'`);
  });

  it("inserts and removes attributes with the existing multiline indentation", () => {
    const inserted = updateXmlNodeAttribute(layout, 5, 7, "android:text", "New");
    expect(inserted).toBe(
      layout.replace(
        'tools:text="A &amp; B > C" />',
        'tools:text="A &amp; B > C"\r\n        android:text="New" />',
      ),
    );
    expect(updateXmlNodeAttribute(inserted, 5, 8, "android:text", null)).toBe(layout);
    expect(updateXmlNodeAttribute(layout, 4, 9, "android:text", null)).toBe(layout);
  });

  it("rejects ambiguous or stale line ranges and invalid attribute names", () => {
    expect(() => updateXmlNodeAttribute("<root><child/></root>", 1, 1, "name", "value")).toThrow();
    expect(() => updateXmlNodeAttribute(layout, 5, 6, "name", "value")).toThrow();
    expect(() => updateXmlNodeAttribute(layout, 5, 7, 'name" x', "value")).toThrow();
  });
});

describe("Compose entries", () => {
  it("finds annotated functions and balances blocks without counting string and comment braces", () => {
    const source = [
      "// @Composable fun Ignored() {}",
      "@androidx.compose.ui.tooling.preview.Preview(",
      '    name = "Phone \\"night\\"", widthDp = 360, heightDp = 800,',
      ")",
      "@Composable",
      "private fun Demo(",
      '    label: String = "}",',
      ") {",
      "    /* { /* nested */ } */",
      '    Box { Text(label + """{""") }',
      "}",
      "",
      "@Composable fun Greeting() =",
      "    Text(",
      '        "Hello",',
      "    )",
      "fun Ordinary() {}",
      '@Preview("Tablet")',
      "fun Tablet() { }",
    ].join("\n");
    expect(extractComposeEntries(source, "Main.kt")).toEqual([
      {
        name: "Demo",
        isPreview: true,
        previewName: 'Phone "night"',
        widthDp: 360,
        heightDp: 800,
        startLine: 2,
        endLine: 11,
        signature: "private fun Demo(",
      },
      {
        name: "Greeting",
        isPreview: false,
        previewName: null,
        widthDp: null,
        heightDp: null,
        startLine: 13,
        endLine: 16,
        signature: "@Composable fun Greeting() =",
      },
      {
        name: "Tablet",
        isPreview: true,
        previewName: "Tablet",
        widthDp: null,
        heightDp: null,
        startLine: 18,
        endLine: 19,
        signature: "fun Tablet() { }",
      },
    ]);
  });
});

async function withWorkspace(
  run: (cwd: string, write: (path: string, value: string) => Promise<void>) => Promise<void>,
) {
  const cwd = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "android-layout-"));
  try {
    await run(cwd, async (path, value) => {
      const absolutePath = NodePath.join(cwd, path);
      await NodeFSP.mkdir(NodePath.dirname(absolutePath), { recursive: true });
      await NodeFSP.writeFile(absolutePath, value);
    });
  } finally {
    await NodeFSP.rm(cwd, { recursive: true, force: true });
  }
}

describe("Android workspaces", () => {
  it("scans resource variants and Compose declarations, excluding generated directories", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("app/src/main/res/layout/main.xml", layout);
      await write("app/src/main/res/layout-land/main.xml", "<View />");
      await write("app/src/main/res/drawable/icon.xml", "<icon />");
      await write("app/src/main/Main.kt", "@Composable fun Greeting() {}");
      await write("app/src/main/Util.kt", "// @Preview\nfun Utility() {}");
      for (const directory of [
        ".git",
        "node_modules",
        "build",
        ".gradle",
        ".idea",
        "dist",
        ".cxx",
        "out",
      ]) {
        await write(`${directory}/res/layout/ignored.xml`, "<ignored />");
      }
      const workspace = await scanAndroidWorkspace(cwd);
      expect(workspace.isAndroidProject).toBe(true);
      expect(workspace.xmlLayouts).toEqual([
        {
          relativePath: "app/src/main/res/layout-land/main.xml",
          name: "main.xml",
          folder: "layout-land",
          lineCount: 1,
        },
        {
          relativePath: "app/src/main/res/layout/main.xml",
          name: "main.xml",
          folder: "layout",
          lineCount: 9,
        },
      ]);
      expect(workspace.composeFiles).toMatchObject([
        { relativePath: "app/src/main/Main.kt", entries: [{ name: "Greeting" }] },
      ]);
    });
  });

  it("resolves resource declarations, references, binding, Compose, and activity source in ranked order", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("app/res/layout/main.xml", layout);
      await write("app/res/layout/parent.xml", '<include layout="@layout/main" />');
      await write("app/res/layout-land/main.xml", '<TextView android:text="@string/title" />');
      await write(
        "app/res/values/strings.xml",
        '<resources>\n    <string name="title">A &amp; B &gt; C</string>\n</resources>',
      );
      await write(
        "app/MainActivity.kt",
        [
          "class MainActivity {",
          '  // Modifier.testTag("title_text")',
          "  @Composable fun Screen() {",
          '    Modifier.testTag("title_text")',
          "    Text(stringResource(R.string.title))",
          '    Text("A & B > C")',
          '    binding.titleText.text = "another value"',
          "  }",
          "}",
        ].join("\n"),
      );
      await write("app/Legacy.java", "class Legacy { int view = R.id.title_text; }");
      const matches = await resolveViewToSource({
        cwd,
        resourceId: "io.demo:id/title_text",
        text: "A & B > C",
        className: "android.widget.TextView",
        activityName: ".MainActivity",
      });
      expect(matches.slice(0, 2).map(({ kind }) => kind)).toEqual(["compose-tag", "xml-id"]);
      expect(matches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "xml-id",
            confidence: "high",
            startLine: 5,
            endLine: 7,
            absolutePath: NodePath.resolve(cwd, "app/res/layout/main.xml"),
            symbol: "title_text",
          }),
          expect.objectContaining({ kind: "compose-tag", startLine: 4, confidence: "high" }),
          expect.objectContaining({
            kind: "strings-xml",
            startLine: 2,
            symbol: "title",
            confidence: "low",
            score: 35,
          }),
          expect.objectContaining({
            kind: "xml-text",
            relativePath: "app/res/layout-land/main.xml",
            symbol: "@string/title",
          }),
          expect.objectContaining({ kind: "compose-text", startLine: 5, symbol: "title" }),
          expect.objectContaining({ kind: "compose-text", startLine: 6, symbol: "A & B > C" }),
          expect.objectContaining({
            kind: "kotlin-id",
            startLine: 7,
            relativePath: "app/MainActivity.kt",
          }),
          expect.objectContaining({ kind: "kotlin-id", relativePath: "app/Legacy.java" }),
          expect.objectContaining({
            kind: "xml-include",
            relativePath: "app/res/layout/parent.xml",
          }),
          expect.objectContaining({
            kind: "activity",
            confidence: "low",
            relativePath: "app/MainActivity.kt",
          }),
        ]),
      );
      expect(matches.filter(({ kind }) => kind === "compose-tag")).toHaveLength(1);
      expect(matches.length).toBeLessThanOrEqual(12);
    });
  });

  it("persists an attribute edit and reloads the resulting layout with updated line numbers", async () => {
    await withWorkspace(async (cwd, write) => {
      const relativePath = "res/layout/screen.xml";
      await write(relativePath, layout);
      const absolutePath = await resolveAndroidLayoutFile(cwd, relativePath);
      const edited = await updateAndroidLayoutAttribute({
        relativePath,
        absolutePath,
        startLine: 5,
        endLine: 7,
        name: "android:text",
        value: "Saved & verified",
      });
      expect(edited.lineCount).toBe(10);
      expect(edited.root?.children[0]).toMatchObject({ text: "Saved & verified", endLine: 8 });
      expect(await readAndroidLayout(relativePath, absolutePath)).toEqual(edited);
      await expect(
        updateAndroidLayoutAttribute({
          relativePath,
          absolutePath,
          startLine: 5,
          endLine: 7,
          name: "android:text",
          value: "Stale edit",
        }),
      ).rejects.toThrow();
      expect(await readAndroidLayout(relativePath, absolutePath)).toEqual(edited);
    });
  });

  it("rejects traversal and layout symlinks targeting files outside the workspace", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("res/layout/screen.xml", "<View />");
      expect(resolveSafeWorkspacePath(cwd, "res/layout/screen.xml")).toBe(
        NodePath.join(cwd, "res/layout/screen.xml"),
      );
      for (const path of [
        "../other",
        "res/../other",
        "..\\outside",
        "/etc/passwd",
        "C:\\outside",
        "bad\0name",
      ]) {
        expect(() => resolveSafeWorkspacePath(cwd, path)).toThrow();
      }
      await withWorkspace(async (outside, writeOutside) => {
        const target = "res/layout/outside.xml";
        await writeOutside(target, "<outside />");
        await NodeFSP.symlink(NodePath.join(outside, target), NodePath.join(cwd, target), "file");
        await expect(resolveAndroidLayoutFile(cwd, target)).rejects.toThrow();
        expect((await scanAndroidWorkspace(cwd)).xmlLayouts).toHaveLength(1);
      });
    });
  });
});

describe("Android source ranking", () => {
  it("ranks XML and Compose resource usages above string definitions and non-UI literals", async () => {
    await withWorkspace(async (cwd, write) => {
      await write(
        "res/values/strings_labels.xml",
        '<resources><string name="save">Save</string></resources>',
      );
      await write(
        "res/values-fr/strings.xml",
        '<resources><string name="save">Save</string></resources>',
      );
      await write("res/layout/screen.xml", '<Button android:text="@string/save" />');
      await write("Screen.kt", "@Composable fun Screen() { Text(stringResource(R.string.save)) }");
      await write("Logger.kt", 'val log = "Save"');
      const matches = await resolveViewToSource({
        cwd,
        text: "Save",
        className: "android.widget.Button",
      });
      expect(matches.map(({ relativePath, kind, score }) => [relativePath, kind, score])).toEqual([
        ["res/layout/screen.xml", "xml-text", 80],
        ["Screen.kt", "compose-text", 68],
        ["res/values/strings_labels.xml", "strings-xml", 35],
        ["Logger.kt", "compose-text", 28],
      ]);
    });
  });

  it("finds the focused activity and boosts referenced layouts and called Compose screens by 25", async () => {
    await withWorkspace(async (cwd, write) => {
      await write(
        "src/main/legacy/Host.java",
        "package legacy; class Host { int screen = R.layout.wrong; }",
      );
      await write(
        "src/main/demo/Host.kt",
        [
          "package demo",
          "class Host {",
          "  val legacy = R.layout.direct",
          "  val binding: ZCurrentBinding",
          "  fun create() { setContent { ZScreen() } }",
          "}",
        ].join("\n"),
      );
      for (const name of ["direct", "wrong", "z_current"]) {
        await write(`res/layout/${name}.xml`, '<Button android:text="Save" />');
      }
      await write("AScreen.kt", '@Composable fun AScreen() { Text("Save") }');
      await write("ZScreen.kt", '@Composable fun ZScreen() { Text("Save") }');
      const matches = await resolveViewToSource({
        cwd,
        text: "Save",
        activityName: ".Host",
        packageName: "demo",
      });
      expect(matches.map(({ relativePath, score }) => [relativePath, score])).toEqual([
        ["res/layout/direct.xml", 95],
        ["res/layout/z_current.xml", 95],
        ["ZScreen.kt", 93],
        ["res/layout/wrong.xml", 70],
        ["AScreen.kt", 68],
        ["src/main/demo/Host.kt", 45],
      ]);
    });
  });

  it("distinguishes ID declarations and references and downgrades test sources", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("src/main/res/layout/declared.xml", '<View android:id="@+id/title" />');
      await write("src/main/res/layout/reference.xml", '<View android:id="@id/title" />');
      await write("src/main/References.kt", "val id = R.id.title");
      await write("src/commonTest/res/layout/a.xml", '<View android:id="@+id/title" />');
      await write(
        "src/main/AScreenSpec.kt",
        '@Composable fun ScreenTest() { Modifier.testTag("title"); Text("Save") }',
      );
      await write("src/main/ZScreen.kt", '@Composable fun Screen() { Modifier.testTag("title") }');
      const matches = await resolveViewToSource({
        cwd,
        resourceId: "io.demo:id/title",
        text: "Save",
      });
      expect(matches.map(({ kind, confidence, score }) => [kind, confidence, score])).toEqual([
        ["xml-id", "high", 100],
        ["compose-tag", "high", 100],
        ["xml-id", "medium", 75],
        ["kotlin-id", "medium", 72],
        ["xml-id", "medium", 55],
        ["compose-tag", "medium", 55],
        ["compose-text", "low", 23],
      ]);
    });
  });

  it("ignores system IDs and matches framework classes only when there is independent evidence", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("res/layout/a.xml", '<TextView android:id="@+id/title" />');
      await write("res/layout/b.xml", "<io.demo.Caption />");
      await write("TextView.kt", "class TextView { val id = R.id.title }");
      for (const resourceId of ["", "android:id/title", "com.android.systemui:id/title"]) {
        expect(
          await resolveViewToSource({ cwd, resourceId, className: "android.widget.TextView" }),
        ).toEqual([]);
      }
      expect(await resolveViewToSource({ cwd, className: "io.demo.Caption" })).toMatchObject([
        { relativePath: "res/layout/b.xml", confidence: "low" },
      ]);
      expect(await resolveViewToSource({ cwd, resourceId: "io.demo:id/title" })).toMatchObject([
        { relativePath: "res/layout/a.xml", kind: "xml-id" },
        { relativePath: "TextView.kt", kind: "kotlin-id" },
      ]);
    });
  });

  it("uses hints, case-insensitive labels, localized plurals and arrays, and format strings", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("res/layout/a.xml", '<EditText android:hint="@string/search" />');
      await write("res/layout/b.xml", '<EditText android:hint="SEARCH" />');
      await write(
        "res/values/strings.xml",
        '<resources><string name="search">Search</string></resources>',
      );
      await write(
        "res/values-fr/strings_catalog.xml",
        [
          "<resources>",
          '  <string name="welcome">Bonjour %1$s !</string>',
          '  <plurals name="items"><item quantity="other">%d articles</item></plurals>',
          '  <string-array name="totals"><item>Total %.2f</item></string-array>',
          '  <string name="weak">{} %s</string>',
          "</resources>",
        ].join("\n"),
      );
      await write(
        "Catalogue.kt",
        "@Composable fun Catalogue() { use(R.string.welcome, R.plurals.items, R.array.totals) }",
      );
      const hints = await resolveViewToSource({
        cwd,
        hint: "SEARCH",
        className: "android.widget.EditText",
      });
      expect(hints).toMatchObject([
        { relativePath: "res/layout/b.xml", score: 80 },
        { relativePath: "res/layout/a.xml", score: 75 },
        { kind: "strings-xml", score: 30 },
      ]);
      for (const [text, symbol] of [
        ["Bonjour Ada !", "welcome"],
        ["3 articles", "items"],
        ["Total 3.50", "totals"],
      ] as const) {
        expect(await resolveViewToSource({ cwd, text })).toMatchObject([
          { kind: "compose-text", score: 60, symbol },
          { kind: "strings-xml", score: 27, symbol },
        ]);
      }
      expect(await resolveViewToSource({ cwd, text: "{} uncertain" })).toEqual([]);
    });
  });

  it("resolves Kotlin templates and testTag string constants and ignores commented code", async () => {
    await withWorkspace(async (cwd, write) => {
      await write(
        "Screen.kt",
        [
          'const val SubmitTag = "submit_button"',
          'private val CancelTag: String = "cancel_button"',
          "@Composable fun Screen() {",
          "  Modifier.testTag(tag = SubmitTag)",
          "  Modifier.testTag(CancelTag)",
          '  // Modifier.testTag("comment_only")',
          '  Text("For ${customer.name}: $count items")',
          '  Text("Hi $name")',
          '  Text("Price: \\$amount")',
          "}",
        ].join("\n"),
      );
      for (const [resourceId, startLine] of [
        ["submit_button", 4],
        ["cancel_button", 5],
      ] as const) {
        expect(await resolveViewToSource({ cwd, resourceId })).toMatchObject([
          { kind: "compose-tag", score: 100, startLine },
        ]);
      }
      expect(await resolveViewToSource({ cwd, resourceId: "comment_only" })).toEqual([]);
      expect(await resolveViewToSource({ cwd, text: "For Ada: 4 items" })).toMatchObject([
        { kind: "compose-text", score: 60, startLine: 7 },
      ]);
      expect(await resolveViewToSource({ cwd, text: "FOR ADA: 4 ITEMS" })).toMatchObject([
        { kind: "compose-text", score: 55, startLine: 7 },
      ]);
      expect(await resolveViewToSource({ cwd, text: "Hi Ada" })).toEqual([]);
      expect(await resolveViewToSource({ cwd, text: "Price: $5" })).toEqual([]);
    });
  });

  it("boosts matching ancestors and sibling labels in both XML and Kotlin up to their caps", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("res/layout/a.xml", '<Button android:id="@+id/title" />');
      await write(
        "res/layout/z.xml",
        [
          '<LinearLayout android:id="@+id/card_list">',
          '  <LinearLayout android:id="@+id/card_header">',
          '    <LinearLayout android:id="@+id/card_body">',
          '      <Button android:id="@+id/title" />',
          '      <TextView android:text="@string/first" />',
          '      <TextView android:text="Second" />',
          '      <TextView android:text="Third" />',
          '      <TextView android:text="Fourth" />',
          "    </LinearLayout>",
          "  </LinearLayout>",
          "</LinearLayout>",
        ].join("\n"),
      );
      await write(
        "res/values/strings.xml",
        '<resources><string name="first">First</string></resources>',
      );
      await write(
        "ZScreen.kt",
        [
          "@Composable fun Screen() {",
          '  use(R.id.card_list, binding.cardHeader, Modifier.testTag("card_body"))',
          '  Modifier.testTag("title")',
          '  Text(stringResource(R.string.first)); Text("Second"); Text("Third"); Text("Fourth")',
          "}",
        ].join("\n"),
      );
      const context = {
        cwd,
        ancestorIds: ["io.demo:id/card_body", "card_header", "card_list", "android:id/title"],
        siblingTexts: ["@string/first", "SECOND", "Third", "Fourth"],
      };
      const direct = await resolveViewToSource({ ...context, resourceId: "io.demo:id/title" });
      expect(direct.map(({ relativePath, score }) => [relativePath, score])).toEqual([
        ["res/layout/z.xml", 154],
        ["ZScreen.kt", 154],
        ["res/layout/a.xml", 100],
      ]);
      expect(direct.every(({ reason }) => reason === undefined)).toBe(true);
      const fallback = await resolveViewToSource({ ...context, text: "A dynamic label" });
      expect(fallback).toMatchObject([
        {
          relativePath: "res/layout/z.xml",
          startLine: 3,
          confidence: "medium",
          reason: "ancestor #card_body",
        },
        { relativePath: "ZScreen.kt", confidence: "low", reason: "screen context" },
      ]);
      expect(await resolveViewToSource({ cwd, siblingTexts: ["FIRST", "Second"] })).toMatchObject([
        { relativePath: "res/layout/z.xml", confidence: "low", reason: "screen context" },
        { relativePath: "ZScreen.kt", confidence: "low", reason: "screen context" },
      ]);
    });
  });

  it("requires two distinct source strings for sibling-only context", async () => {
    await withWorkspace(async (cwd, write) => {
      await write("Repeated.kt", '@Composable fun Screen() { Text("Result: $value") }');
      expect(
        await resolveViewToSource({ cwd, siblingTexts: ["Result: yes", "Result: no"] }),
      ).toEqual([]);
    });
  });

  it("uses both labels on a Compose container and ranks its heading ahead of the subtitle", async () => {
    await withWorkspace(async (cwd, write) => {
      const screen = "app/src/main/java/com/demo/app/DetoxScreen.kt";
      await write(
        "app/src/main/res/layout/activity_main.xml",
        '<ViewPager android:id="@+id/pager" />',
      );
      await write(
        "app/src/main/res/values/strings.xml",
        '<resources><string name="extras">Focus extras</string>' +
          '<string name="description">Configure %1$s.</string></resources>',
      );
      await write(
        "app/src/main/java/com/demo/app/AnotherScreen.kt",
        '@Composable fun AnotherScreen() { Text("Configure $options.") }',
      );
      await write(
        screen,
        [
          "@Composable fun DetoxScreen() {",
          "  Button(onClick = {}) {",
          "    Text(stringResource(R.string.extras))",
          "    Text(stringResource(R.string.description, settings))",
          "  }",
          "}",
        ].join("\n"),
      );
      const matches = await resolveViewToSource({
        cwd,
        text: "",
        descendantTexts: ["Focus extras", "Configure emergency call and mid-session breaks."],
        nearbyTexts: ["Focus extras"],
        ancestorIds: ["pager"],
        inCompose: true,
      });
      expect(matches.slice(0, 2)).toMatchObject([
        {
          relativePath: screen,
          startLine: 3,
          kind: "compose-text",
          confidence: "medium",
          reason: "child text",
          score: 84,
        },
        {
          relativePath: screen,
          startLine: 4,
          kind: "compose-text",
          confidence: "medium",
          reason: "child text",
          score: 72,
        },
      ]);
      expect(matches.map(({ reason }) => reason)).not.toContain("host container");
      expect(matches.map(({ reason }) => reason)).not.toContain("row label");
      expect(matches[2]).toMatchObject({
        relativePath: "app/src/main/java/com/demo/app/AnotherScreen.kt",
        reason: "child text",
      });
    });
  });

  it("uses row labels for textless Compose controls and prioritizes Compose screen context on fallback", async () => {
    await withWorkspace(async (cwd, write) => {
      await write(
        "res/layout/activity_main.xml",
        '<LinearLayout android:id="@+id/outer"><ViewPager android:id="@+id/pager" /></LinearLayout>',
      );
      await write(
        "MainActivity.kt",
        "class MainActivity { fun init() = setContentView(R.layout.activity_main) }",
      );
      await write("Log.java", 'class Log { String label = "Strict mode"; }');
      await write(
        "SwitchScreen.kt",
        [
          "@Composable fun SwitchScreen() {",
          "  Row {",
          '    Text("Strict mode")',
          "    Switch(checked = enabled, onCheckedChange = {})",
          "  }",
          '  Text("Focus settings")',
          "}",
        ].join("\n"),
      );
      const context = {
        cwd,
        activityName: ".MainActivity",
        ancestorIds: ["pager", "outer"],
        inCompose: true,
      };
      const matches = await resolveViewToSource({
        ...context,
        resourceId: "unresolved_switch",
        nearbyTexts: ["Strict mode"],
      });
      expect(matches[0]).toMatchObject({
        relativePath: "SwitchScreen.kt",
        startLine: 3,
        kind: "compose-text",
        confidence: "medium",
        reason: "row label",
        score: 60,
      });
      expect(matches.map(({ reason }) => reason)).not.toContain("host container");
      const fallback = await resolveViewToSource({
        ...context,
        siblingTexts: ["Strict mode", "Focus settings"],
      });
      expect(fallback.slice(0, 2)).toMatchObject([
        {
          relativePath: "SwitchScreen.kt",
          kind: "compose-text",
          reason: "screen context",
          score: 64,
        },
        {
          relativePath: "res/layout/activity_main.xml",
          kind: "xml-id",
          confidence: "low",
          reason: "host container",
          score: 25,
        },
      ]);
    });
  });

  it("matches child and row labels in XML and ranks non-UI child strings lower", async () => {
    await withWorkspace(async (cwd, write) => {
      await write(
        "res/values/strings.xml",
        '<resources><plurals name="items"><item quantity="other">%1$d items</item></plurals></resources>',
      );
      await write(
        "res/layout/card.xml",
        '<LinearLayout><TextView android:text="@plurals/items" /><Switch android:contentDescription="Strict mode" /></LinearLayout>',
      );
      await write("Log.java", 'class Log { String label = "3 ITEMS"; }');
      await write("Log.kt", 'fun log() = "3 ITEMS"');
      expect(await resolveViewToSource({ cwd, descendantTexts: ["3 ITEMS"] })).toMatchObject([
        { relativePath: "res/layout/card.xml", kind: "xml-text", reason: "child text", score: 59 },
        { relativePath: "Log.java", confidence: "low", reason: "child text", score: 30 },
        { relativePath: "Log.kt", confidence: "low", reason: "child text", score: 30 },
      ]);
      expect(await resolveViewToSource({ cwd, nearbyTexts: ["strict mode"] })).toMatchObject([
        { relativePath: "res/layout/card.xml", kind: "xml-text", reason: "row label", score: 57 },
      ]);
    });
  });

  it("scopes a parent workspace to Android projects and selects the requested package", async () => {
    await withWorkspace(async (cwd, write) => {
      const source = "src/main/java/ui/Screen.kt";
      const layout = "src/main/res/layout/main.xml";
      const selected = `MyApp/app/${source}`;
      await write("MyApp/settings.gradle", "include ':app'");
      await write("MyApp/app/build.gradle.kts", 'android { namespace = "com.demo.app" }');
      await write("group/OtherApp/AndroidManifest.xml", '<manifest package="com.other.app" />');
      const folders = [".local", "Android/Sdk", "other-repo", "MyApp/app", "group/OtherApp"];
      for (const folder of folders) {
        await write(`${folder}/${source}`, '@Composable fun Screen() { Text("Open") }');
        await write(`${folder}/${layout}`, '<TextView android:text="Open" />');
      }
      for (const folder of [".local", "Android/Sdk"]) {
        await write(`${folder}/settings.gradle`, "");
        await write(`${folder}/build.gradle`, 'android { applicationId "com.demo.app" }');
      }
      await write(`MyApp/.cache/${source}`, '@Composable fun Screen() { Text("Open") }');
      await write(`MyApp/node_modules/${layout}`, '<TextView android:text="Open" />');

      const matches = await resolveViewToSource({ cwd, packageName: "com.demo.app", text: "Open" });
      expect(matches.map(({ relativePath, absolutePath }) => [relativePath, absolutePath])).toEqual(
        [
          [`MyApp/app/${layout}`, NodePath.join(cwd, `MyApp/app/${layout}`)],
          [selected, NodePath.join(cwd, selected)],
        ],
      );
      const otherPackage = await resolveViewToSource({
        cwd,
        packageName: "com.other.app",
        text: "Open",
      });
      expect(otherPackage.map(({ relativePath }) => relativePath)).toEqual([
        `group/OtherApp/${layout}`,
        `group/OtherApp/${source}`,
      ]);
      const workspace = await scanAndroidWorkspace(cwd);
      expect(workspace.xmlLayouts.map(({ relativePath }) => relativePath)).toEqual([
        `MyApp/app/${layout}`,
        `group/OtherApp/${layout}`,
      ]);
      expect(workspace.composeFiles.map(({ relativePath }) => relativePath)).toEqual([
        selected,
        `group/OtherApp/${source}`,
      ]);
    });
  });

  it("refreshes cached Kotlin, layout nodes, and string resources after an immediate edit", async () => {
    await withWorkspace(async (cwd, write) => {
      const layout = "res/layout/main.xml";
      const strings = "res/values/strings.xml";
      const screen = "Screen.kt";
      await write(layout, '<TextView android:text="@string/label" />');
      await write(strings, '<resources><string name="label">Before</string></resources>');
      await write(screen, '@Composable fun Screen() { Text("Before") }');
      const input = { cwd, descendantTexts: ["Before"] };
      expect((await resolveViewToSource(input)).map(({ relativePath }) => relativePath)).toEqual([
        layout,
        screen,
      ]);

      await write(layout, '\n<TextView android:text="@string/label" />');
      await write(strings, '<resources><string name="label">Latest</string></resources>');
      await write(screen, '\n@Composable fun Screen() { Text("Latest") }');
      const updated = await resolveViewToSource({ cwd, descendantTexts: ["Latest"] });
      expect(updated.map(({ relativePath, startLine }) => [relativePath, startLine])).toEqual([
        [layout, 2],
        [screen, 2],
      ]);
      expect(await resolveViewToSource(input)).toEqual([]);
    });
  });

  it("populates resource tokens on read and edit, with default qualifiers and safe one-hop aliases", async () => {
    await withWorkspace(async (cwd, write) => {
      const relativePath = "res/layout/screen.xml";
      await write(relativePath, '<TextView android:text="@string/title" />');
      await write(
        "res/values/strings.xml",
        '<resources><string name="title">A &amp; B</string><string name="heading">@string/title</string><string name="chain">@string/heading</string><string name="loop">@string/loop</string></resources>',
      );
      await write(
        "res/values-fr/strings_extra.xml",
        '<resources><string name="title">Autre</string><string name="localized">Bonjour</string></resources>',
      );
      await write(
        "res/values/colors.xml",
        '<resources><color name="accent">#ABCDEF</color><item type="color" name="text">@color/accent</item></resources>',
      );
      await write(
        "res/values/dimens_spacing.xml",
        '<resources><dimen name="gap">8dp</dimen></resources>',
      );
      await write(
        "res/values-land/dimens.xml",
        '<resources><dimen name="gap">12dp</dimen><dimen name="offset">@dimen/gap</dimen></resources>',
      );
      const absolutePath = await resolveAndroidLayoutFile(cwd, relativePath);
      const resources = {
        strings: {
          title: "A & B",
          heading: "A & B",
          chain: "@string/heading",
          loop: "@string/loop",
          localized: "Bonjour",
        },
        colors: { accent: "#ABCDEF", text: "#ABCDEF" },
        dimens: { gap: "8dp", offset: "8dp" },
      };
      expect((await readAndroidLayout(relativePath, absolutePath, cwd)).resources).toEqual(
        resources,
      );
      const edited = await updateAndroidLayoutAttribute({
        cwd,
        relativePath,
        absolutePath,
        startLine: 1,
        endLine: 1,
        name: "android:padding",
        value: "@dimen/gap",
      });
      expect(edited.resources).toEqual(resources);
      expect(edited.root?.attributes["android:padding"]).toBe("@dimen/gap");
    });
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "Android device and build commands",
  () => {
    it("captures a fast snapshot, runs allowlisted controls, filters logcat, and builds with a selected serial", async () => {
      await withWorkspace(async (cwd, write) => {
        const callsPath = NodePath.join(cwd, "adb-calls.jsonl");
        await write(
          "platform-tools/adb",
          [
            "#!/usr/bin/env node",
            'const fs = require("node:fs")',
            "const args = process.argv.slice(2)",
            `fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + "\\n")`,
            'if (args[3] === "screencap") process.stdout.write(Buffer.from("89504e470d0a1a0a0000000d494844520000014000000280", "hex"))',
            'if (args[3] === "dumpsys") console.log("mCurrentFocus=Window{abc u0 io.demo/.MainActivity}")',
            'if (args[3] === "uiautomator") console.log("<hierarchy rotation=\\"1\\"><node/></hierarchy>")',
            'if (args[3] === "pidof" && args[5] === "io.demo") console.log("456")',
            'if (args[3] === "pidof" && args[5] !== "io.demo") process.exitCode = 1',
            'if (args[2] === "logcat") console.log("12-10 14:15:16.123 456 456 E AndroidRuntime: FATAL EXCEPTION: main\\n12-10 14:15:16.124 12 12 W Other: unrelated")',
          ].join("\n"),
        );
        await write(
          "gradlew",
          [
            "#!/bin/sh",
            'i=1; while [ "$i" -le 84 ]; do printf "%s %s %s\\n" "$i" "$ANDROID_SERIAL" "$1"; i=$((i+1)); done',
          ].join("\n"),
        );
        await NodeFSP.chmod(NodePath.join(cwd, "platform-tools/adb"), 0o755);
        await NodeFSP.chmod(NodePath.join(cwd, "gradlew"), 0o755);
        vi.stubEnv("ANDROID_HOME", cwd);
        const serial = "emulator-5554";
        try {
          const fast = await captureAdbSnapshot(serial, undefined, false);
          expect(fast).toMatchObject({
            width: 320,
            height: 640,
            focusedActivity: ".MainActivity",
            focusedPackage: "io.demo",
            root: null,
            nodeCount: 0,
            hierarchyError: null,
            screenshotDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
          });
          expect(await NodeFSP.readFile(callsPath, "utf8")).not.toContain("uiautomator");
          expect(await captureAdbSnapshot(serial)).toMatchObject({ rotation: 1, nodeCount: 1 });
          await runAdbDeviceAction({ serial, action: "dark-mode" });
          await runAdbDeviceAction({ serial, action: "light-mode" });
          await runAdbDeviceAction({ serial, action: "rotate-landscape" });
          await runAdbDeviceAction({ serial, action: "rotate-portrait" });
          await runAdbDeviceAction({ serial, action: "rotate-auto" });
          await runAdbDeviceAction({ serial, action: "font-scale", value: 1.25 });
          await expect(
            runAdbDeviceAction({ serial, action: "font-scale", value: Infinity }),
          ).rejects.toThrow("Font scale");
          await expect(
            runAdbDeviceAction({ serial, action: "relaunch", packageName: "io.demo;ls" }),
          ).rejects.toThrow("package name");
          await expect(runAdbDeviceAction({ serial: "-bad", action: "dark-mode" })).rejects.toThrow(
            "serial",
          );
          const running = await readAdbLogcat({
            serial,
            packageName: "io.demo",
            level: "W",
            limit: "400",
          });
          expect(running.pid).toBe("456");
          const stopped = await readAdbLogcat({ serial, packageName: "io.stopped", limit: 0 });
          expect(stopped).toMatchObject({ pid: null, entries: [{ tag: "AndroidRuntime" }] });
          await expect(
            buildAndInstallAndroidApp({ cwd, serial, task: "not a task" }),
          ).rejects.toThrow("Gradle task");
          const built = await buildAndInstallAndroidApp({
            cwd,
            serial,
            task: ":app:installDebug",
            packageName: "io.demo",
          });
          expect(built).toMatchObject({
            ok: true,
            task: ":app:installDebug",
            exitCode: 0,
            launched: true,
          });
          expect(built.outputTail.split("\n")).toHaveLength(80);
          expect(built.outputTail).toMatch(/^5 emulator-5554 :app:installDebug\n/);
          expect(built.outputTail).toMatch(/\n84 emulator-5554 :app:installDebug$/);
          await write("gradlew", '#!/bin/sh\nprintf "Build failed\\n" >&2\nexit 7\n');
          expect(
            await buildAndInstallAndroidApp({ cwd, serial, packageName: "io.demo" }),
          ).toMatchObject({
            ok: false,
            task: "installDebug",
            exitCode: 7,
            launched: false,
            outputTail: "Build failed",
          });
          const calls = (await NodeFSP.readFile(callsPath, "utf8"))
            .trimEnd()
            .split("\n")
            .map((line) => (JSON.parse(line) as string[]).slice(2));
          expect(calls).toEqual(
            expect.arrayContaining([
              ["shell", "cmd", "uimode", "night", "yes"],
              ["shell", "cmd", "uimode", "night", "no"],
              ["shell", "settings", "put", "system", "accelerometer_rotation", "0"],
              ["shell", "settings", "put", "system", "accelerometer_rotation", "1"],
              ["shell", "settings", "put", "system", "user_rotation", "1"],
              ["shell", "settings", "put", "system", "user_rotation", "0"],
              ["shell", "settings", "put", "system", "font_scale", "1.25"],
              ["logcat", "-d", "-v", "threadtime", "-t", "300", "--pid=456", "*:W"],
              ["logcat", "-d", "-v", "threadtime", "-t", "1", "*:E"],
              ["shell", "monkey", "-p", "io.demo", "-c", "android.intent.category.LAUNCHER", "1"],
            ]),
          );
          expect(calls.filter((args) => args[1] === "monkey")).toHaveLength(1);
        } finally {
          vi.unstubAllEnvs();
        }
      });
    });
  },
);
