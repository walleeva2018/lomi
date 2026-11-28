import { describe, expect, it } from "vitest";
import { segment } from "./highlight.js";

describe("segment", () => {
  it("splits text around a mark", () => {
    expect(segment("abcdef", [{ id: "a", start: 2, end: 4 }])).toEqual([
      { text: "ab", start: 0, markIds: [] },
      { text: "cd", start: 2, markIds: ["a"] },
      { text: "ef", start: 4, markIds: [] },
    ]);
  });

  it("handles overlapping quotes (two fields citing one sentence)", () => {
    const segs = segment("0123456789", [
      { id: "a", start: 0, end: 6 },
      { id: "b", start: 3, end: 9 },
    ]);
    expect(segs.map((s) => [s.text, s.markIds])).toEqual([
      ["012", ["a"]],
      ["345", ["a", "b"]],
      ["678", ["b"]],
      ["9", []],
    ]);
  });

  it("ignores out-of-range marks and keeps all text", () => {
    const segs = segment("hello", [{ id: "x", start: 3, end: 99 }]);
    expect(segs.map((s) => s.text).join("")).toBe("hello");
    expect(segs.every((s) => s.markIds.length === 0)).toBe(true);
  });
});
