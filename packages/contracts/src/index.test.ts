import { describe, expect, it } from "vitest";
import { DocumentStatus, ReviewRequest } from "./index.js";

describe("DocumentStatus", () => {
  it("accepts the four statuses from the brief and nothing else", () => {
    expect(DocumentStatus.options).toEqual(["queued", "extracting", "extracted", "failed"]);
    expect(DocumentStatus.safeParse("done").success).toBe(false);
  });
});

describe("ReviewRequest", () => {
  it("accepts approve with or without a note", () => {
    expect(ReviewRequest.parse({ action: "approve" })).toEqual({ action: "approve" });
    expect(ReviewRequest.parse({ action: "approve", note: " ok " })).toEqual({ action: "approve", note: "ok" });
  });

  it("requires a non-blank value for a correction", () => {
    expect(ReviewRequest.safeParse({ action: "correct" }).success).toBe(false);
    expect(ReviewRequest.safeParse({ action: "correct", value: "   " }).success).toBe(false);
    expect(ReviewRequest.parse({ action: "correct", value: " 2025-10-14 ", note: "typo" })).toEqual({
      action: "correct",
      value: "2025-10-14",
      note: "typo",
    });
  });

  it("rejects unknown actions", () => {
    expect(ReviewRequest.safeParse({ action: "reject" }).success).toBe(false);
  });
});
