import { env, reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  TEST_EDIT_KEY,
  TEST_VIEW_KEY,
  createBoard,
  fetchWorker,
  headerValues,
  invite,
  joinViaInvite,
  jsonRequest,
  makeBoardName,
  makeUser,
  rememberUser,
  sessionCookie,
} from "./helpers";

beforeEach(async () => {
  await reset();
});

function extractCfg(html: string): Record<string, unknown> {
  const match = html.match(/window\.__CFG = (\{.*?\});<\/script>/s);
  if (!match) throw new Error(`no __CFG in HTML: ${html.slice(0, 400)}`);
  return JSON.parse(match[1]) as Record<string, unknown>;
}

function extractHome(html: string): Record<string, unknown> {
  const match = html.match(/window\.__HOME = (\{.*?\});<\/script>/s);
  if (!match) throw new Error(`no __HOME in HTML: ${html.slice(0, 400)}`);
  return JSON.parse(match[1]) as Record<string, unknown>;
}

describe("server-rendered pages", () => {
  it("serves the privacy page with HTML headers", async () => {
    const res = await fetchWorker("/privacy");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("<title>Privacy · Crab Board</title>");
    expect(html).toContain("<h1>Privacy</h1>");
    expect(html).toContain("What is stored");
    expect(html).toContain("mailto:traipupgmobile@gmail.com");
    expect(html).toContain('href="/"');
  });

  it("serves the signed-out landing page on / and /index.html", async () => {
    for (const path of ["/", "/index.html"]) {
      const res = await fetchWorker(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const html = await res.text();
      expect(html).toContain("<title>Crab Board</title>");
      expect(html).toContain("Sign in to open a board");
      expect(html).toContain("accounts.google.com/gsi/client");
      expect(html).toContain(env.GOOGLE_CLIENT_ID);
      expect(html).toContain('id="gsi"');
      expect(html).toContain('id="who"');
      expect(html).not.toContain("Your boards");
      // look A: the sketch script is a stable built asset, loaded as a module
      expect(html).toContain('<script type="module" src="/assets/signin.js"></script>');
      expect(html).toContain("data-demo");
      expect(html).toContain("prefers-color-scheme:dark");
    }
  });

  it("shows a sign-in error on a protected board without key or session", async () => {
    const res = await fetchWorker("/?board=dsa");
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).toContain("Sign in to open a board");
    expect(html).toContain("Sign in with the Google account that was invited to this board.");
    expect(html).toContain("/?board=dsa");
    expect(html).not.toContain("window.__CFG");
  });

  it("serves the boards SPA shell with the user's boards for a signed-in visit to /", async () => {
    const owner = makeUser("landingowner");
    const viewer = makeUser("landingviewer");
    const cookie = await rememberUser(owner);
    const { name, title } = await createBoard(owner, { title: "Landing Board" });
    const { token } = await invite(owner, name, "viewer");
    const viewerCookie = await sessionCookie(viewer);
    await joinViaInvite(viewerCookie, token);

    const res = await fetchWorker("/?error=%3Cscript%3Ealert(1)%3C%2Fscript%3E", { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("<title>Your boards · Crab Board</title>");
    expect(html).toContain('<div id="root"></div>');
    expect(html).not.toContain("window.__CFG");
    // a hostile ?error= can never break out of the inline script
    expect(html).not.toContain("<script>alert(1)</script>");
    const home = extractHome(html);
    expect(home).toMatchObject({
      user: { email: owner.email, name: owner.name, picture: owner.picture },
      owned: 1,
      cap: 5,
      error: "<script>alert(1)</script>",
    });
    expect((home.boards as { name: string; title: string; role: string }[])).toEqual([
      expect.objectContaining({ name, title, role: "owner" }),
    ]);

    const viewerHome = extractHome(await (await fetchWorker("/", { headers: { Cookie: viewerCookie } })).text());
    expect((viewerHome.boards as { name: string; role: string }[]).map((b) => [b.name, b.role])).toEqual([[name, "viewer"]]);
    expect(viewerHome).toMatchObject({ owned: 0, error: null });
  });

  it("serves the boards shell at the board cap, and 429 with the message when auto-creating", async () => {
    const owner = makeUser("capowner");
    const cookie = await rememberUser(owner);
    for (let i = 0; i < 5; i++) {
      const res = await fetchWorker("/api/boards", jsonRequest("POST", { name: makeBoardName(`pcap${i}`) }, cookie));
      expect(res.status).toBe(200);
    }
    const landing = await fetchWorker("/", { headers: { Cookie: cookie } });
    expect(landing.status).toBe(200);
    expect(extractHome(await landing.text())).toMatchObject({ owned: 5, cap: 5 });

    const fresh = makeBoardName("overcap");
    const auto = await fetchWorker(`/?board=${fresh}`, { headers: { Cookie: cookie } });
    expect(auto.status).toBe(429);
    const autoHtml = await auto.text();
    expect(autoHtml).not.toContain("window.__CFG");
    const home = extractHome(autoHtml);
    expect(home.error).toBe("board limit reached");
    expect((home.boards as unknown[]).length).toBe(5);
  });

  it("serves the board shell with edit key config and sets the key cookie", async () => {
    const res = await fetchWorker(`/?board=dsa&k=${TEST_EDIT_KEY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(headerValues(res, "set-cookie")).toEqual([
      `board_key=${TEST_EDIT_KEY}; Path=/; SameSite=Lax; HttpOnly; Secure`,
    ]);
    const html = await res.text();
    expect(extractCfg(html)).toEqual({
      board: "dsa",
      view: false,
      key: TEST_EDIT_KEY,
      level: "edit",
      role: "editor",
      canShare: false,
      canManage: false,
      user: null,
    });
    expect(html).toContain("<title>Board - dsa</title>");
    expect(html).toContain('src="/app/main.tsx"');
    expect(html).toContain('<div id="root"></div>');
    expect(html).not.toContain('src="/crab-ui.js"');
  });

  it("serves the view key shell and the default board when no board is named", async () => {
    const view = await fetchWorker(`/?board=dsa&k=${TEST_VIEW_KEY}`);
    expect(view.status).toBe(200);
    const viewHtml = await view.text();
    expect(extractCfg(viewHtml)).toMatchObject({
      board: "dsa",
      view: true,
      key: TEST_VIEW_KEY,
      level: "view",
      role: "viewer",
      canShare: false,
      canManage: false,
      user: null,
    });
    expect(headerValues(view, "set-cookie")).toEqual([
      `board_key=${TEST_VIEW_KEY}; Path=/; SameSite=Lax; HttpOnly; Secure`,
    ]);

    const defaultBoard = await fetchWorker(`/?k=${TEST_EDIT_KEY}`);
    expect(defaultBoard.status).toBe(200);
    expect(extractCfg(await defaultBoard.text())).toMatchObject({
      board: "board",
      view: false,
      level: "edit",
    });
  });

  it("serves owner, editor and viewer board shells with matching config", async () => {
    const owner = makeUser("shellowner");
    const editor = makeUser("shelleditor");
    const viewer = makeUser("shellviewer");
    const ownerCookie = await rememberUser(owner);
    const { name } = await createBoard(owner, { title: "Shell Board" });

    const ownerRes = await fetchWorker(`/?board=${name}`, { headers: { Cookie: ownerCookie } });
    expect(ownerRes.status).toBe(200);
    expect(headerValues(ownerRes, "set-cookie")).toEqual([]);
    const ownerCfg = extractCfg(await ownerRes.text());
    expect(ownerCfg).toEqual({
      board: name,
      view: false,
      key: "",
      level: "edit",
      role: "owner",
      canShare: true,
      canManage: true,
      user: { email: owner.email, name: owner.name, picture: owner.picture },
    });

    const { token: editorToken } = await invite(owner, name, "editor");
    const editorCookie = await sessionCookie(editor);
    await joinViaInvite(editorCookie, editorToken);
    const editorRes = await fetchWorker(`/?board=${name}`, { headers: { Cookie: editorCookie } });
    expect(editorRes.status).toBe(200);
    expect(extractCfg(await editorRes.text())).toMatchObject({
      board: name,
      view: false,
      level: "edit",
      role: "editor",
      canShare: true,
      canManage: false,
      user: { email: editor.email },
    });

    const { token: viewerToken } = await invite(owner, name, "viewer");
    const viewerCookie = await sessionCookie(viewer);
    await joinViaInvite(viewerCookie, viewerToken);
    const viewerRes = await fetchWorker(`/?board=${name}`, { headers: { Cookie: viewerCookie } });
    expect(viewerRes.status).toBe(200);
    expect(extractCfg(await viewerRes.text())).toMatchObject({
      board: name,
      view: true,
      level: "view",
      role: "viewer",
      canShare: false,
      canManage: false,
      user: { email: viewer.email },
    });
  });

  it("lets a key open a board even for a signed-in non-member, with key-only capabilities", async () => {
    const outsider = makeUser("keyshelloutsider");
    const cookie = await sessionCookie(outsider);
    const name = makeBoardName();
    const res = await fetchWorker(`/?board=${name}&k=${TEST_EDIT_KEY}`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const cfg = extractCfg(await res.text());
    expect(cfg).toMatchObject({
      board: name,
      view: false,
      key: TEST_EDIT_KEY,
      level: "edit",
      role: "editor",
      canShare: false,
      canManage: false,
      user: { email: outsider.email },
    });
    expect(headerValues(res, "set-cookie")).toEqual([
      `board_key=${TEST_EDIT_KEY}; Path=/; SameSite=Lax; HttpOnly; Secure`,
    ]);
  });

  it("auto-creates a fresh board for the first signed-in visitor", async () => {
    const owner = makeUser("autocreate");
    const cookie = await rememberUser(owner);
    const name = `Auto_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const res = await fetchWorker(`/?board=${name}`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const cfg = extractCfg(await res.text());
    expect(cfg).toMatchObject({
      board: name.toLowerCase(),
      view: false,
      level: "edit",
      role: "owner",
      canShare: true,
      canManage: true,
    });

    const meta = await fetchWorker(`/api/board/meta?board=${name.toLowerCase()}`, { headers: { Cookie: cookie } });
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({
      board: name.toLowerCase(),
      title: name.toLowerCase(),
      owner: owner.email,
      role: "owner",
      level: "edit",
      members: [{ email: owner.email, role: "owner", name: owner.name, picture: owner.picture }],
    });
  });

  it("shows the no-access page to a signed-in non-member of an existing board", async () => {
    const owner = makeUser("noaccessowner");
    const outsider = makeUser("noaccessoutsider");
    const { name } = await createBoard(owner);
    const cookie = await rememberUser(outsider);
    const res = await fetchWorker(`/?board=${name}`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await res.text();
    expect(html).toContain("You don't have access to “" + name + "”");
    expect(html).toContain(`You are signed in as ${outsider.email}`);
    expect(html).toContain('id="signout"');
    expect(html).not.toContain("window.__CFG");
  });


});
