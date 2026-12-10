import { PreviewAnnotationContextRecord, PreviewAnnotationPayloadSchema } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  previewAnnotationContextLabel,
  previewAnnotationContextRecord,
} from "../../lib/composerContextRecords";
import type {
  AndroidSourceMatch,
  AndroidViewBounds,
  AndroidViewNode,
  ComposeEntry,
  XmlLayoutNode,
} from "./androidLayoutApi";
import {
  androidColorToCss,
  appendTextToComposerPrompt,
  buildComposeEntryAnnotation,
  buildGradleErrorAnnotation,
  buildLiveViewAnnotation,
  buildLogcatCrashAnnotation,
  buildMultiLiveViewAnnotation,
  buildXmlNodeAnnotation,
  extractResolveContext,
  filterSystemUiTree,
  findNodeById,
  formatComposeEntryAiLink,
  formatLiveViewAiLink,
  formatXmlNodeAiLink,
  getNodeBreadcrumb,
  hitTestAndroidView,
  hitTestAndroidViewsAll,
  joinWorkspacePath,
  resolveAndroidResourceToken,
} from "./androidLayout.logic";

function bounds(left: number, top: number, right: number, bottom: number): AndroidViewBounds {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function viewNode(
  id: string,
  shortClass: string,
  box: AndroidViewBounds,
  overrides: Partial<AndroidViewNode> = {},
  children: ReadonlyArray<AndroidViewNode> = [],
): AndroidViewNode {
  return {
    id,
    index: 0,
    className: `android.widget.${shortClass}`,
    shortClass,
    packageName: "com.example",
    resourceId: "",
    shortId: "",
    text: "",
    contentDesc: "",
    hint: "",
    clickable: false,
    enabled: true,
    focusable: false,
    focused: false,
    scrollable: false,
    selected: false,
    checkable: false,
    checked: false,
    bounds: box,
    children,
    ...overrides,
  };
}

const button = viewNode("0.0.1", "Button", bounds(100, 200, 300, 280), {
  shortId: "submit",
  resourceId: "com.example:id/submit",
  text: "Submit",
  clickable: true,
});
const label = viewNode("0.0.0", "TextView", bounds(0, 100, 400, 180), { text: "Hello" });
const column = viewNode("0.0", "LinearLayout", bounds(0, 100, 400, 400), {}, [label, button]);
const overlay = viewNode("0.1", "FrameLayout", bounds(0, 0, 400, 100), {}, []);
const root = viewNode("0", "FrameLayout", bounds(0, 0, 1080, 1920), {}, [column, overlay]);

const match: AndroidSourceMatch = {
  relativePath: "app/src/main/res/layout/activity_main.xml",
  absolutePath: "/work/app/src/main/res/layout/activity_main.xml",
  startLine: 12,
  endLine: 18,
  kind: "xml-id",
  confidence: "high",
  symbol: "submit",
  snippet: '<Button\n  android:id="@+id/submit"\n  android:text="Submit" />',
};

describe("hitTestAndroidView", () => {
  it("returns null for a null root or a miss", () => {
    expect(hitTestAndroidView(null, 5, 5)).toBeNull();
    expect(hitTestAndroidView(root, 2000, 2000)).toBeNull();
  });

  it("returns the deepest node containing the point", () => {
    expect(hitTestAndroidView(root, 150, 220)?.id).toBe("0.0.1");
    expect(hitTestAndroidView(root, 50, 120)?.id).toBe("0.0.0");
    expect(hitTestAndroidView(root, 380, 380)?.id).toBe("0.0");
    expect(hitTestAndroidView(root, 10, 10)?.id).toBe("0.1");
    expect(hitTestAndroidView(root, 900, 1500)?.id).toBe("0");
  });

  it("prefers the smallest overlapping sibling at the same depth", () => {
    const big = viewNode("a", "View", bounds(0, 0, 500, 500));
    const small = viewNode("b", "View", bounds(100, 100, 200, 200));
    const parent = viewNode("p", "FrameLayout", bounds(0, 0, 500, 500), {}, [small, big]);
    expect(hitTestAndroidView(parent, 150, 150)?.id).toBe("b");
  });

  it("ignores zero-area nodes and treats the right/bottom edge as exclusive", () => {
    const empty = viewNode("e", "View", bounds(50, 50, 50, 50));
    const parent = viewNode("p", "FrameLayout", bounds(0, 0, 100, 100), {}, [empty]);
    expect(hitTestAndroidView(parent, 50, 50)?.id).toBe("p");
    expect(hitTestAndroidView(parent, 100, 100)).toBeNull();
  });
});

describe("tree helpers", () => {
  it("finds nodes by id", () => {
    expect(findNodeById(root, "0.0.1")?.shortClass).toBe("Button");
    expect(findNodeById(root, "missing")).toBeNull();
    expect(findNodeById(null, "0")).toBeNull();
  });

  it("builds a root-to-target breadcrumb", () => {
    expect(getNodeBreadcrumb(root, "0.0.1").map((node) => node.id)).toEqual(["0", "0.0", "0.0.1"]);
    expect(getNodeBreadcrumb(root, "0").map((node) => node.id)).toEqual(["0"]);
    expect(getNodeBreadcrumb(root, "nope")).toEqual([]);
    expect(getNodeBreadcrumb(null, "0")).toEqual([]);
  });
});

describe("formatLiveViewAiLink", () => {
  it("includes source link, id, widget, text, bounds, hierarchy and snippet", () => {
    const text = formatLiveViewAiLink({
      node: button,
      breadcrumb: getNodeBreadcrumb(root, button.id),
      matches: [match],
      focusedActivity: "com.example/.MainActivity",
    });
    expect(text).toContain("com.example/.MainActivity");
    expect(text).toContain(
      "[app/src/main/res/layout/activity_main.xml:12-18](/work/app/src/main/res/layout/activity_main.xml:12)",
    );
    expect(text).toContain("@+id/submit");
    expect(text).toContain("android.widget.Button");
    expect(text).toContain('text: "Submit"');
    expect(text).toContain("[100,200][300,280] (200×80px)");
    expect(text).toContain("FrameLayout > LinearLayout > Button#submit");
    expect(text).toContain('android:id="@+id/submit"');
  });

  it("degrades gracefully without matches", () => {
    const text = formatLiveViewAiLink({ node: label, breadcrumb: [], matches: [] });
    expect(text).toContain("source: not resolved");
    expect(text).not.toContain("@+id/");
    expect(text).not.toContain("snippet");
  });
});

const xmlChild: XmlLayoutNode = {
  id: "0.1",
  tag: "com.google.android.material.button.MaterialButton",
  shortTag: "MaterialButton",
  viewId: "@+id/save",
  text: "Save",
  attributes: {
    "android:id": "@+id/save",
    "android:text": "Save",
    "android:layout_width": "wrap_content",
    "tools:ignore": "x",
  },
  startLine: 20,
  endLine: 24,
  rawSnippet: '<MaterialButton android:id="@+id/save" />',
  children: [],
};
const xmlRoot: XmlLayoutNode = {
  id: "0",
  tag: "LinearLayout",
  shortTag: "LinearLayout",
  viewId: "",
  text: "",
  attributes: {},
  startLine: 2,
  endLine: 40,
  rawSnippet: "<LinearLayout>",
  children: [xmlChild],
};

describe("formatXmlNodeAiLink", () => {
  it("references the file range, id, tag, hierarchy and key attributes", () => {
    const text = formatXmlNodeAiLink({
      relativePath: "res/layout/main.xml",
      absolutePath: "/p/res/layout/main.xml",
      node: xmlChild,
      breadcrumb: getNodeBreadcrumb(xmlRoot, xmlChild.id),
    });
    expect(text).toContain("[res/layout/main.xml:20-24](/p/res/layout/main.xml:20)");
    expect(text).toContain("id: @+id/save");
    expect(text).toContain("<com.google.android.material.button.MaterialButton>");
    expect(text).toContain("LinearLayout > MaterialButton#save");
    expect(text).toContain('android:text="Save"');
    expect(text).toContain('android:layout_width="wrap_content"');
    expect(text).not.toContain("tools:ignore");
  });

  it("normalizes bare view ids and omits the id line when absent", () => {
    const bare = formatXmlNodeAiLink({
      relativePath: "a.xml",
      absolutePath: "/a.xml",
      node: { ...xmlChild, viewId: "save" },
      breadcrumb: [],
    });
    expect(bare).toContain("id: @+id/save");
    const none = formatXmlNodeAiLink({
      relativePath: "a.xml",
      absolutePath: "/a.xml",
      node: xmlRoot,
      breadcrumb: [],
    });
    expect(none).not.toContain("- id:");
  });
});

describe("formatComposeEntryAiLink", () => {
  const base: ComposeEntry = {
    name: "HomeScreenPreview",
    isPreview: true,
    previewName: "Home",
    widthDp: 360,
    heightDp: 640,
    startLine: 30,
    endLine: 42,
    signature: "@Preview fun HomeScreenPreview()",
  };

  it("formats previews with dimensions", () => {
    const text = formatComposeEntryAiLink({
      relativePath: "app/Home.kt",
      absolutePath: "/p/app/Home.kt",
      entry: base,
    });
    expect(text).toContain("[app/Home.kt:30-42](/p/app/Home.kt:30)");
    expect(text).toContain('@Preview "Home" 360×640dp');
    expect(text).toContain("name: HomeScreenPreview");
    expect(text).toContain("signature: `@Preview fun HomeScreenPreview()`");
  });

  it("formats plain composables", () => {
    const text = formatComposeEntryAiLink({
      relativePath: "app/Home.kt",
      absolutePath: "/p/app/Home.kt",
      entry: {
        ...base,
        isPreview: false,
        previewName: null,
        widthDp: null,
        heightDp: null,
        startLine: 5,
        endLine: 5,
        signature: "fun HomeScreen()",
      },
    });
    expect(text).toContain("[app/Home.kt:5](/p/app/Home.kt:5)");
    expect(text).toContain("@Composable");
    expect(text).not.toContain("@Preview");
  });
});

describe("appendTextToComposerPrompt", () => {
  it("returns the snippet when the draft is empty", () => {
    expect(appendTextToComposerPrompt("", "link")).toBe("link");
    expect(appendTextToComposerPrompt("  \n", "link")).toBe("link");
  });

  it("separates from existing text with a blank line without altering it", () => {
    expect(appendTextToComposerPrompt("fix this", "link")).toBe("fix this\n\nlink");
    expect(appendTextToComposerPrompt("fix this\n", "link")).toBe("fix this\n\nlink");
    expect(appendTextToComposerPrompt("fix this\n\n", "link")).toBe("fix this\n\nlink");
  });

  it("leaves the draft untouched for an empty snippet", () => {
    expect(appendTextToComposerPrompt("keep", "  ")).toBe("keep");
  });
});

describe("joinWorkspacePath", () => {
  it("joins with the workspace separator", () => {
    expect(joinWorkspacePath("/work/", "app/A.kt")).toBe("/work/app/A.kt");
    expect(joinWorkspacePath("C:\\work", "app\\A.kt")).toBe("C:\\work\\app\\A.kt");
  });
});

describe("Android component annotation builders", () => {
  const decodePayload = Schema.decodeUnknownSync(PreviewAnnotationPayloadSchema);
  const decodeContextRecord = Schema.decodeUnknownSync(PreviewAnnotationContextRecord);

  it("builds a schema-valid live view annotation with chip label, source, and metadata", () => {
    const annotation = buildLiveViewAnnotation({
      node: button,
      breadcrumb: getNodeBreadcrumb(root, button.id),
      matches: [match],
      focusedActivity: "com.example/.MainActivity",
    });

    expect(() => decodePayload(annotation)).not.toThrow();
    expect(annotation.pageUrl).toContain("android://device/");
    expect(previewAnnotationContextLabel(annotation)).toBe("Button#submit · activity_main.xml:12");
    expect(annotation.elements).toHaveLength(1);
    expect(annotation.elements[0]?.element.source?.fileName).toBe(
      "app/src/main/res/layout/activity_main.xml",
    );
    expect(annotation.elements[0]?.element.source?.lineNumber).toBe(12);
    expect(annotation.elements[0]?.element.styles).toContain(
      "FrameLayout > LinearLayout > Button#submit",
    );

    const record = previewAnnotationContextRecord(annotation);
    expect(() => decodeContextRecord(record)).not.toThrow();
    expect(record.screenshotContextId).toBeUndefined();
  });

  it("links screenshot metadata when a cropped element screenshot is provided", () => {
    const file = new File(["png"], "submit-element.png", { type: "image/png" });
    const annotation = buildLiveViewAnnotation({
      node: button,
      breadcrumb: [],
      matches: [],
      screenshot: { file, dataUrl: "data:image/png;base64,AAAA", width: 232, height: 112 },
    });

    expect(() => decodePayload(annotation)).not.toThrow();
    expect(annotation.screenshot?.width).toBe(232);
    expect(annotation.screenshot?.height).toBe(112);
    const record = previewAnnotationContextRecord(annotation, {
      screenshotContextId: annotation.id,
    });
    expect(() => decodeContextRecord(record)).not.toThrow();
    expect(record.screenshotContextId).toBe(`image_${annotation.id}`);
  });

  it("builds a schema-valid XML layout node annotation", () => {
    const annotation = buildXmlNodeAnnotation({
      relativePath: "res/layout/main.xml",
      absolutePath: "/p/res/layout/main.xml",
      node: xmlChild,
      breadcrumb: getNodeBreadcrumb(xmlRoot, xmlChild.id),
    });

    expect(() => decodePayload(annotation)).not.toThrow();
    expect(annotation.pageUrl).toBe("android://layout/res/layout/main.xml");
    expect(previewAnnotationContextLabel(annotation)).toBe("MaterialButton#save · main.xml:20");
    expect(annotation.elements[0]?.element.source?.lineNumber).toBe(20);
    expect(annotation.elements[0]?.element.htmlPreview).toContain("@+id/save");
    expect(() => decodeContextRecord(previewAnnotationContextRecord(annotation))).not.toThrow();
  });

  it("builds a schema-valid Compose entry annotation", () => {
    const annotation = buildComposeEntryAnnotation({
      relativePath: "app/Home.kt",
      absolutePath: "/p/app/Home.kt",
      entry: {
        name: "HomeScreenPreview",
        isPreview: true,
        previewName: "Home",
        widthDp: 360,
        heightDp: 640,
        startLine: 30,
        endLine: 42,
        signature: "@Preview fun HomeScreenPreview()",
      },
    });

    expect(() => decodePayload(annotation)).not.toThrow();
    expect(annotation.pageUrl).toBe("android://compose/app/Home.kt");
    expect(previewAnnotationContextLabel(annotation)).toBe(
      "@Preview HomeScreenPreview · Home.kt:30",
    );
    expect(annotation.elements[0]?.element.source?.functionName).toBe("HomeScreenPreview");
    expect(() => decodeContextRecord(previewAnnotationContextRecord(annotation))).not.toThrow();
  });

  it("builds a schema-valid multi-element live view annotation", () => {
    const annotation = buildMultiLiveViewAnnotation({
      items: [
        { node: button, breadcrumb: getNodeBreadcrumb(root, button.id), matches: [match] },
        { node: label, breadcrumb: getNodeBreadcrumb(root, label.id), matches: [] },
      ],
      focusedActivity: "com.example/.MainActivity",
    });

    expect(() => decodePayload(annotation)).not.toThrow();
    expect(annotation.elements).toHaveLength(2);
    expect(annotation.elements[0]?.element.selector).toBe("#1 Button#submit");
    expect(annotation.elements[1]?.element.selector).toBe("#2 TextView");
    expect(annotation.comment).toContain("Button#submit");
    expect(annotation.comment).toContain("TextView");
    expect(() => decodeContextRecord(previewAnnotationContextRecord(annotation))).not.toThrow();
  });

  it("builds a schema-valid logcat crash annotation", () => {
    const annotation = buildLogcatCrashAnnotation({
      packageName: "com.example.app",
      crash: {
        summary: "java.lang.NullPointerException: Attempt to invoke virtual method",
        stackTrace:
          "FATAL EXCEPTION: main\njava.lang.NullPointerException\n\tat com.example.MainActivity.onCreate(MainActivity.kt:42)",
      },
    });

    expect(() => decodePayload(annotation)).not.toThrow();
    expect(annotation.pageUrl).toBe("android://logcat/com.example.app");
    expect(annotation.comment).toContain("Crash:");
    expect(annotation.elements[0]?.element.htmlPreview).toContain("MainActivity.kt:42");
    expect(() => decodeContextRecord(previewAnnotationContextRecord(annotation))).not.toThrow();
  });

  it("builds a schema-valid Gradle error annotation", () => {
    const annotation = buildGradleErrorAnnotation({
      task: ":app:installDebug",
      exitCode: 1,
      outputTail: "e: MainActivity.kt:12:5 Unresolved reference: foo",
    });

    expect(() => decodePayload(annotation)).not.toThrow();
    expect(annotation.pageUrl).toBe("android://gradle/%3Aapp%3AinstallDebug");
    expect(annotation.comment).toContain("Gradle failed");
    expect(annotation.elements[0]?.element.htmlPreview).toContain("Unresolved reference: foo");
    expect(() => decodeContextRecord(previewAnnotationContextRecord(annotation))).not.toThrow();
  });
});

describe("hitTestAndroidViewsAll", () => {
  it("returns all overlapping nodes ordered topmost painted view first", () => {
    const hits = hitTestAndroidViewsAll(root, 150, 220);
    expect(hits.map((node) => node.id)).toEqual(["0.0.1", "0.0", "0"]);
  });

  it("orders smaller overlapping decorative leaves ahead of larger ones", () => {
    const big = viewNode("a", "View", bounds(0, 0, 500, 500));
    const small = viewNode("b", "View", bounds(100, 100, 200, 200));
    const parent = viewNode("p", "FrameLayout", bounds(0, 0, 500, 500), {}, [big, small]);
    expect(hitTestAndroidViewsAll(parent, 150, 150).map((node) => node.id)).toEqual([
      "b",
      "a",
      "p",
    ]);
  });

  it("never clicks through a later-painted overlay sub-screen into a deeper hidden ViewPager", () => {
    // Mirrors Mestrict activity_main.xml: FrameLayout > [ViewPager#pager (deeper), LinearLayout#subScreen (on top)]
    const hiddenLeaf = viewNode("pager.deep.card", "View", bounds(30, 600, 1050, 840), {
      clickable: true,
    });
    const hiddenWrap3 = viewNode("pager.w3", "View", bounds(0, 0, 1080, 2000), {}, [hiddenLeaf]);
    const hiddenWrap2 = viewNode("pager.w2", "View", bounds(0, 0, 1080, 2000), {}, [hiddenWrap3]);
    const hiddenCompose = viewNode("pager.compose", "ComposeView", bounds(0, 0, 1080, 2000), {}, [
      hiddenWrap2,
    ]);
    const pager = viewNode(
      "pager",
      "ViewPager",
      bounds(0, 0, 1080, 2000),
      { shortId: "pager", resourceId: "com.mestrict.app:id/pager" },
      [hiddenCompose],
    );

    const visibleText = viewNode("sub.text", "TextView", bounds(60, 650, 900, 760), {
      text: "Locked by Strict mode",
    });
    const visibleBanner = viewNode(
      "sub.banner",
      "View",
      bounds(45, 620, 1035, 820),
      { clickable: true },
      [visibleText],
    );
    const subCompose = viewNode("sub.compose", "ComposeView", bounds(0, 0, 1080, 2000), {}, [
      visibleBanner,
    ]);
    const subScreen = viewNode(
      "sub",
      "LinearLayout",
      bounds(0, 0, 1080, 2000),
      { shortId: "subScreen", resourceId: "com.mestrict.app:id/subScreen" },
      [subCompose],
    );
    const frame = viewNode("root", "FrameLayout", bounds(0, 0, 1080, 2000), {}, [pager, subScreen]);

    // Clicking on the banner padding (outside visibleText, inside both visibleBanner and deeper hiddenLeaf)
    const hits = hitTestAndroidViewsAll(frame, 50, 630);
    expect(hits[0]?.id).toBe("sub.banner");
    expect(hits.findIndex((node) => node.id === "sub.banner")).toBeLessThan(
      hits.findIndex((node) => node.id === "pager.deep.card"),
    );

    // Clicking directly on the text hits visibleText first
    expect(hitTestAndroidView(frame, 100, 700)?.id).toBe("sub.text");
  });
});

describe("filterSystemUiTree", () => {
  const statusBar = viewNode("sys", "FrameLayout", bounds(0, 0, 1080, 80), {
    packageName: "com.android.systemui",
  });
  const appNode = viewNode("app", "FrameLayout", bounds(0, 80, 1080, 1920), {
    packageName: "com.example",
  });
  const mixedRoot = viewNode("r", "FrameLayout", bounds(0, 0, 1080, 1920), {}, [
    statusBar,
    appNode,
  ]);

  it("prunes com.android.systemui subtrees when inspecting a regular app", () => {
    const filtered = filterSystemUiTree(mixedRoot, "com.example");
    expect(filtered?.children.map((node) => node.id)).toEqual(["app"]);
  });

  it("keeps systemui nodes when com.android.systemui itself is focused", () => {
    const filtered = filterSystemUiTree(mixedRoot, "com.android.systemui");
    expect(filtered?.children.map((node) => node.id)).toEqual(["sys", "app"]);
  });
});

describe("extractResolveContext", () => {
  it("collects non-framework ancestor IDs closest-first and nearby sibling texts", () => {
    const target = viewNode("0.0.1", "Button", bounds(10, 10, 100, 50), {
      text: "Submit",
    });
    const sibling = viewNode("0.0.0", "TextView", bounds(10, 0, 100, 10), {
      text: "Sign in",
    });
    const card = viewNode(
      "0.0",
      "LinearLayout",
      bounds(0, 0, 200, 200),
      { shortId: "login_card", resourceId: "com.example:id/login_card" },
      [sibling, target],
    );
    const androidContent = viewNode(
      "0",
      "FrameLayout",
      bounds(0, 0, 400, 800),
      { shortId: "content", resourceId: "android:id/content" },
      [card],
    );

    const ctx = extractResolveContext(androidContent, target);
    expect(ctx.ancestorIds).toEqual(["login_card"]);
    expect(ctx.siblingTexts).toContain("Sign in");
    expect(ctx.siblingTexts).not.toContain("Submit");
    expect(ctx.inCompose).toBe(false);
  });

  it("extracts descendantTexts and inCompose for a Compose card without leaking hidden pager texts", () => {
    const title = viewNode("c.card.t1", "TextView", bounds(60, 100, 800, 160), {
      text: "Focus extras",
    });
    const sub = viewNode("c.card.t2", "TextView", bounds(60, 170, 900, 230), {
      text: "Configure emergency call and mid-session breaks.",
    });
    const card = viewNode("c.card", "View", bounds(40, 80, 1040, 260), { clickable: true }, [
      title,
      sub,
    ]);
    const otherHeader = viewNode("c.hdr", "TextView", bounds(40, 20, 400, 60), {
      text: "Focus timer",
    });
    const compose = viewNode(
      "c.host",
      "ComposeView",
      bounds(0, 0, 1080, 1920),
      { className: "androidx.compose.ui.platform.ComposeView" },
      [otherHeader, card],
    );
    const hiddenTabText = viewNode("hidden.t", "TextView", bounds(0, 0, 400, 60), {
      text: "Hidden Home Screen Text",
    });
    const screenRoot = viewNode("root", "FrameLayout", bounds(0, 0, 1080, 1920), {}, [
      hiddenTabText,
      compose,
    ]);

    const ctx = extractResolveContext(screenRoot, card);
    expect(ctx.inCompose).toBe(true);
    expect(ctx.descendantTexts).toEqual([
      "Focus extras",
      "Configure emergency call and mid-session breaks.",
    ]);
    expect(ctx.nearbyTexts).toEqual([]);
    expect(ctx.siblingTexts).toContain("Focus timer");
    expect(ctx.siblingTexts).not.toContain("Hidden Home Screen Text");

    // Also verify buildLiveViewAnnotation uses descendant text in chip label & child-text metadata
    const ann = buildLiveViewAnnotation({
      node: card,
      breadcrumb: getNodeBreadcrumb(screenRoot, card.id),
      matches: [],
    });
    expect(ann.comment).toBe('View "Focus extras"');
    expect(ann.elements[0]?.element.styles).toContain(
      'child-text: "Focus extras · Configure emergency call and mid-session breaks."',
    );
  });

  it("extracts nearbyTexts from the immediate row for a textless Compose Switch", () => {
    const rowLabel = viewNode("r.lbl", "TextView", bounds(40, 320, 600, 380), {
      text: "Strict mode",
    });
    const toggle = viewNode("r.sw", "View", bounds(820, 310, 960, 390), {
      clickable: true,
      checkable: true,
    });
    const row = viewNode("r", "View", bounds(20, 300, 1060, 420), {}, [rowLabel, toggle]);
    const compose = viewNode(
      "c",
      "ComposeView",
      bounds(0, 0, 1080, 1920),
      { className: "androidx.compose.ui.platform.ComposeView" },
      [row],
    );

    const ctx = extractResolveContext(compose, toggle);
    expect(ctx.inCompose).toBe(true);
    expect(ctx.descendantTexts).toEqual([]);
    expect(ctx.nearbyTexts).toEqual(["Strict mode"]);
  });
});

describe("resource and color resolution", () => {
  const resources = {
    strings: { app_name: "Demo App" },
    colors: { brand_primary: "#FF336699" },
    dimens: { spacing_md: "16dp" },
  };

  it("resolves @string, @color, and @dimen tokens with passthrough fallback", () => {
    expect(resolveAndroidResourceToken("@string/app_name", resources)).toBe("Demo App");
    expect(resolveAndroidResourceToken("@color/brand_primary", resources)).toBe("#FF336699");
    expect(resolveAndroidResourceToken("@dimen/spacing_md", resources)).toBe("16dp");
    expect(resolveAndroidResourceToken("@string/missing", resources)).toBe("@string/missing");
    expect(resolveAndroidResourceToken("Literal", resources)).toBe("Literal");
  });

  it("converts Android hex formats (#RGB, #ARGB, #RRGGBB, #AARRGGBB) to CSS", () => {
    expect(androidColorToCss("#abc")).toBe("#abc");
    expect(androidColorToCss("#8abc")).toBe("#abc8");
    expect(androidColorToCss("#112233")).toBe("#112233");
    expect(androidColorToCss("#80112233")).toBe("#11223380");
    expect(androidColorToCss("@color/unknown")).toBeUndefined();
  });
});
