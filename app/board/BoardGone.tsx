import type { BoardGoneProps } from "../types";

/** Full-screen notice shown when the room says the board was deleted. */
export function BoardGone({ theme }: BoardGoneProps) {
  return (
    <div className="crab-gone" data-testid="board-gone" data-theme={theme} role="alert">
      <div className="crab-gone-card">
        <h1>This board is gone</h1>
        <p>It was deleted, or access was removed. There is nothing left to edit here.</p>
        <a className="crab-gone-link" href="/">
          Go to Crab Board
        </a>
      </div>
    </div>
  );
}
