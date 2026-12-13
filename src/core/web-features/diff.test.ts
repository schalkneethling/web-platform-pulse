import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { createThemeLookup, deriveIndex, diffWebFeatures } from "./diff.ts";
import type { WebFeaturesData } from "./diff.ts";

const load = (name: string): WebFeaturesData =>
  JSON.parse(
    readFileSync(new URL(`../../../tests/fixtures/web-features/${name}`, import.meta.url), "utf8"),
  ) as WebFeaturesData;

const oldData = load("old.json");
const newData = load("new.json");

const NOW = new Date("2026-06-10T12:00:00Z");
const OBSERVED_AT = "2026-06-10T12:00:00.000Z";

const diff = (prev: ReturnType<typeof deriveIndex> | null, next: ReturnType<typeof deriveIndex>) =>
  diffWebFeatures(prev, next, { now: NOW, observedAt: OBSERVED_AT });

describe("deriveIndex", () => {
  it("indexes baseline status, dates, support, and name per feature", () => {
    const index = deriveIndex(newData);
    expect(index["lh"]).toEqual({
      name: "lh unit",
      baseline: "high",
      lowDate: "2023-11-21",
      highDate: "2026-05-21",
      support: {
        chrome: "109",
        chrome_android: "109",
        edge: "109",
        firefox: "120",
        firefox_android: "120",
        safari: "16.4",
        safari_ios: "16.4",
      },
      taxonomy: ["css"],
    });
  });

  it("derives taxonomy from the group graph, resolving a nested group to its root", () => {
    const index = deriveIndex(newData);
    expect(index["has"]?.taxonomy).toEqual(["css"]); // selectors -> css
    expect(index["array-grouping"]?.taxonomy).toEqual(["javascript"]);
  });

  it("lets a group under a non-theme root fall through to the spec URL", () => {
    // In the live data `images` is a root of its own, so the graph has no
    // theme for image-scaling and the csswg spec URL decides.
    expect(deriveIndex(newData)["crisp-edges"]?.taxonomy).toEqual(["css"]);
  });

  it("falls back to the spec URL for a feature with no group, then to api", () => {
    const entry = (spec?: string[]) => ({
      kind: "feature" as const,
      name: "X",
      ...(spec && { spec }),
      status: { baseline: false as const, support: {} },
    });
    const index = deriveIndex({
      features: {
        css: entry(["https://drafts.csswg.org/css-values-4/"]),
        none: entry(),
        unknown: { ...entry(["https://tc39.es/ecma262/"]), group: ["ghost"] },
      },
      groups: {},
    });
    expect(index["css"]?.taxonomy).toEqual(["css"]);
    expect(index["none"]?.taxonomy).toEqual(["api"]);
    expect(index["unknown"]?.taxonomy).toEqual(["javascript"]);
  });

  it("treats data without a groups object as an empty graph", () => {
    const { groups: _groups, ...withoutGroups } = newData;
    expect(deriveIndex(withoutGroups)["has"]?.taxonomy).toEqual(["css"]); // spec URL
  });

  it("excludes moved and split entries", () => {
    const index = deriveIndex(newData);
    expect(index["masonry-layout"]).toBeUndefined();
  });
});

