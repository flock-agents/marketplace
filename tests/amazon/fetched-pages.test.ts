// Amazon skill: read-products run whole against a stand-in Flock, whose browser is a real Chrome where
// www.amazon.in answers the saved pages (fixtures/). Product pages are fetched from the open page; one
// that did not come whole is opened, and the cards are the same either way.
//
// Needs a Flock checkout (its skills/_shared and playwright-core): FLOCK_APP_DIR=<flock>/flock-app bun test tests/amazon.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { gunzipSync } from "zlib";
import { isWholeRead } from "../../skills/amazon/scripts/_cards";
import { fetchProductPagesSource, readProductPageSource } from "../../skills/amazon/scripts/_product-read";

const FIXTURES = join(import.meta.dir, "fixtures");
const SCRIPTS = join(import.meta.dir, "..", "..", "skills", "amazon", "scripts");
const appDir = process.env.FLOCK_APP_DIR ?? "";
const playwrightPath = join(appDir, "node_modules", "playwright-core");
const sharedPath = join(appDir, "skills", "_shared");
const canRun = !!appDir && existsSync(playwrightPath) && existsSync(sharedPath);
const TIMEOUT_MS = 60_000;

const pages = new Map(readdirSync(FIXTURES).filter((f) => f.startsWith("dp-"))
  .map((f) => [f.split("-")[1], gunzipSync(readFileSync(join(FIXTURES, f))).toString("utf8")] as const));
const ASINS = [...pages.keys()];
const CAPTCHA_PAGE = "<html><body><p>Enter the characters you see below</p></body></html>";
const SIGN_IN_PAGE = "<html><head><title>Amazon Sign In</title></head><body><h1>Sign in</h1></body></html>";

describe("a whole read", () => {
  it("has a title, and a price or the word that it is sold out", () => {
    expect(isWholeRead({ title: "Shirt", price: 909 })).toBe(true);
    expect(isWholeRead({ title: "Shirt", stock: "Currently unavailable" })).toBe(true);
    expect(isWholeRead({ title: "Shirt" })).toBe(false);
    expect(isWholeRead({ price: 909 })).toBe(false);
    expect(isWholeRead({ title: "Shirt", price: 909, captcha: true })).toBe(false);
    expect(isWholeRead(null)).toBe(false);
  });
});

