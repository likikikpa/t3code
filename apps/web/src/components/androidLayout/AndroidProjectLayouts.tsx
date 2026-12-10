import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  LayoutTemplateIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import {
  copyWithToast,
  insertComponentLinkIntoComposer,
  shortPath,
  toastAdded,
  toastFailed,
  type ComposerDraftTarget,
} from "./androidLayoutActions";
import {
  fetchAndroidWorkspace,
  fetchAndroidXmlLayout,
  saveAndroidXmlAttribute,
  type AndroidComposeFile,
  type AndroidWorkspaceLayouts,
  type AndroidXmlLayoutFile,
  type ComposeEntry,
  type XmlLayoutDocument,
  type XmlLayoutNode,
} from "./androidLayoutApi";
import {
  buildComposeEntryAnnotation,
  buildXmlNodeAnnotation,
  findNodeById,
  formatComposeEntryAiLink,
  formatXmlNodeAiLink,
  getNodeBreadcrumb,
  joinWorkspacePath,
} from "./androidLayout.logic";
import { AndroidComponentTree } from "./AndroidComponentTree";
import { AndroidContextMenu, type AndroidContextMenuItem } from "./AndroidContextMenu";
import { EmptyNotice, SectionCard, Segmented } from "./AndroidInspectorParts";
import { AndroidXmlBlueprint } from "./AndroidXmlBlueprint";

export interface AndroidProjectLayoutsProps {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly composerDraftTarget: ComposerDraftTarget;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number) => void;
}

type Selection =
  | { readonly kind: "xml"; readonly path: string }
  | { readonly kind: "compose"; readonly path: string };

interface MenuState {
  readonly x: number;
  readonly y: number;
  readonly items: ReadonlyArray<AndroidContextMenuItem>;
}

const ATTRIBUTE_SUGGESTIONS: ReadonlyArray<string> = [
  "android:text",
  "android:hint",
  "android:padding",
  "android:layout_margin",
  "android:visibility",
  "android:layout_width",
  "android:layout_height",
  "android:textSize",
  "android:textColor",
  "android:background",
  "android:gravity",
  "android:orientation",
  "android:contentDescription",
  "android:src",
];

function xmlNodeLabel(node: XmlLayoutNode) {
  return {
    primary: node.shortTag,
    secondary: node.viewId ? `#${node.viewId.replace(/^@\+?id\//, "")}` : node.text || undefined,
  };
}

function xmlNodeSearchText(node: XmlLayoutNode): string {
  return `${node.tag} ${node.viewId} ${node.text} ${Object.values(node.attributes).join(" ")}`;
}

