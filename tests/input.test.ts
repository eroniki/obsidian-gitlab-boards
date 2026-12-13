import { describe, expect, it } from "vitest";
import { parseUsernames, parseWeight } from "../src/edit/input";

describe("dialog input", () => {
  it("reads usernames with or without @, commas or spaces", () => {
    expect(parseUsernames("@ada, bob  @cy,,ada")).toEqual(["ada", "bob", "cy"]);
    expect(parseUsernames("  ")).toEqual([]);
  });
  it("reads weights", () => {
    expect(parseWeight("")).toBeNull();
    expect(parseWeight("3")).toBe(3);
    expect(parseWeight("-1")).toBeUndefined();
    expect(parseWeight("1.5")).toBeUndefined();
  });
});
