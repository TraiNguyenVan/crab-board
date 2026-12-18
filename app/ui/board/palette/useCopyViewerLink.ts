import { useCallback } from "react";
import type { BootConfig } from "../../../../shared/api";
import { useToast } from "../../Toast";
import { useCreateInvite } from "../api";

/** Creates a viewer invite and copies its URL. Same clipboard-promise trick as the Share dialog (Safari). */
export function useCopyViewerLink(cfg: BootConfig) {
  const { toast } = useToast();
  const create = useCreateInvite(cfg);
  return useCallback(async () => {
    if (!cfg.canShare) {
      toast({ message: "Only editors and owners can share this board.", kind: "error" });
      return;
    }
    let failed = false;
    const url = create.mutateAsync("viewer").then((r) => r.url);
    url.catch((e: Error) => {
      failed = true;
      toast({ message: e.message || "Could not create a viewer link.", kind: "error" });
    });
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": url.then((t) => new Blob([t], { type: "text/plain" })) })]);
      } else {
        await navigator.clipboard.writeText(await url);
      }
      toast({ message: "Viewer link copied.", kind: "success" });
    } catch {
      if (failed) return;
      toast({ message: "Link created, but the browser blocked copying. Open Share to copy it." });
    }
  }, [cfg.canShare, create, toast]);
}
