import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { LayoutTemplateIcon, SmartphoneIcon } from "lucide-react";
import { useState } from "react";
import type { DraftId } from "../../composerDraftStore";
import { AndroidLiveDevice } from "./AndroidLiveDevice";
import { AndroidProjectLayouts } from "./AndroidProjectLayouts";
import { Segmented } from "./AndroidInspectorParts";

export interface AndroidLayoutPanelProps {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number) => void;
  readonly onAttachFile?: ((readFile: () => Promise<File>) => Promise<void>) | undefined;
}

type PanelMode = "live" | "project";

/**
 * Android Layout Studio: a live ADB device inspector plus a project layout browser/editor.
 * Both modes stay mounted once opened so device state and selections survive tab switches.
 */
export function AndroidLayoutPanel(props: AndroidLayoutPanelProps) {
  const { environmentId, workspaceRoot, composerDraftTarget, visible, onOpenFile, onAttachFile } =
    props;
  const gt = useGT();
  const [mode, setMode] = useState<PanelMode>("live");
  const [projectOpened, setProjectOpened] = useState(false);

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground">
      <div className="flex items-center gap-2 border-b border-border px-2 py-1.5">
        <Segmented
          ariaLabel={gt`Android layout mode`}
          value={mode}
          onChange={(next) => {
            setMode(next);
            if (next === "project") setProjectOpened(true);
          }}
          options={[
            { value: "live", label: gt`Live Device`, icon: <SmartphoneIcon /> },
            { value: "project", label: gt`Project Layouts`, icon: <LayoutTemplateIcon /> },
          ]}
        />
      </div>
      <div className={mode === "live" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <AndroidLiveDevice
          environmentId={environmentId}
          workspaceRoot={workspaceRoot}
          composerDraftTarget={composerDraftTarget}
          visible={visible && mode === "live"}
          onOpenFile={onOpenFile}
          onAttachFile={onAttachFile}
        />
      </div>
      {projectOpened ? (
        <div className={mode === "project" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <AndroidProjectLayouts
            environmentId={environmentId}
            workspaceRoot={workspaceRoot}
            composerDraftTarget={composerDraftTarget}
            visible={visible && mode === "project"}
            onOpenFile={onOpenFile}
          />
        </div>
      ) : null}
    </div>
  );
}
