import { describe, expect, it } from "vitest";
import { boardGid, gidNumber, normalizeHost, parseBoardAddress } from "../src/gitlab/host";

describe("normalizeHost", () => {
  it("defaults to gitlab.com and accepts bare hosts, trailing slashes and page addresses", () => {
    expect(normalizeHost("")).toBe("https://gitlab.com");
    expect(normalizeHost("gitlab.example.com")).toBe("https://gitlab.example.com");
    expect(normalizeHost("https://GitLab.Example.com/")).toBe("https://gitlab.example.com");
    expect(normalizeHost("https://gitlab.example.com/acme/web/-/boards/1")).toBe("https://gitlab.example.com/acme/web");
    expect(normalizeHost("https://example.com/gitlab/api/v4")).toBe("https://example.com/gitlab");
  });

  it("refuses http, credentials in the address and non-hosts", () => {
    expect(normalizeHost("http://gitlab.example.com")).toBeUndefined();
    expect(normalizeHost("https://me:pw@gitlab.example.com")).toBeUndefined();
    expect(normalizeHost("localhost")).toBeUndefined();
  });
});

describe("parseBoardAddress", () => {
  const host = "https://gitlab.example.com";
  it("reads project and group board addresses", () => {
    expect(parseBoardAddress(`${host}/acme/web/-/boards/12`, host)).toEqual({ fullPath: "acme/web", kind: "project", boardId: 12 });
    expect(parseBoardAddress(`${host}/groups/acme/team/-/boards/3?label_name[]=x`, host)).toEqual({
      fullPath: "acme/team",
      kind: "group",
      boardId: 3,
    });
    expect(parseBoardAddress(`${host}/acme/web/-/boards`, host)).toEqual({ fullPath: "acme/web", kind: "project" });
  });

  it("takes plain paths and addresses without the scheme", () => {
    expect(parseBoardAddress("acme/sub.group/web", host)).toEqual({ fullPath: "acme/sub.group/web" });
    expect(parseBoardAddress("gitlab.example.com/acme/web/-/boards/5", host)).toEqual({ fullPath: "acme/web", kind: "project", boardId: 5 });
  });

  it("handles an instance under a path", () => {
    const sub = "https://example.com/gitlab";
    expect(parseBoardAddress("https://example.com/gitlab/acme/web/-/boards/7", sub)).toEqual({ fullPath: "acme/web", kind: "project", boardId: 7 });
  });

  it("refuses other hosts and non-board pages", () => {
    expect(parseBoardAddress("https://gitlab.com/acme/web/-/boards/1", host)).toHaveProperty("error");
    expect(parseBoardAddress("https://gitlab.example.community/acme/web/-/boards/1", host)).toHaveProperty("error");
    expect(parseBoardAddress(`${host}/acme/web/-/issues/1`, host)).toHaveProperty("error");
    expect(parseBoardAddress("", host)).toHaveProperty("error");
    expect(parseBoardAddress("not a path", host)).toHaveProperty("error");
  });
});

describe("global ids", () => {
  it("round-trips board ids", () => {
    expect(boardGid(12)).toBe("gid://gitlab/Board/12");
    expect(boardGid("gid://gitlab/Board/12")).toBe("gid://gitlab/Board/12");
    expect(gidNumber("gid://gitlab/Board/12")).toBe(12);
    expect(gidNumber("nope")).toBeUndefined();
  });
});
