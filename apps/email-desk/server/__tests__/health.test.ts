// GET /api/health (routes/health.ts): the health Flock's install and supervisor read from a kit app. It names this copy.
import { describe, test, expect } from "bun:test";
import { healthRoutes } from "../routes/health";

describe("the kit health", () => {
  test("answers ok with no kit schema to change and no import, naming this copy", async () => {
    const res = await healthRoutes("email-desk-2").request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, schema: "ok", import: "none", appId: "email-desk-2" });
  });
});