describe("diffWebFeatures", () => {
  const events = diff(deriveIndex(oldData), deriveIndex(newData));

  it("emits a widely-available baseline change for low -> high", () => {
    const event = events.find((e) => e.dedupeKey === "web-features:baseline:lh:low->high");
    expect(event).toBeDefined();
    expect(event).toMatchObject({
      type: "baseline-change",
      subject: { kind: "feature", id: "lh" },
      before: { baseline: "low" },
      after: { baseline: "high" },
      occurredAt: "2026-05-21",
      correlationKey: "baseline:lh:high",
      taxonomy: ["css"],
    });
    expect(event?.title).toBe("lh unit became Baseline widely available on 21 May 2026");
    expect(event?.provenance).toEqual([
      {
        sourceId: "web-features",
        url: "https://webstatus.dev/features/lh",
        title: "lh unit",
        observedAt: OBSERVED_AT,
      },
    ]);
  });

  it("emits a newly-available baseline change for false -> low", () => {
    const event = events.find(
      (e) => e.dedupeKey === "web-features:baseline:container-style-queries:false->low",
    );
    expect(event).toMatchObject({
      before: { baseline: false },
      after: { baseline: "low" },
      occurredAt: "2026-05-19",
      correlationKey: "baseline:container-style-queries:low",
    });
    expect(event?.title).toBe(
      "Container style queries became Baseline newly available on 19 May 2026",
    );
  });

  it("titles a transition that has no date without one", () => {
    const undated = {
      name: "Undated",
      baseline: "low" as const,
      support: {},
      taxonomy: ["css"],
    };
    const [event] = diff({ undated: { ...undated, baseline: false } }, { undated });
    expect(event?.title).toBe("Undated is now Baseline newly available");
  });

  it("treats a feature absent from the previous index as a new baseline entry", () => {
    const event = events.find(
      (e) => e.subject.kind === "feature" && e.subject.id === "contrast-color",
    );
    expect(event).toMatchObject({
      type: "baseline-change",
      before: { baseline: false },
      after: { baseline: "low" },
    });
  });

  it("emits a browser-support event when a browser appears in the support map", () => {
    const event = events.find((e) => e.dedupeKey === "web-features:support:crisp-edges:safari:7");
    expect(event).toMatchObject({
      type: "browser-support",
      subject: { kind: "feature", id: "crisp-edges" },
      before: null,
      after: { browser: "safari", version: "7" },
      correlationKey: "support:crisp-edges:safari:7",
    });
    expect(event?.title).toMatch(/Safari/);
  });

  it("emits nothing for unchanged features", () => {
    expect(events.some((e) => e.subject.kind === "feature" && e.subject.id === "has")).toBe(false);
  });

  it("is deterministic: the same inputs produce the same events", () => {
    expect(diff(deriveIndex(oldData), deriveIndex(newData))).toEqual(events);
  });

  it("emits nothing when nothing changed", () => {
    expect(diff(deriveIndex(newData), deriveIndex(newData))).toEqual([]);
  });

  it("emits no event when only the taxonomy changed", () => {
    const before = deriveIndex(newData);
    const after = Object.fromEntries(
      Object.entries(before).map(([id, feature]) => [id, { ...feature, taxonomy: ["api"] }]),
    );
    expect(diff(before, after)).toEqual([]);
  });

  describe("cold start (no previous index)", () => {
    it("emits only transitions dated within the seven days before now", () => {
      // baseline_high_date for storage-access in the live data is 2026-06-05,
      // within 7 days of NOW; lh (2026-05-21) is outside the window.
      const index = deriveIndex(newData);
      const recent = {
        ...index,
        "storage-access": {
          name: "Storage Access API",
          baseline: "high" as const,
          lowDate: "2024-04-01",
          highDate: "2026-06-05",
          support: { chrome: "119" },
          taxonomy: ["api"],
        },
      };
      const coldEvents = diff(null, recent);
      expect(coldEvents.map((e) => e.subject)).toEqual([{ kind: "feature", id: "storage-access" }]);
      expect(coldEvents[0]).toMatchObject({
        before: { baseline: "low" },
        after: { baseline: "high" },
      });
    });

    it("parses ranged dates of the form ≤YYYY-MM-DD", () => {
      const index = {
        ranged: {
          name: "Ranged",
          baseline: "high" as const,
          lowDate: "≤2020-01-01",
          highDate: "≤2026-06-08",
          support: {},
          taxonomy: ["css"],
        },
      };
      const coldEvents = diff(null, index);
      expect(coldEvents).toHaveLength(1);
      expect(coldEvents[0]?.occurredAt).toBe("2026-06-08");
      expect(coldEvents[0]?.title).toBe(
        "Ranged became Baseline widely available on or before 8 June 2026",
      );
    });
  });
});

describe("createThemeLookup", () => {
  const lookup = createThemeLookup(newData);

  it("answers with the themes of a known grouped feature", () => {
    expect(lookup("has")).toEqual(["css"]);
  });

  it("answers undefined for an unknown id", () => {
    expect(lookup("ghost")).toBeUndefined();
  });

  it("answers undefined for a moved entry", () => {
    expect(lookup("masonry-layout")).toBeUndefined();
  });

  it("answers undefined for a feature with no group and no recognised spec", () => {
    const data: WebFeaturesData = {
      features: {
        bare: { kind: "feature", name: "Bare", status: { baseline: false, support: {} } },
      },
    };
    expect(createThemeLookup(data)("bare")).toBeUndefined();
  });
});
