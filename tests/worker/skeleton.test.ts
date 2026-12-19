import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("skeleton", () => {
  it("serves the privacy page", async () => {
    const res = await SELF.fetch("https://board.test/privacy");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Privacy");
  });

  it("refuses the scene without access", async () => {
    const res = await SELF.fetch("https://board.test/api/scene?board=dsa");
    expect(res.status).toBe(401);
  });

  it("serves the scene with the edit key", async () => {
    const res = await SELF.fetch("https://board.test/api/scene?board=dsa&k=test-edit-key");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rev: "0", elements: [] });
  });
});