function matchesQuery(query: string, ...values: ReadonlyArray<string>): boolean {
  if (query.length === 0) return true;
  return values.some((value) => value.toLowerCase().includes(query));
}
function XmlAttributeEditor(props: {
  readonly node: XmlLayoutNode;
  readonly saving: boolean;
  readonly onSave: (name: string, value: string | null) => Promise<boolean>;
}) {
  const gt = useGT();
  const { node, saving, onSave } = props;
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const entries = Object.entries(node.attributes);

  const clearDraft = (name: string) => {
    setDrafts((previous) => {
      const next = { ...previous };
      delete next[name];
      return next;
    });
  };

  const commit = async (name: string, value: string | null) => {
    const saved = await onSave(name, value);
    if (saved) clearDraft(name);
  };

  const trimmedName = newName.trim();
  const canAdd = trimmedName.length > 0 && !saving;

  return (
    <div className="flex flex-col gap-2">
      <p className="text-2xs text-muted-foreground">
        <span className="font-mono">{`<${node.shortTag}>`}</span> ·{" "}
        {gt`lines ${{ start: node.startLine }}–${{ end: node.endLine }}`}
      </p>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No attributes on this element.</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {entries.map(([name, value]) => {
            const draft = drafts[name];
            const dirty = draft !== undefined && draft !== value;
            return (
              <li key={name} className="flex flex-col gap-0.5">
                <label
                  className="truncate font-mono text-3xs text-muted-foreground"
                  htmlFor={`attr-${node.id}-${name}`}
                >
                  {name}
                </label>
                <div className="flex items-center gap-1">
                  <Input
                    id={`attr-${node.id}-${name}`}
                    size="compact"
                    font="mono"
                    value={draft ?? value}
                    disabled={saving}
                    onChange={(event) =>
                      setDrafts((previous) => ({ ...previous, [name]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && dirty) void commit(name, draft);
                      if (event.key === "Escape") clearDraft(name);
                    }}
                  />
                  {dirty ? (
                    <Button size="xs" disabled={saving} onClick={() => void commit(name, draft)}>
                      <T>Save</T>
                    </Button>
                  ) : null}
                  <Button
                    size="icon-xs"
                    variant="ghost-destructive"
                    aria-label={gt`Remove ${{ name }}`}
                    disabled={saving}
                    onClick={() => void commit(name, null)}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <form
        className="flex flex-col gap-1 border-t border-border pt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canAdd) return;
          void onSave(trimmedName, newValue).then((saved) => {
            if (saved) {
              setNewName("");
              setNewValue("");
            }
          });
        }}
      >
        <span className="text-2xs font-semibold text-muted-foreground uppercase">
          <T>Add attribute</T>
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Input
            size="compact"
            font="mono"
            className="min-w-[8rem] flex-[3]"
            placeholder="android:text"
            aria-label={gt`New attribute name`}
            list={`android-attr-suggestions-${node.id}`}
            value={newName}
            disabled={saving}
            onChange={(event) => setNewName(event.target.value)}
          />
          <Input
            size="compact"
            font="mono"
            className="min-w-[6rem] flex-[2]"
            placeholder={gt`value`}
            aria-label={gt`New attribute value`}
            value={newValue}
            disabled={saving}
            onChange={(event) => setNewValue(event.target.value)}
          />
          <Button type="submit" size="xs" variant="outline" disabled={!canAdd}>
            {saving ? <Spinner /> : <PlusIcon />}
            <T>Add</T>
          </Button>
        </div>
        <datalist id={`android-attr-suggestions-${node.id}`}>
          {ATTRIBUTE_SUGGESTIONS.filter((name) => !(name in node.attributes)).map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </form>
    </div>
  );
}
export function AndroidProjectLayouts(props: AndroidProjectLayoutsProps) {
  const { environmentId, workspaceRoot, composerDraftTarget, visible, onOpenFile } = props;
  const gt = useGT();

  const [workspace, setWorkspace] = useState<AndroidWorkspaceLayouts | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [doc, setDoc] = useState<XmlLayoutDocument | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [blueprintDevice, setBlueprintDevice] = useState<"phone" | "tablet">("phone");

  const loadedRootRef = useRef<string | null>(null);

  const loadWorkspace = async (cwd: string) => {
    setWorkspaceLoading(true);
    const result = await fetchAndroidWorkspace(environmentId, cwd);
    setWorkspaceLoading(false);
    if (result.ok) {
      setWorkspace(result.data);
      setError(null);
    } else {
      setError(result.error);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scans the workspace when the tab first becomes visible for a root.
  useEffect(() => {
    if (!visible || !workspaceRoot || loadedRootRef.current === workspaceRoot) return;
    loadedRootRef.current = workspaceRoot;
    void loadWorkspace(workspaceRoot);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the loader closes over stable ids and must not re-run on identity changes.
  }, [visible, workspaceRoot]);

  const openXml = async (file: AndroidXmlLayoutFile) => {
    if (!workspaceRoot) return;
    setSelection({ kind: "xml", path: file.relativePath });
    setDoc(null);
    setSelectedId(null);
    setHoveredId(null);
    setDocLoading(true);
    const result = await fetchAndroidXmlLayout(environmentId, workspaceRoot, file.relativePath);
    setDocLoading(false);
    if (result.ok) {
      setDoc(result.data);
      setSelectedId(result.data.root?.id ?? null);
      setError(null);
    } else {
      setError(result.error);
    }
  };

  const reloadDoc = async () => {
    if (!workspaceRoot || selection?.kind !== "xml") return;
    setDocLoading(true);
    const result = await fetchAndroidXmlLayout(environmentId, workspaceRoot, selection.path);
    setDocLoading(false);
    if (result.ok) setDoc(result.data);
    else setError(result.error);
  };

  const saveAttribute = async (
    node: XmlLayoutNode,
    name: string,
    value: string | null,
  ): Promise<boolean> => {
    if (!workspaceRoot || doc === null) return false;
    setSaving(true);
    const result = await saveAndroidXmlAttribute(environmentId, {
      cwd: workspaceRoot,
      path: doc.relativePath,
      startLine: node.startLine,
      endLine: node.endLine,
      name,
      value,
    });
    setSaving(false);
    if (!result.ok) {
      toastFailed(gt`Could not save attribute`, result.error);
      return false;
    }
    setDoc(result.data);
    toastAdded(value === null ? gt`Removed ${{ name }}` : gt`Saved ${{ name }}`);
    return true;
  };

  const goBack = () => {
    setSelection(null);
    setDoc(null);
    setSelectedId(null);
    setHoveredId(null);
    setMenu(null);
  };

  const openXmlMenu = (node: XmlLayoutNode, event: MouseEvent) => {
    if (doc === null) return;
    setSelectedId(node.id);
    const breadcrumb = getNodeBreadcrumb(doc.root, node.id);
    const link = () =>
      formatXmlNodeAiLink({
        relativePath: doc.relativePath,
        absolutePath: doc.absolutePath,
        node,
        breadcrumb,
      });
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          key: "link",
          label: gt`Add link to AI prompt`,
          icon: <MessageSquarePlusIcon />,
          onSelect: () => {
            void insertComponentLinkIntoComposer(
              composerDraftTarget,
              buildXmlNodeAnnotation({
                relativePath: doc.relativePath,
                absolutePath: doc.absolutePath,
                node,
                breadcrumb,
              }),
            ).then(() => toastAdded(gt`Link added to prompt`));
          },
        },
        {
          key: "open",
          label: gt`Open in File Editor at line`,
          icon: <FileCodeIcon />,
          hint: `L${node.startLine}`,
          onSelect: () => onOpenFile(doc.relativePath, node.startLine),
        },
        {
          key: "copy",
          label: gt`Copy code link`,
          icon: <CopyIcon />,
          onSelect: () =>
            void copyWithToast(link(), gt`Code link copied`, gt`Could not copy to clipboard`),
        },
      ],
    });
  };

  const openComposeMenu = (file: AndroidComposeFile, entry: ComposeEntry, event: MouseEvent) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: composeActions(file, entry),
    });
  };

  const composeAbsolutePath = (file: AndroidComposeFile) =>
    workspaceRoot ? joinWorkspacePath(workspaceRoot, file.relativePath) : file.relativePath;

  const composeLink = (file: AndroidComposeFile, entry: ComposeEntry) =>
    formatComposeEntryAiLink({
      relativePath: file.relativePath,
      absolutePath: composeAbsolutePath(file),
      entry,
    });

  const addComposeLinkToPrompt = (file: AndroidComposeFile, entry: ComposeEntry) => {
    void insertComponentLinkIntoComposer(
      composerDraftTarget,
      buildComposeEntryAnnotation({
        relativePath: file.relativePath,
        absolutePath: composeAbsolutePath(file),
        entry,
      }),
    ).then(() => toastAdded(gt`Link added to prompt`));
  };

  const composeActions = (
    file: AndroidComposeFile,
    entry: ComposeEntry,
  ): ReadonlyArray<AndroidContextMenuItem> => [
    {
      key: "link",
      label: gt`Add link to AI prompt`,
      icon: <MessageSquarePlusIcon />,
      onSelect: () => addComposeLinkToPrompt(file, entry),
    },
    {
      key: "open",
      label: gt`Open in File Editor`,
      icon: <FileCodeIcon />,
      hint: `L${entry.startLine}`,
      onSelect: () => onOpenFile(file.relativePath, entry.startLine),
    },
    {
      key: "copy",
      label: gt`Copy code link`,
      icon: <CopyIcon />,
      onSelect: () =>
        void copyWithToast(
          composeLink(file, entry),
          gt`Code link copied`,
          gt`Could not copy to clipboard`,
        ),
    },
  ];

  if (!workspaceRoot) {
    return (
      <EmptyNotice
        icon={<LayoutTemplateIcon />}
        title={gt`No project open`}
        description={gt`Open a thread inside an Android project to browse its layouts.`}
      />
    );
  }

  const menuElement =
    menu !== null ? (
      <AndroidContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
    ) : null;

  const errorBanner = error ? (
    <p className="border-b border-destructive/30 bg-destructive/8 px-3 py-1.5 text-xs text-destructive">
      {error}
    </p>
  ) : null;

  // XML layout editor view
  if (selection?.kind === "xml") {
    const selectedNode = selectedId !== null ? findNodeById(doc?.root ?? null, selectedId) : null;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
          <Button size="icon-xs" variant="ghost" aria-label={gt`Back to layouts`} onClick={goBack}>
            <ArrowLeftIcon />
          </Button>
          <span className="min-w-0 flex-1 truncate font-mono text-xs" aria-label={gt`Layout path`}>
            {selection.path}
          </span>
          <Segmented
            ariaLabel={gt`Blueprint device width`}
            value={blueprintDevice}
            onChange={setBlueprintDevice}
            options={[
              { value: "phone", label: gt`Phone` },
              { value: "tablet", label: gt`Tablet` },
            ]}
          />
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Reload layout`}
            disabled={docLoading}
            onClick={() => void reloadDoc()}
          >
            {docLoading ? <Spinner /> : <RefreshCwIcon />}
          </Button>
          <Button size="xs" variant="outline" onClick={() => onOpenFile(selection.path)}>
            <ExternalLinkIcon />
            <T>Open</T>
          </Button>
        </div>
        {errorBanner}
        {doc === null ? (
          <div className="flex flex-1 items-center justify-center py-10 text-xs text-muted-foreground">
            {docLoading ? (
              <span className="flex items-center gap-1.5">
                <Spinner size="sm" /> <T>Parsing layout…</T>
              </span>
            ) : (
              gt`Layout could not be loaded`
            )}
          </div>
        ) : (
          <div className="@container min-h-0 flex-1 overflow-y-auto">
            <div className="grid gap-3 p-3 @2xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] @2xl:items-start">
              <div className="min-w-0 @2xl:sticky @2xl:top-3">
                <AndroidXmlBlueprint
                  root={doc.root}
                  resources={doc.resources}
                  frameWidthDp={blueprintDevice === "tablet" ? 600 : 360}
                  selectedId={selectedId}
                  hoveredId={hoveredId}
                  onSelect={(node) => setSelectedId(node.id)}
                  onHover={setHoveredId}
                  onContextMenu={openXmlMenu}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <SectionCard title={gt`Component Tree`} collapsible defaultOpen>
                  <AndroidComponentTree
                    className="h-56"
                    root={doc.root}
                    selectedId={selectedId}
                    hoveredId={hoveredId}
                    getLabel={xmlNodeLabel}
                    getSearchText={xmlNodeSearchText}
                    onSelect={(node) => setSelectedId(node.id)}
                    onHover={setHoveredId}
                    onContextMenu={openXmlMenu}
                    emptyLabel={gt`This layout has no parsed root element`}
                  />
                </SectionCard>
                <SectionCard
                  title={gt`Attributes`}
                  trailing={
                    selectedNode !== null ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Open selected element in file editor`}
                        onClick={() => onOpenFile(doc.relativePath, selectedNode.startLine)}
                      >
                        <FileCodeIcon />
                      </Button>
                    ) : null
                  }
                >
                  {selectedNode === null ? (
                    <p className="text-xs text-muted-foreground">
                      <T>Select an element to edit its attributes. Right-click for AI actions.</T>
                    </p>
                  ) : (
                    <XmlAttributeEditor
                      key={selectedNode.id}
                      node={selectedNode}
                      saving={saving}
                      onSave={(name, value) => saveAttribute(selectedNode, name, value)}
                    />
                  )}
                </SectionCard>
              </div>
            </div>
          </div>
        )}
        {menuElement}
      </div>
    );
  }

  // Compose file view
  if (selection?.kind === "compose") {
    const file = workspace?.composeFiles.find(
      (candidate) => candidate.relativePath === selection.path,
    );
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
          <Button size="icon-xs" variant="ghost" aria-label={gt`Back to layouts`} onClick={goBack}>
            <ArrowLeftIcon />
          </Button>
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{selection.path}</span>
          <Button size="xs" variant="outline" onClick={() => onOpenFile(selection.path)}>
            <ExternalLinkIcon />
            <T>Open</T>
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {file === undefined || file.entries.length === 0 ? (
            <EmptyNotice
              icon={<FileCodeIcon />}
              title={gt`No composables found`}
              description={gt`This file has no @Composable or @Preview functions.`}
            />
          ) : (
            <ul className="flex flex-col gap-2">
              {file.entries.map((entry) => (
                <li
                  key={`${entry.name}:${entry.startLine}`}
                  className="rounded-lg border border-border bg-card p-2"
                  onContextMenu={(event) => openComposeMenu(file, entry, event)}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="min-w-0 truncate text-xs font-semibold">{entry.name}</span>
                    <Badge size="sm" variant={entry.isPreview ? "info" : "outline"}>
                      {entry.isPreview ? "@Preview" : "@Composable"}
                    </Badge>
                    {entry.previewName ? (
                      <span className="truncate text-2xs text-muted-foreground">
                        “{entry.previewName}”
                      </span>
                    ) : null}
                    {entry.widthDp !== null && entry.heightDp !== null ? (
                      <Badge size="sm" variant="outline">
                        {entry.widthDp}×{entry.heightDp}dp
                      </Badge>
                    ) : null}
                    <span className="ml-auto font-mono text-3xs text-muted-foreground">
                      L{entry.startLine}–{entry.endLine}
                    </span>
                  </div>
                  {entry.signature ? (
                    <p className="mt-1 truncate font-mono text-2xs text-muted-foreground">
                      {entry.signature}
                    </p>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => addComposeLinkToPrompt(file, entry)}
                    >
                      <MessageSquarePlusIcon />
                      <T>Add link to AI prompt</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onOpenFile(file.relativePath, entry.startLine)}
                    >
                      <FileCodeIcon />
                      <T>Open in File Editor</T>
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        {menuElement}
      </div>
    );
  }

  // File list view
  const normalizedQuery = query.trim().toLowerCase();
  const xmlLayouts = (workspace?.xmlLayouts ?? []).filter((file) =>
    matchesQuery(normalizedQuery, file.name, file.relativePath, file.folder),
  );
  const composeFiles = (workspace?.composeFiles ?? []).filter(
    (file) =>
      matchesQuery(normalizedQuery, file.name, file.relativePath) ||
      file.entries.some((entry) => matchesQuery(normalizedQuery, entry.name)),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
        <div className="relative min-w-0 flex-1">
          {" "}
          <Input
            type="search"
            size="compact"
            placeholder={gt`Filter layouts and composables…`}
            aria-label={gt`Filter layouts`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button
          size="icon-xs"
          variant="outline"
          aria-label={gt`Rescan project layouts`}
          disabled={workspaceLoading}
          onClick={() => void loadWorkspace(workspaceRoot)}
        >
          {workspaceLoading ? <Spinner /> : <RefreshCwIcon />}
        </Button>
      </div>
      {errorBanner}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {workspace === null ? (
          <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
            {workspaceLoading ? (
              <span className="flex items-center gap-1.5">
                <Spinner size="sm" /> <T>Scanning project…</T>
              </span>
            ) : (
              gt`Nothing scanned yet`
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {!workspace.isAndroidProject ? (
              <p className="rounded-md border border-warning/30 bg-warning/8 px-2 py-1.5 text-xs text-warning-foreground">
                <T>This workspace does not look like an Android project.</T>
              </p>
            ) : null}
            <SectionCard title={gt`XML layouts (${{ count: xmlLayouts.length }})`} collapsible>
              {xmlLayouts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No layout files found.</T>
                </p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {xmlLayouts.map((file) => (
                    <li key={file.relativePath}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                        onClick={() => void openXml(file)}
                      >
                        <LayoutTemplateIcon className="size-3.5 shrink-0 text-info" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{file.name}</span>
                          <span className="block truncate font-mono text-3xs text-muted-foreground">
                            {shortPath(file.relativePath, 4)}
                          </span>
                        </span>
                        <Badge size="sm" variant="outline">
                          {file.folder}
                        </Badge>
                        <span className="shrink-0 text-3xs text-muted-foreground">
                          {file.lineCount} lines
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
            <SectionCard title={gt`Compose files (${{ count: composeFiles.length }})`} collapsible>
              {composeFiles.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No Compose files found.</T>
                </p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {composeFiles.map((file) => {
                    const previews = file.entries.filter((entry) => entry.isPreview).length;
                    return (
                      <li key={file.relativePath}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                          onClick={() => setSelection({ kind: "compose", path: file.relativePath })}
                        >
                          <FileCodeIcon className="size-3.5 shrink-0 text-success" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium">{file.name}</span>
                            <span className="block truncate font-mono text-3xs text-muted-foreground">
                              {shortPath(file.relativePath, 4)}
                            </span>
                          </span>
                          {previews > 0 ? (
                            <Badge size="sm" variant="info">
                              {previews} preview{previews === 1 ? "" : "s"}
                            </Badge>
                          ) : null}
                          <span className="shrink-0 text-3xs text-muted-foreground">
                            {file.entries.length} fn
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </SectionCard>
          </div>
        )}
      </div>
    </div>
  );
}
