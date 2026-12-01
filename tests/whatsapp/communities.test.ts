// A WhatsApp Community is a chat of its own (its announcements) with groups inside it. Live 2026-12-01: the owner shared
// "Bloom Harlur Regular Classes", and the class groups inside it were never read: the store kept no community link. The
// store records it from WhatsApp's group metadata (isCommunity, linkedParent) and list-chats shows a community with its
// groups, and each group with its community.
import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Store } from "../../skills/whatsapp/server/_store";

const COMMUNITY = "120363000000000001@g.us";
const ANNOUNCE = "120363000000000002@g.us";
const KEYBOARD = "120363000000000003@g.us";
const ART = "120363000000000004@g.us";
const OTHER = "120363000000000005@g.us";

function store(): Store {
  const s = new Store(mkdtempSync(join(tmpdir(), "wa-communities-")));
  s.applyGroups({
    [COMMUNITY]: { id: COMMUNITY, subject: "Bloom Harlur Regular Classes", isCommunity: true },
    [ANNOUNCE]: { id: ANNOUNCE, subject: "Bloom Harlur Regular Classes", isCommunityAnnounce: true, linkedParent: COMMUNITY },
    [KEYBOARD]: { id: KEYBOARD, subject: "Haralur,Keyboard,Sat-Sun,4-5pm,B1", linkedParent: COMMUNITY },
    [ART]: { id: ART, subject: "Haralur,A&C,Thurs-Fri,4-5pm,B3", linkedParent: COMMUNITY },
    [OTHER]: { id: OTHER, subject: "School Parents" },
  });
  for (const [jid, at] of [[ANNOUNCE, 5], [KEYBOARD, 4], [ART, 3], [OTHER, 2]] as const) {
    s.addMessages([{ key: { remoteJid: jid, id: `m${at}`, participant: "919811111111@s.whatsapp.net" }, messageTimestamp: at, message: { conversation: `hello ${at}` }, pushName: "Teacher" }]);
  }
  return s;
}

describe("a WhatsApp Community in the store", () => {
  it("each group knows its community, and the community its groups", () => {
    const s = store();
    expect(s.communityOf("Haralur,Keyboard,Sat-Sun,4-5pm,B1")).toBe("Bloom Harlur Regular Classes");
    expect(s.groupsOfCommunity("Bloom Harlur Regular Classes").sort()).toEqual(["Haralur,A&C,Thurs-Fri,4-5pm,B3", "Haralur,Keyboard,Sat-Sun,4-5pm,B1"]);
    expect(s.communityOf("School Parents")).toBeNull();
  });

  it("list-chats shows the community with its groups, and each group with its community", () => {
    const rows = store().listChats(20);
    const community = rows.find((r) => r.name === "Bloom Harlur Regular Classes")!;
    expect(community.kind).toBe("community");
    expect(community.groups!.sort()).toEqual(["Haralur,A&C,Thurs-Fri,4-5pm,B3", "Haralur,Keyboard,Sat-Sun,4-5pm,B1"]);
    expect(rows.find((r) => r.name === "Haralur,Keyboard,Sat-Sun,4-5pm,B1")!.community).toBe("Bloom Harlur Regular Classes");
    expect(rows.find((r) => r.name === "School Parents")!.community).toBeUndefined();
    // The community's own chat is listed once, under its name.
    expect(rows.filter((r) => r.name === "Bloom Harlur Regular Classes")).toHaveLength(1);
  });
});

describe("search finds a group by its words and its Community's", () => {
  it('"Bloom keyboard" finds the keyboard group; "bloom" finds the Community; order of words aside', () => {
    const s = store();
    expect(s.search("Bloom keyboard", 10).chats.map((c) => c.name)).toEqual(["Haralur,Keyboard,Sat-Sun,4-5pm,B1"]);
    expect(s.search("keyboard bloom", 10).chats.map((c) => c.name)).toEqual(["Haralur,Keyboard,Sat-Sun,4-5pm,B1"]);
    expect(s.search("bloom", 10).chats.map((c) => c.name)).toContain("Bloom Harlur Regular Classes");
    expect(s.search("School", 10).chats.map((c) => c.name)).toEqual(["School Parents"]);
  });
});

// Live 2026-12-01: WhatsApp never sent the Community's own entry, only its announcements chat and its groups (each with
// the Community's id as parent): the store found no Community and the groups were never shared with it.
describe("a Community whose own entry never came", () => {
  it("its announcements chat stands in for it: list-chats shows it with its groups, each group with its name", () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "wa-communities-")));
    s.applyGroups({
      [ANNOUNCE]: { id: ANNOUNCE, subject: "Bloom Harlur Regular Classes", isCommunityAnnounce: true, linkedParent: COMMUNITY },
      [KEYBOARD]: { id: KEYBOARD, subject: "Haralur,Keyboard,Sat-Sun,4-5pm,B1", linkedParent: COMMUNITY },
      [ART]: { id: ART, subject: "Haralur,A&C,Thurs-Fri,4-5pm,B3", linkedParent: COMMUNITY },
    });
    for (const [jid, at] of [[ANNOUNCE, 5], [KEYBOARD, 4], [ART, 3]] as const) {
      s.addMessages([{ key: { remoteJid: jid, id: `m${at}`, participant: "919811111111@s.whatsapp.net" }, messageTimestamp: at, message: { conversation: `hello ${at}` }, pushName: "Teacher" }]);
    }
    expect(s.groupsOfCommunity("Bloom Harlur Regular Classes").sort()).toEqual(["Haralur,A&C,Thurs-Fri,4-5pm,B3", "Haralur,Keyboard,Sat-Sun,4-5pm,B1"]);
    expect(s.communityOf("Haralur,Keyboard,Sat-Sun,4-5pm,B1")).toBe("Bloom Harlur Regular Classes");
    const rows = s.listChats(10);
    expect(rows.find((r) => r.name === "Bloom Harlur Regular Classes")).toMatchObject({ kind: "community" });
    expect(rows.find((r) => r.name === "Haralur,Keyboard,Sat-Sun,4-5pm,B1")).toMatchObject({ community: "Bloom Harlur Regular Classes" });
  });
});
