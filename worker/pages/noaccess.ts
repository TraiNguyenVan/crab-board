import type { SessionPayload } from "../types";
import { LOGOUT_JS, brand, esc, head, whoChip } from "./shared";

export function noAccessPage({
  user,
  board,
}: {
  user: SessionPayload | null;
  board: string;
  clientId?: string;
}): string {
  return `${head("No access · Crab Board")}<body>
<header>${brand}${whoChip(user, false)}</header>
<main>
<h1>You don't have access to “${esc(board)}”</h1>
<p class="lede">${user ? `You are signed in as ${esc(user.email)}, but that account is not on this board.` : "This board is private."}</p>
<p>Ask the owner to invite you, or open the invite link they sent. If they sent you a link with a key in it, that key still works on its own.</p>
<div class="row"><a class="btn" href="/">Your boards</a><button class="btn ghost" id="signout" type="button">Sign out</button></div>
</main>
<footer><a href="/privacy">Privacy</a></footer>${LOGOUT_JS}</body></html>`;
}

