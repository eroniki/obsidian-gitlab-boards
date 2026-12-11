import { describe, expect, it } from "vitest";
import { clampRefreshMinutes, MAX_REFRESH_MINUTES } from "../src/refresh";

describe("clampRefreshMinutes", () => {
  it("keeps 0 as off and clamps the rest between a minute and a day", () => {
    expect(clampRefreshMinutes(0)).toBe(0);
    expect(clampRefreshMinutes(-5)).toBe(0);
    expect(clampRefreshMinutes(Number.NaN)).toBe(0);
    expect(clampRefreshMinutes(0.001)).toBe(1);
    expect(clampRefreshMinutes(1e9)).toBe(MAX_REFRESH_MINUTES);
  });
});
