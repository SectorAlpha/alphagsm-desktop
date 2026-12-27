import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("keeps the plain string a Tauri command rejects with", () => {
    expect(errorMessage("An operation for this server is still active.", "x")).toBe(
      "An operation for this server is still active.",
    );
  });

  it("keeps the message of an Error or a message-shaped object", () => {
    expect(errorMessage(new Error("boom"), "x")).toBe("boom");
    expect(errorMessage({ message: "m" }, "x")).toBe("m");
  });

  it("falls back when there is no usable text", () => {
    for (const value of [new Error(""), "", "  \n", { message: 5 }, { message: " " }, null, undefined, 42]) {
      expect(errorMessage(value, "x")).toBe("x");
    }
  });

  it("trims and caps long reasons at 600 characters", () => {
    expect(errorMessage("  padded \n", "x")).toBe("padded");
    expect(errorMessage("a".repeat(600), "x")).toBe("a".repeat(600));
    expect(errorMessage("a".repeat(601), "x")).toBe(`${"a".repeat(599)}…`);
  });
});

describe("error text guard", () => {
  const sourceRoot = join(process.cwd(), "src");
  const pattern = /instanceof\s+Error\s*\?(?!\.)/;

  it("matches single-line and wrapped ternaries", () => {
    expect(pattern.test('e instanceof Error ? e.message : "x"')).toBe(true);
    expect(pattern.test('e instanceof Error\n  ? e.message\n  : "x"')).toBe(true);
  });

  it("finds no hand-rolled ternary that could drop the desktop bridge's text", () => {
    const offenders = readdirSync(sourceRoot, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .map((path) => join(sourceRoot, path))
      .filter((path) => relative(sourceRoot, path) !== join("platform", "errors.ts"))
      .filter((path) => pattern.test(readFileSync(path, "utf8")));

    expect(offenders.map((path) => relative(sourceRoot, path))).toEqual([]);
  });
});
