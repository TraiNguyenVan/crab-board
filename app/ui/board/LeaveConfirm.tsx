import type { BootConfig } from "../../../shared/api";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { useLeaveBoard } from "./api";

/** Body of the "leave this board" confirmation (replaces window.confirm). */
export function LeavePanel({ cfg, onCancel }: { cfg: BootConfig; onCancel: () => void }) {
  const leave = useLeaveBoard(cfg);
  return (
    <div className="pt-3">
      <p className="m-0 text-[13px] text-muted">You will lose access until someone invites you again. Your boards list will no longer show it.</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="danger" icon="logout" loading={leave.isPending} onClick={() => leave.mutate()}>
          Leave board
        </Button>
      </div>
    </div>
  );
}

export function LeaveDialog({ cfg, open, onOpenChange }: { cfg: BootConfig; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Leave this board?" size="sm">
      <LeavePanel cfg={cfg} onCancel={() => onOpenChange(false)} />
    </Dialog>
  );
}
