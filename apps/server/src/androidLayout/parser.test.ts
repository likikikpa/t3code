// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  extractComposeEntries,
  parseAdbDevicesOutput,
  parseFocusedActivityOutput,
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
            confidence: "medium",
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
