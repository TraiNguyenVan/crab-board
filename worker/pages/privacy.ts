import { brand, head } from "./shared";

export function privacyPage(): string {
  return `${head("Privacy · Crab Board")}<body>
<header>${brand}</header>
<main>
<h1>Privacy</h1>
<p class="lede">Short version: this app stores only what it needs to show you a board and to decide who may edit it.</p>
<h2>What is stored</h2>
<p>When you sign in with Google, we receive your Google account id, email address, display name and profile picture. We store those, plus the boards you create, the boards you were invited to, and the role you hold on each (owner, editor, viewer).</p>
<h2>What is not stored</h2>
<p>No password, no access to Gmail, Drive, Calendar or any other Google service. Sign-in is a one-time identity check; the app receives only an id token that says "this is who they are".</p>
<h2>Who can see your boards</h2>
<p>Only accounts you or a co-editor explicitly add, plus anyone holding an invite link you generated. Roles are enforced on the server: a viewer's browser cannot write to a board even if the page is modified.</p>
<h2>Where it runs</h2>
<p>Board content and account records are stored in Cloudflare Durable Objects (Cloudflare, Inc.). Google's sign-in service is used only during sign-in.</p>
<h2>Removal</h2>
<p>Ask the person who invited you to remove your access, or contact <a href="mailto:traipupgmobile@gmail.com">traipupgmobile@gmail.com</a> to have your account record deleted.</p>
</main>
<footer><a href="/">Back to boards</a></footer></body></html>`;
}

