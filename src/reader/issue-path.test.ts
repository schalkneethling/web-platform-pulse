import { describe, expect, it } from "vite-plus/test";
import {
  isIssuePath,
  parseIssuePath,
  forgetRememberedIssuePath,
  rememberIssuePath,
  takeRememberedIssuePath,
} from "./issue-path.ts";

/** The part of `Storage` these functions use, backed by a map. */
const memoryStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    size: () => values.size,
  };
};

describe("parseIssuePath", () => {
  it("reads the number from /issues/<digits>", () => {
    expect(parseIssuePath("/issues/12")).toBe(12);
  });

  it.each([
    "/issues",
    "/issues/",
    "/issues/abc",
    "/issues/1/",
    "/issues/1x",
    "/issues/-1",
    "/curate",
  ])("returns null for %j", (path) => {
    expect(parseIssuePath(path)).toBeNull();
  });

  it("returns null for a number the database cannot hold, instead of sending it as a query", () => {
    expect(parseIssuePath("/issues/99999999999999999999")).toBeNull();
    expect(parseIssuePath("/issues/2147483648")).toBeNull();
    expect(parseIssuePath("/issues/2147483647")).toBe(2147483647);
  });

  it("returns null for issue 0, which no issue has", () => {
    expect(parseIssuePath("/issues/0")).toBeNull();
  });
});

describe("isIssuePath", () => {
  it("accepts exactly /issues/<digits>", () => {
    expect(isIssuePath("/issues/3")).toBe(true);
  });

  it.each([
    "//evil.example",
    "//evil.example/issues/3",
    "/curate",
    "/issues/3?next=x",
    "/issues/3#x",
    "/issues/3/",
    "/issues/3\n",
    "https://evil.example/issues/3",
    "/issues/",
    "javascript:alert(1)",
    "",
  ])("rejects %j", (value) => {
    expect(isIssuePath(value)).toBe(false);
  });
});

describe("remembering the issue path across the sign-in redirect", () => {
  it("returns what was remembered, once", () => {
    const storage = memoryStorage();
    rememberIssuePath(storage, "/issues/7");
    expect(takeRememberedIssuePath(storage)).toBe("/issues/7");
    expect(takeRememberedIssuePath(storage)).toBeNull();
    expect(storage.size()).toBe(0);
  });

  it("does not remember a path that is not an issue path", () => {
    const storage = memoryStorage();
    rememberIssuePath(storage, "//evil.example");
    expect(storage.size()).toBe(0);
  });

  it("clears an entry it refuses to use, so it cannot linger", () => {
    for (const value of ["//evil.example", "/curate", "https://evil.example/issues/1"]) {
      const storage = memoryStorage();
      storage.setItem("pulse-return-path", value);
      expect(takeRememberedIssuePath(storage)).toBeNull();
      expect(storage.size()).toBe(0);
    }
  });

  it("returns null when nothing was remembered", () => {
    expect(takeRememberedIssuePath(memoryStorage())).toBeNull();
  });

  it("can forget a path whose sign-in did not start", () => {
    const storage = memoryStorage();
    rememberIssuePath(storage, "/issues/7");
    forgetRememberedIssuePath(storage);
    expect(takeRememberedIssuePath(storage)).toBeNull();
  });

  it("carries on when the browser refuses storage, so sign-in still works", () => {
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => rememberIssuePath(refusing, "/issues/1")).not.toThrow();
    expect(takeRememberedIssuePath(refusing)).toBeNull();
    expect(() => forgetRememberedIssuePath(refusing)).not.toThrow();
  });
});
