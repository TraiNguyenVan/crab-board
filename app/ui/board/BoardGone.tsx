import type { BoardGoneProps } from "../../types";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { ThemeContext } from "../theme";

/**
 * Full-screen notice for a deleted board or removed access. A modal that cannot be
 * dismissed: focus stays on "Your boards". `onDismiss` exists for the dev gallery only.
 */
export function BoardGone({ theme, onDismiss }: BoardGoneProps & { onDismiss?: () => void }) {
  return (
    <ThemeContext.Provider value={theme}>
      <Dialog
        open
        onOpenChange={(o) => !o && onDismiss?.()}
        title="This board is gone"
        description="It was deleted, or your access to it was removed."
        dismissible={!!onDismiss}
        role="alertdialog"
        size="sm"
      >
        <div className="flex items-center gap-3 pt-4">
          <span className="inline-flex size-10 flex-none items-center justify-center rounded-full bg-surface-low text-muted">
            <Icon name="boards" size={20} />
          </span>
          <p className="m-0 flex-1 text-[13px] text-muted">Your other boards are still there.</p>
          <Button variant="primary" icon="boards" href="/">
            Your boards
          </Button>
        </div>
      </Dialog>
    </ThemeContext.Provider>
  );
}
