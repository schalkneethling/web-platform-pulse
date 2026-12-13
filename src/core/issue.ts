import type { ChangeEvent } from "./types.ts";

/** Editorial roles an item can play in an issue, in the order they render. */
export const SECTION_ORDER = ["lead", "shipped", "watch", "voices"] as const;

export type Section = (typeof SECTION_ORDER)[number];

/** Presentation labels shared by every renderer of an issue. */
export const SECTION_LABELS: Record<Section, string> = {
  lead: "Lead",
  shipped: "Shipped",
  watch: "Worth watching",
  voices: "Voices",
};

/**
 * The section `issue open` pre-assigns. Section is structure, not voice: the
 * operator edits an opinionated draft instead of classifying from a blank
 * slate. `isTop` marks the first item of the ordered pre-fill, which leads.
 */
export const sectionFor = (event: Pick<ChangeEvent, "type">, isTop: boolean): Section => {
  if (isTop) return "lead";
  switch (event.type) {
    case "editorial":
      return "voices";
    case "baseline-change":
    case "browser-support":
    case "browser-release":
    case "runtime-release":
      return "shipped";
    case "spec-change":
    case "vendor-position":
    case "feature-status":
    case "tag-review":
      return "watch";
  }
};

export interface SectionGroup<T> {
  section: Section;
  items: T[];
}

/**
 * Groups items by section in `SECTION_ORDER`, keeping the input order inside a
 * section. Sections with no items are omitted, so a renderer never prints an
 * empty heading.
 */
export const groupBySection = <T extends { section: Section }>(items: T[]): SectionGroup<T>[] =>
  SECTION_ORDER.map((section) => ({
    section,
    items: items.filter((item) => item.section === section),
  })).filter((group) => group.items.length > 0);

/**
 * The warning that separates an issue from a changelog: there is at least one
 * included item and none of them carries a note. Excluded items never count,
 * because they are never rendered, and an issue with no items has nothing to
 * annotate.
 */
export const isUnannotated = (items: { included: boolean; note: string | null }[]): boolean => {
  const included = items.filter((item) => item.included);
  return included.length > 0 && included.every((item) => (item.note ?? "").trim() === "");
};

/** Who an issue is mailed to. */
export type IssueAudience = "operator" | "subscribers";

/**
 * Who `issue publish` and `issue retry` send to. The email links to the issue
 * page (`/issues/<number>`), which only the operator can open, so every other
 * subscriber would get a link they cannot use. This changes to "subscribers"
 * in the same commit that makes the issue page readable by subscribers.
 *
 * Changing it has a second effect to decide on then: a subscriber left out of
 * an issue has no delivery row for it, so the next `issue retry` treats every
 * past issue published after they confirmed as owed and mails them all.
 */
export const ISSUE_AUDIENCE: IssueAudience = "operator";
