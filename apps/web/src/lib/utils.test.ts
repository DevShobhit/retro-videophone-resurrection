import { describe, expect, it } from "vitest";
import { classNames, cn } from "./utils";

describe("classNames", () => {
  it("joins strings, arrays and conditional objects", () => {
    expect(
      classNames("a", ["b", ["c"]], { d: true, e: false }, undefined, null, false, "")
    ).toBe("a b c d");
  });
  it("returns an empty string for only falsy values", () => {
    expect(classNames(undefined, null, false, 0, "")).toBe("");
  });
});

describe("cn", () => {
  it("merges conflicting Tailwind classes, last wins", () => {
    expect(cn("px-2 py-1", ["px-4"], { "py-3": true, "py-9": false })).toBe("px-4 py-3");
  });
});
