/**
 * Actions that run a moment later so the user can still take them back (Undo leave).
 * `cancel` stops one that has not run. `flush` runs everything pending now; the page
 * calls it on `pagehide` so closing the tab never silently drops a leave the user
 * already saw happen.
 */
export class DelayedActions {
  private pending = new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => void | Promise<void> }>();

  constructor(readonly delayMs: number) {}

  schedule(key: string, run: () => void | Promise<void>): void {
    this.cancel(key);
    const timer = setTimeout(() => {
      this.pending.delete(key);
      void run();
    }, this.delayMs);
    this.pending.set(key, { timer, run });
  }

  setPaused(key: string, paused: boolean): void {
    const item = this.pending.get(key);
    if (!item) return;
    if (paused) clearTimeout(item.timer);
    else this.schedule(key, item.run);
  }

  has(key: string): boolean {
    return this.pending.has(key);
  }

  /** true if it was still waiting (so it will never run). */
  cancel(key: string): boolean {
    const item = this.pending.get(key);
    if (!item) return false;
    clearTimeout(item.timer);
    this.pending.delete(key);
    return true;
  }

  flush(): void {
    const items = [...this.pending.values()];
    this.pending.clear();
    for (const { timer, run } of items) {
      clearTimeout(timer);
      void run();
    }
  }
}