describe.skipIf(!canRun)("product pages fetched from the open Amazon page", () => {
  let browser: any, context: any, page: any, flock: ReturnType<typeof Bun.serve>, dir: string;
  /** What a fetch of an ASIN's page answers instead of the page itself. */
  let fetchAnswers: Record<string, { status?: number; body: string }> = {};
  let openedPages: string[] = [];
  let scriptsFail = false;

  const evaluate = async (tab: any, actions: { script: string }[]) => String(await tab.evaluate(actions[0].script));
  const readInTab = async (entry: { url: string; pageActions: { script: string }[] }) => {
    openedPages.push(entry.url.split("/dp/")[1]);
    const tab = await context.newPage();
    try {
      await tab.goto(entry.url, { waitUntil: "domcontentloaded" });
      return { reads: [await evaluate(tab, entry.pageActions)] };
    } finally { await tab.close(); }
  };
  async function answer(body: any): Promise<Response> {
    if (body.closePersistentSession) return Response.json({ ok: true });
    if (body.readPages) return Response.json({ content: JSON.stringify(await Promise.all(body.readPages.map(readInTab))) });
    if (body.createPersistentSession) await page.goto(body.url, { waitUntil: "domcontentloaded" });
    else if (scriptsFail) return Response.json({ error: "browser op timed out" }, { status: 500 });
    return Response.json({ persistentSessionId: "s1", url: page.url(), content: await evaluate(page, body.pageActions) });
  }
  async function readProducts(): Promise<any> {
    const run = Bun.spawn(["bun", join(dir, "amazon", "scripts", "read-products.ts")], {
      env: { ...process.env, FLOCK_API_URL: `http://localhost:${flock.port}`, BROWSER_SESSION: "amazon", FLOCK_AGENT_ID: "tester", SKILL_DATA_DIR: join(dir, "data"), SKILL_PARAMS: JSON.stringify({ asins: ASINS }) },
      stdout: "pipe", stderr: "pipe",
    });
    const [out, err] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
    if (await run.exited) throw new Error(err || out);
    return JSON.parse(out);
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "amazon-fetched-"));
    mkdirSync(join(dir, "amazon"));
    cpSync(SCRIPTS, join(dir, "amazon", "scripts"), { recursive: true });
    symlinkSync(sharedPath, join(dir, "_shared"));
    flock = Bun.serve({ port: 0, fetch: async (req) => answer(await req.json()) });
    const { chromium } = await import(playwrightPath);
    browser = await chromium.launch({ channel: "chrome", headless: true });
    context = await browser.newContext();
    await context.route("**/*", (route: any) => {
      const request = route.request();
      const asin = new URL(request.url()).pathname.match(/^\/dp\/([A-Z0-9]{10})$/)?.[1];
      if (!asin) return route.abort();
      const { status = 200, body } = (request.resourceType() === "fetch" && fetchAnswers[asin]) || { body: pages.get(asin)! };
      return route.fulfill({ status, contentType: "text/html; charset=utf-8", body });
    });
    page = await context.newPage();
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    flock?.stop(true);
    if (dir) rmSync(dir, { recursive: true, force: true });
  }, TIMEOUT_MS);
  beforeEach(() => { fetchAnswers = {}; openedPages = []; scriptsFail = false; });

  it("reads every field as on the opened page", async () => {
    await page.goto(`https://www.amazon.in/dp/${ASINS[0]}`, { waitUntil: "domcontentloaded" });
    const fetched = JSON.parse(await page.evaluate(fetchProductPagesSource(ASINS)));
    for (const [i, asin] of ASINS.entries()) {
      await page.goto(`https://www.amazon.in/dp/${asin}`, { waitUntil: "domcontentloaded" });
      expect(fetched[i]).toEqual(JSON.parse(await page.evaluate(readProductPageSource)));
    }
  }, TIMEOUT_MS);

  it("opens no page when every one was fetched, and only those that did not come whole otherwise, with the same cards", async () => {
    const allFetched = await readProducts();
    expect(allFetched.shown).toBe(ASINS.length);
    expect(openedPages).toEqual([]);

    const [refused, captcha, signIn] = ASINS;
    fetchAnswers = { [refused]: { status: 503, body: pages.get(refused)! }, [captcha]: { body: CAPTCHA_PAGE }, [signIn]: { body: SIGN_IN_PAGE } };
    const someOpened = await readProducts();
    expect(openedPages.sort()).toEqual([refused, captcha, signIn].sort());
    expect(someOpened.block).toBe(allFetched.block);
  }, TIMEOUT_MS);

  it("opens every page when the fetching script itself fails", async () => {
    scriptsFail = true;
    expect((await readProducts()).shown).toBe(ASINS.length);
    expect(openedPages.sort()).toEqual([...ASINS].sort());
  }, TIMEOUT_MS);

  it("a hidden block's script code is no stock, and an empty Amazon's Choice block hides no Best Seller badge", async () => {
    const asin = ASINS[0];
    fetchAnswers[asin] = { body: `<h1>Shoe</h1><div id="acBadge_feature_div"><script type="a-state">{"acAsin":"${asin}"}</script></div>
      <div id="zeitgeistBadge_feature_div"><style>.b{margin:0}</style>#1 Best Seller</div><div id="availability"><script>P.when("A")</script></div>` };
    await page.goto(`https://www.amazon.in/dp/${asin}`, { waitUntil: "domcontentloaded" });
    const [read] = JSON.parse(await page.evaluate(fetchProductPagesSource([asin])));
    expect(read).toMatchObject({ asin, title: "Shoe", badge: "#1 Best Seller" });
    expect(read.stock).toBeUndefined();
  }, TIMEOUT_MS);
});

describe("the package", () => {
  it("its checksums cover every file as it is now, under its version", () => {
    const skill = join(SCRIPTS, "..");
    const manifest = JSON.parse(readFileSync(join(skill, "flock.skill.json"), "utf8"));
    const sums = JSON.parse(readFileSync(join(skill, ".flock-checksums.json"), "utf8"));
    expect(sums).toMatchObject({ sourceVersion: manifest.version, sourceTag: `amazon-v${manifest.version}` });
    const files = readdirSync(skill, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== ".flock-checksums.json")
      .map((f) => join(f.parentPath, f.name).slice(skill.length + 1));
    expect(Object.keys(sums.files).sort()).toEqual(files.sort());
    for (const f of files) expect(sums.files[f]).toBe(new Bun.CryptoHasher("sha256").update(readFileSync(join(skill, f))).digest("hex"));
  });
});
