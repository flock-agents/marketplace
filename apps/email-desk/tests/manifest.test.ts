import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "flock.app.json"), "utf-8"));
const marketplace = JSON.parse(readFileSync(join(root, "flock.marketplace.json"), "utf-8"));
const catalog = JSON.parse(readFileSync(join(root, "../../catalog.json"), "utf-8"));

const INSTRUCTIONS =
  "Use reply_context before writing a reply and create_draft to record it. You never send mail: the person sends it with Send on the card, or by replying send to its line. When they ask for a change, use update_draft. When they ask about their voice or how their emails are written, use voice_summary and tell them in plain words what it says.";

describe("Email Desk manifest", () => {
  test("a per-person, deletable, model-using app", () => {
    expect(manifest.slug).toBe("email-desk");
    expect(manifest.usage).toBe("app");
    expect(manifest.bundled).toBe(false);
    expect(manifest.deletable).toBe(true);
    expect(manifest.model).toBe(true);
  });

  test("a kit app: built once per version on Flock's kit, the bundled backend answering the kit's health", () => {
    expect(manifest.assemble).toBe(true);
    expect(manifest.type).toBe("fullstack");
    expect(manifest.version).toBe(marketplace.version);
    expect(manifest.processConfig).toEqual({ command: "bun", args: ["server/index.js"], healthCheckPath: "/api/health" });
    expect(manifest).toMatchObject({ buildCommand: "bun run app:build", buildDir: "dist", deployDir: ".flock-out", apiPrefix: "/api", spa: true });
    expect(manifest.design).toBeUndefined();
  });

  test("the build bundles the backend after the page, and the package carries no copy of Flock's library", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
    expect(pkg.scripts["app:build"]).toBe("bun install && tsc --noEmit && vite build && bun scripts/bundle-server.ts");
    expect(JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf-8")).include).toEqual(["src", "server"]);
    expect(pkg.version).toBe(marketplace.version);
    expect(existsSync(join(root, "src", "flock"))).toBe(false);
    expect(readFileSync(join(root, "index.html"), "utf-8")).toContain("<title>__APP_NAME__</title>");
  });

  test("requires gmail and a paired agent", () => {
    expect(manifest.config.requires).toEqual({
      skills: ["gmail"],
      agent: { required: true, label: "Agent that drafts your replies", default: { pairDefaultAgent: true } },
    });
  });

  test("lifecycle hooks", () => {
    expect(manifest.lifecycle).toEqual({ initialize: true, tick: true, progress: true });
  });

  test("routines: both per-account on gmail new-mail, app-relay", () => {
    const byId = Object.fromEntries(manifest.routines.map((r: any) => [r.id, r]));
    expect(Object.keys(byId).sort()).toEqual(["follow-up", "memory-extraction"]);
    for (const r of Object.values(byId) as any[]) {
      expect(r.executionMode).toBe("app-relay");
      expect(r.handler).toBe(r.id);
    }
    for (const r of Object.values(byId) as any[]) {
      expect(r.trigger).toEqual({ connectorId: "gmail", eventId: "new-mail" });
      expect(r.eventKinds).toEqual(["email"]);
    }
    const keys = (r: any) => r.configSchema.map((c: any) => c.key);
    expect(keys(byId["memory-extraction"])).toContain("harvestHour");
    expect(keys(byId["follow-up"])).toContain("followUpHour");
  });

  test("the follow-up routine tells its woken agent to write the rule's follow-ups with create_draft, in plain words", () => {
    const r = manifest.routines.find((x: any) => x.id === "follow-up");
    expect(r.prompt).toContain("followUps");
    expect(r.prompt).toContain("create_draft");
    expect(r.prompt).toContain("write-reply");
    for (const text of [r.prompt, r.description]) expect(text).not.toMatch(/[—–]/);
    expect(r.description).not.toContain("Nothing sends");
  });

  test("publishes the two reading skills", () => {
    expect(manifest.publishedSkills.map((s: any) => s.id)).toEqual(["judge-mail", "write-reply"]);
  });

  test("declares exactly the five agent ops, never send_draft or a platform op", () => {
    const names = manifest.agentInterface.operations.map((o: any) => o.name);
    expect(names).toEqual(["reply_context", "create_draft", "update_draft", "discard_draft", "voice_summary"]);
    for (const banned of ["send_draft", "newest_thread_message", "thread_body", "store_thread_body", "last_harvest", "follow_up_kind", "draft_send_recorded", "mailboxes", "bundle_rows", "republish_legacy_card", "import_voice"]) {
      expect(names).not.toContain(banned);
    }
    expect(JSON.stringify(manifest)).not.toContain("send_draft");
  });

  test("update_draft takes an optional by: person", () => {
    const op = manifest.agentInterface.operations.find((o: any) => o.name === "update_draft");
    expect(op.payloadSchema.required).toEqual(["id", "body"]);
    expect(op.payloadSchema.properties.by).toEqual({ type: "string", enum: ["person"] });
  });

  test("instructions are verbatim", () => {
    expect(manifest.agentInterface.instructions).toBe(INSTRUCTIONS);
  });

  test("marketplace file and catalog item agree", () => {
    expect(marketplace.name).toBe("email-desk");
    expect(marketplace.version).toBe("3.3.1-beta.2");
    // Not customizable (soft-and-hard app updates, 2026-12-16): every copy runs this code; the listing says the same.
    expect(manifest.customizable).toBe(false);
    expect(marketplace.customizable).toBe(false);
    // 3.3.1 keeps no timer of its own: its owed work is jobs Flock wakes it for (platform.jobs), from 0.32.0-beta.1.
    expect(marketplace.minFlockVersion).toBe("0.32.0-beta.1");
    expect(manifest.minFlockVersion).toBe("0.32.0-beta.1");
    const item = catalog.items.find((i: any) => i.slug === "email-desk");
    expect(item.minFlockVersion).toBe("0.32.0-beta.1");
    expect(item.type).toBe("app");
    expect(item.usage).toBe("app");
    // The catalog points at the last published version; a newer beta here waits for its release to move it.
    expect(item.latestTag).toBe(`email-desk-v${item.latestVersion}`);
    expect(item.path).toBe("apps/email-desk");
    expect(item.personalAssistant).toEqual({ always: true, useCase: "email", skills: ["gmail"] });
  });

  test("every Personal Assistant gets email-desk before calendar-desk (the catalog's order is the install order)", () => {
    const pa = catalog.items.filter((i: any) => i.personalAssistant?.always).map((i: any) => i.slug);
    expect(pa.indexOf("email-desk")).toBeGreaterThanOrEqual(0);
    expect(pa.indexOf("email-desk")).toBeLessThan(pa.indexOf("calendar-desk"));
  });
});
