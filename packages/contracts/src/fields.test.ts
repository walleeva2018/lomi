import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIELD_SPECS } from "./index.js";

describe("FIELD_SPECS", () => {
  it("matches fixtures/expected-fields.json exactly", () => {
    const fixture = JSON.parse(readFileSync(new URL("../../../fixtures/expected-fields.json", import.meta.url), "utf8"));
    expect(FIELD_SPECS).toEqual(fixture);
  });
});
