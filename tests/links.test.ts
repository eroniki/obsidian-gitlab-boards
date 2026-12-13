import { describe, expect, it } from "vitest";
import { linkedNotes, MentionIndex } from "../src/links/MentionIndex";
import { findRefs, issueKey, issueUrlFor, lineAt, linkMentions, mentionedKeys, shortLabel } from "../src/links/refs";

const HOST = "https://gitlab.example.com";

describe("finding GitLab mentions", () => {
  it("reads issue and work item URLs on the host, and group/project#12 shorthand", () => {
    const text = [
      "See https://gitlab.example.com/acme/web/-/issues/12, and acme/sub/api#3.",
      "Also gitlab.example.com/acme/web/-/work_items/14?x=1 and (acme/web#20).",
    ].join("\n");
    expect(findRefs(text, HOST).map((r) => `${r.kind} ${r.key} ${r.text}`)).toEqual([
      "url acme/web#12 https://gitlab.example.com/acme/web/-/issues/12",
      "short acme/sub/api#3 acme/sub/api#3",
      "url acme/web#14 gitlab.example.com/acme/web/-/work_items/14?x=1",
      "short acme/web#20 acme/web#20",
    ]);
  });

  it("ignores other hosts, domains, code, wikilinks and partial words", () => {
    const text = [
      "https://gitlab.com/acme/web/-/issues/1 https://github.com/a/b/issues/2 github.com/a/b#3",
      "`acme/web#4` [[acme/web#5]] email@acme/web#6 foo.bar/web#7 acme/web#8x",
      "```",
      "acme/web#9",
      "```",
    ].join("\n");
    expect(mentionedKeys(text, HOST)).toEqual(new Set());
  });

  it("keeps an instance's path prefix", () => {
    expect([...mentionedKeys("https://example.com/gitlab/acme/web/-/issues/2", "https://example.com/gitlab")]).toEqual(["acme/web#2"]);
  });

  it("links bare mentions only, leaving frontmatter and links alone", () => {
    const text = "---\nrel: acme/web#1\n---\nacme/web#1 and [x](https://gitlab.example.com/acme/web/-/issues/1) and acme/web#2";
    const out = linkMentions(text, HOST, (key) => (key === "acme/web#1" ? "[[Fix|web#1]]" : undefined));
    expect(out).toEqual({ text: "---\nrel: acme/web#1\n---\n[[Fix|web#1]] and [x](https://gitlab.example.com/acme/web/-/issues/1) and acme/web#2", count: 1 });
  });

  it("builds keys, labels and addresses", () => {
    expect(issueKey("Acme/Web", "12")).toBe("acme/web#12");
    expect(issueKey(undefined, 1)).toBeUndefined();
    expect(shortLabel("acme/sub/web#12")).toBe("web#12");
    expect(issueUrlFor(HOST, "acme/web#12")).toBe(`${HOST}/acme/web/-/issues/12`);
    expect(lineAt("a\n- [ ] do acme/web#1 today\nb", 12)).toBe("do acme/web#1 today");
  });
});

describe("mention index", () => {
  it("tracks mentions, issue notes, renames and deletes", () => {
    const idx = new MentionIndex();
    idx.set("Daily.md", new Set(["acme/web#1", "acme/web#2"]));
    idx.set("GL/Fix.md", new Set(), { id: "a", key: "acme/web#1" });
    expect(idx.mentioning("acme/web#1")).toEqual(["Daily.md"]);
    expect(idx.noteFor(undefined, "acme/web#1")).toBe("GL/Fix.md");
    idx.rename("GL/Fix.md", "GL/Login.md");
    expect(idx.noteFor("a", undefined)).toBe("GL/Login.md");
    idx.remove("GL/Login.md");
    expect(idx.noteFor("a", "acme/web#1")).toBeUndefined();
  });

  it("joins text mentions with wikilinks to the issue's note, without the note itself", () => {
    const idx = new MentionIndex();
    idx.set("GL/Fix.md", new Set(["acme/web#1"]), { id: "a", key: "acme/web#1" });
    idx.set("Meeting.md", new Set(["acme/web#1"]));
    const backlinks: Record<string, string[]> = { "GL/Fix.md": ["Meeting.md", "Plan.md", "GL/Fix.md"] };
    expect(linkedNotes(idx, { id: "a", key: "acme/web#1" }, (p) => backlinks[p] ?? [])).toEqual([
      { path: "Meeting.md", via: "mention" },
      { path: "Plan.md", via: "link" },
    ]);
  });
});
