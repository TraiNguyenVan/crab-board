import { describe, expect, it } from "vitest";
import {
  BOOT_CONFIG_MARKER,
  bootConfigScript,
  injectBootConfig,
  serializeBootConfig,
  spaShell,
} from "../../worker/pages/spa-shell";
import type { BootConfig } from "../../shared/api";

const cfg: BootConfig = {
  board: "dsa",
  view: false,
  key: "edit-key",
  level: "edit",
  role: "editor",
  canShare: true,
  canManage: false,
  user: { email: "a@example.com", name: "Ada", picture: "" },
};

describe("spa shell config injection", () => {
  it("injects a plain JSON boot config at the marker", () => {
    const html = `<!doctype html><html><head>${BOOT_CONFIG_MARKER}</head><body><div id="root"></div></body></html>`;
    const out = injectBootConfig(html, cfg);
    expect(out).not.toContain(BOOT_CONFIG_MARKER);
    expect(out).toContain(`window.__CFG = ${JSON.stringify(cfg)};`);
    expect(out.indexOf("window.__CFG")).toBeLessThan(out.indexOf("</head>"));
  });

  it("escapes </script>, comments, ampersands and line separators", () => {
    const evil = {
      ...cfg,
      board: "x</script><script>alert(1)</script>",
      user: { email: "e@x", name: "<!-- evil & \u2028\u2029 -->", picture: "" },
    };
    const script = bootConfigScript(evil);
    expect(script).not.toContain("</script><script>");
    expect(script).not.toContain("<!--");
    expect(script).not.toContain("\u2028");
    expect(script).not.toContain("\u2029");
    expect(script).toContain("\\u003c/script\\u003e");
    expect(script).toContain("\\u0026");
    // The escaped assignment still parses back to the same object.
    const expr = script.slice("<script>window.__CFG = ".length, -";</script>".length);
    expect(new Function(`return ${expr}`)()).toEqual(evil);
  });

  it("serializes null safely", () => {
    expect(serializeBootConfig(undefined)).toBe("null");
  });

  it("falls back to before </head> when the marker is missing", () => {
    const out = injectBootConfig("<html><head><title>x</title></HEAD><body></body></html>", cfg);
    expect(out).toContain(bootConfigScript(cfg));
    expect(out.indexOf("window.__CFG")).toBeLessThan(out.search(/<\/HEAD>/i));
  });

  it("prepends when there is no head", () => {
    const out = injectBootConfig("<div id=root></div>", cfg);
    expect(out.startsWith("<script>window.__CFG")).toBe(true);
  });

  it("fetches index.html from assets and returns an injected no-store response", async () => {
    const requested: string[] = [];
    const assets = {
      async fetch(input: Request) {
        requested.push(new URL(input.url).pathname);
        return new Response(`<html><head>${BOOT_CONFIG_MARKER}</head></html>`, { status: 200 });
      },
    };
    const res = await spaShell(assets, cfg, "https://board.test/?board=dsa");
    expect(requested).toEqual(["/index.html"]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(body).toContain('"board":"dsa"');
    expect(body).not.toContain(BOOT_CONFIG_MARKER);
  });

  it("throws when the built shell is missing", async () => {
    const assets = { async fetch() { return new Response("nope", { status: 404 }); } };
    await expect(spaShell(assets, cfg)).rejects.toThrow(/index.html/);
  });
});
