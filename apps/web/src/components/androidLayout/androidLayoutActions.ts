import type { ScopedThreadRef } from "@t3tools/contracts";
import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";
import { toastManager } from "../ui/toast";
import { appendTextToComposerPrompt } from "./androidLayout.logic";

export type ComposerDraftTarget = ScopedThreadRef | DraftId;

export function insertIntoComposerPrompt(target: ComposerDraftTarget, text: string): void {
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(target)?.prompt ?? "";
  store.setPrompt(target, appendTextToComposerPrompt(current, text));
}

export function toastAdded(title: string, description?: string): void {
  toastManager.add({ type: "success", title, ...(description ? { description } : {}) });
}

export function toastFailed(title: string, description?: string): void {
  toastManager.add({ type: "warning", title, ...(description ? { description } : {}) });
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard) return false;
  return navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  );
}

export async function copyWithToast(
  text: string,
  successTitle: string,
  failureTitle: string,
): Promise<void> {
  const copied = await copyTextToClipboard(text);
  if (copied) {
    toastAdded(successTitle);
  } else {
    toastFailed(failureTitle);
  }
}

/** Tailwind-friendly truncation helper for long source paths in tight panels. */
export function shortPath(path: string, keep = 3): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length <= keep ? path : `…/${parts.slice(-keep).join("/")}`;
}
