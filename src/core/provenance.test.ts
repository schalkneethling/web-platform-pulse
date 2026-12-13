import { describe, expect, it } from "vite-plus/test";
import { safeHttpUrl, sourceName } from "./provenance.ts";

describe("sourceName", () => {
  it("returns the host, including a port", () => {
    expect(sourceName("https://webstatus.dev/features/lh")).toBe("webstatus.dev");
    expect(sourceName("http://localhost:3000/x")).toBe("localhost:3000");
  });

  it.each(["not a url", "data:text/html,hi", "javascript:alert(1)", ""])(
    "returns null for %j",
    (value) => {
      expect(sourceName(value)).toBeNull();
    },
  );
});

describe("safeHttpUrl", () => {
  it("keeps http and https URLs, normalised", () => {
    expect(safeHttpUrl("https://example.com/a b")).toBe("https://example.com/a%20b");
    expect(safeHttpUrl("http://localhost:3000/x")).toBe("http://localhost:3000/x");
  });

  it.each(["javascript:alert(1)", "data:text/html,hi", "ftp://example.com/x", "not a url", ""])(
    "returns null for %j, so it never becomes a link",
    (value) => {
      expect(safeHttpUrl(value)).toBeNull();
    },
  );
});
