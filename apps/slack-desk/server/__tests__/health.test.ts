import { describe, expect, test } from "bun:test";
import { healthRoutes } from "../health";

describe("kit health", () => {
  test("answers ok, schema ok, nothing imported, and names the copy answering", async () => {
    const res = await healthRoutes("copy-1a2b").request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, schema: "ok", import: "none", appId: "copy-1a2b" });
  });
});
