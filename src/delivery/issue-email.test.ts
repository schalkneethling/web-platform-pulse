import { describe, expect, it } from "vite-plus/test";
import type { IssueItemView } from "../store/issue.ts";
import type { ChangeEvent } from "../core/types.ts";
import { renderIssueEmail } from "./issue-email.ts";

const LINK = "https://pulse.example.com/unsubscribe?token=abc";
const READ = "https://pulse.example.com/issues/4";

const event = (title: string, url = "https://example.com/a", sourceId = "web-features") =>
  ({
    id: title,
    type: "baseline-change",
    title,
    provenance: [{ sourceId, url, title: "p", observedAt: "2026-01-01T00:00:00Z" }],
  }) as unknown as ChangeEvent;

const item = (
  title: string,
  section: IssueItemView["section"],
  overrides: Partial<IssueItemView> = {},
): IssueItemView => ({
  position: 1,
  section,
  note: null,
  rationale: null,
  included: true,
  event: event(title),
  ...overrides,
});

const issue = { number: 4, title: "Anchor positioning lands", intro: "A busy week." };
const render = (
  items: IssueItemView[],
  options: { preview?: boolean; issue?: typeof issue; readLink?: string } = {},
) =>
  renderIssueEmail(options.issue ?? issue, items, {
    unsubscribeLink: LINK,
    readLink: options.readLink ?? READ,
    preview: options.preview ?? false,
  });

/** The titles in the Highlights list, in the order the HTML lists them. */
const highlightTitles = (html: string): string[] =>
  [...html.matchAll(/<li class="issue-highlight">(?:<a [^>]*>)?([^<]*)/g)].map(
    (match) => match[1]!,
  );

describe("renderIssueEmail", () => {
  it("is a short notification: title, intro, highlights and a link, not the issue", () => {
    const { html, text } = render([
      item("Lead item", "lead", { note: "A note that stays on the issue page." }),
      item("Shipped item", "shipped"),
    ]);
    expect(html).toContain("<h1>Platform Pulse #4: Anchor positioning lands</h1>");
    expect(html).toContain("<p>A busy week.</p>");
    expect(html).toContain("<h2>Highlights</h2>");
    expect(html).not.toContain("A note that stays on the issue page.");
    expect(text).not.toContain("A note that stays on the issue page.");
    // The issue's own section headings are not repeated in the email.
    expect(html).not.toContain("<h2>Lead</h2>");
    expect(text).not.toContain("# Lead");
  });

  it("links the full issue prominently in both bodies, under the reader's base URL", () => {
    const { html, text } = render([item("A", "shipped")]);
    expect(html).toContain(`<a href="${READ}"`);
    expect(html).toContain(">Read the full issue</a>");
    // Prominent: a block-level call to action with its own styling, in an
    // inline style because mail clients drop most `<style>` blocks.
    expect(html).toMatch(
      /<a href="[^"]*"[^>]*style="[^"]*display:inline-block[^"]*"[^>]*>Read the full issue/,
    );
    expect(text).toContain(`Read the full issue: ${READ}`);
  });

  it("lists at most five highlights, the lead section first, then the rest by section and position", () => {
    const items = [
      item("Voice 1", "voices", { position: 1 }),
      item("Watch 2", "watch", { position: 2 }),
      item("Shipped 3", "shipped", { position: 3 }),
      item("Lead 5", "lead", { position: 5 }),
      item("Shipped 4", "shipped", { position: 4 }),
      item("Lead 0", "lead", { position: 0 }),
      item("Watch 6", "watch", { position: 6 }),
    ];
    const { html, text } = render(items);
    expect(highlightTitles(html)).toEqual([
      "Lead 0",
      "Lead 5",
      "Shipped 3",
      "Shipped 4",
      "Watch 2",
    ]);
    expect(text).toContain("- Lead 0\n");
    expect(text).not.toContain("Watch 6");
    expect(text).not.toContain("Voice 1");
    expect(html).not.toContain("Watch 6");
  });

  it("says how many more items the full issue has, only when there are more", () => {
    const six = Array.from({ length: 6 }, (_, index) =>
      item(`Item ${index}`, "shipped", { position: index }),
    );
    const seven = [...six, item("Item 6", "shipped", { position: 6 })];
    expect(render(six).html).toContain("The full issue has 1 more item.");
    expect(render(six).text).toContain("The full issue has 1 more item.");
    expect(render(seven).html).toContain("The full issue has 2 more items.");
    expect(render(seven).text).toContain("The full issue has 2 more items.");

    const five = six.slice(0, 5);
    expect(render(five).html).not.toContain("more item");
    expect(render(five).text).not.toContain("more item");
    expect(render([item("Only", "lead")]).text).not.toContain("more item");
  });

  it("omits the Highlights heading when there is nothing to list", () => {
    const { html, text } = render([], { preview: false });
    expect(html).not.toContain("Highlights");
    expect(text).not.toContain("Highlights");
    expect(html).toContain(">Read the full issue</a>");
  });

  it("counts only included items, in the list and in the more-items sentence", () => {
    const { html, text } = render([
      item("Kept", "shipped"),
      item("Dropped", "watch", { included: false }),
    ]);
    expect(highlightTitles(html)).toEqual(["Kept"]);
    expect(html).not.toContain("Dropped");
    expect(text).not.toContain("Dropped");
    expect(html).not.toContain("more item");
  });

  it("links a highlight to its first provenance URL and puts no other source in the email", () => {
    const { html, text } = render([
      item("Grid thing", "shipped", {
        event: {
          ...event("Grid thing", "https://example.com/first"),
          provenance: [
            {
              sourceId: "web-features",
              url: "https://example.com/first",
              title: "a",
              observedAt: "",
            },
            {
              sourceId: "chrome-status",
              url: "https://example.com/second",
              title: "b",
              observedAt: "",
            },
          ],
        },
      }),
    ]);
    expect(html).toContain('<a href="https://example.com/first">Grid thing</a>');
    expect(html).not.toContain("https://example.com/second");
    expect(text).toContain("  https://example.com/first");
    expect(text).not.toContain("web-features");
  });

  it("escapes the title, intro and highlight titles", () => {
    const { html, subject } = render([item("<b>bold</b>", "shipped")], {
      issue: { number: 1, title: "<img src=x onerror=1>", intro: "<script>1</script>" },
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(subject).toContain("<img src=x onerror=1>");
  });

  it("escapes the link it is given", () => {
    const { html } = render([], { readLink: 'https://x.example/issues/1?a=1&b="2"' });
    expect(html).toContain('href="https://x.example/issues/1?a=1&amp;b=&quot;2&quot;"');
  });

  it.each(["javascript:alert(1)", "data:text/html,hi", "ftp://example.com/x", "not a url"])(
    "does not turn %s into a link",
    (url) => {
      const { html, text } = render([
        item("Odd source", "shipped", { event: event("Odd source", url) }),
      ]);
      expect(html).not.toContain(`href="${url}"`);
      expect(html).not.toMatch(/href="(javascript|data|ftp):/);
      expect(html).toContain("Odd source");
      expect(text).not.toContain(url);
    },
  );

  it("renders blank-line separated paragraphs for the intro", () => {
    const { html, text } = render([], {
      issue: { number: 1, title: "", intro: "Intro one.\n\n\nIntro two.\nsame paragraph." },
    });
    expect(html).toContain("<p>Intro one.</p>");
    expect(html).toContain("<p>Intro two.<br />same paragraph.</p>");
    expect(text).toContain("Intro one.\n\nIntro two.\nsame paragraph.");
  });

  it("leaves the intro out when there is none", () => {
    const { html, text } = render([item("A", "shipped")], {
      issue: { number: 4, title: "T", intro: "  \n " },
    });
    expect(html).not.toMatch(/<p><\/p>/);
    expect(text).toBe(
      [
        "Platform Pulse #4: T",
        "",
        "Highlights",
        "- A",
        "  https://example.com/a",
        "",
        `Read the full issue: ${READ}`,
        "",
        `Unsubscribe from Platform Pulse: ${LINK}`,
      ].join("\n"),
    );
  });

  it("builds the subject with and without a title", () => {
    expect(render([]).subject).toBe("Platform Pulse #4: Anchor positioning lands");
    expect(render([], { issue: { number: 4, title: "  ", intro: "x" } }).subject).toBe(
      "Platform Pulse #4",
    );
  });

  it("shows the banner and subject prefix only in a preview with no annotated item", () => {
    const bare = [item("A", "shipped")];
    const preview = render(bare, { preview: true });
    expect(preview.subject).toBe("[Preview] Platform Pulse #4: Anchor positioning lands");
    expect(preview.html).toContain("issue-preview-banner");
    expect(preview.text).toContain("[Preview]");
    // The banner says what is true: the draft has items without a note, and the
    // email does not show notes, so it must not tell the reader to add them here.
    expect(preview.html).toContain("No included item has a note yet");
    expect(preview.html).toContain("The email does not show notes");
    expect(preview.html).not.toContain("Add a sentence");
    expect(preview.text).not.toContain("Add a sentence");

    const published = render(bare);
    expect(published.html).not.toContain("issue-preview-banner");
    expect(published.subject.startsWith("[Preview]")).toBe(false);

    const annotated = render([item("A", "shipped", { note: "Why it matters." })], {
      preview: true,
    });
    expect(annotated.html).not.toContain("issue-preview-banner");
    expect(annotated.subject).toBe("[Preview] Platform Pulse #4: Anchor positioning lands");
  });

  it("prefixes the subject in every preview and never in the sent issue", () => {
    const heading = "Platform Pulse #4: Anchor positioning lands";
    const cases: IssueItemView[][] = [
      [],
      [item("A", "shipped")],
      [item("A", "shipped", { note: "Why it matters." })],
    ];
    for (const items of cases) {
      expect(render(items, { preview: true }).subject).toBe(`[Preview] ${heading}`);
      expect(render(items).subject).toBe(heading);
    }
  });

  it("marks the plain-text body of every preview and never of the sent issue", () => {
    const cases: IssueItemView[][] = [
      [],
      [item("A", "shipped")],
      [item("A", "shipped", { note: "Why it matters." })],
    ];
    for (const items of cases) {
      expect(render(items, { preview: true }).text.startsWith("[Preview]")).toBe(true);
      expect(render(items).text).not.toContain("[Preview]");
    }
  });

  it("gives a preview the same short shape, with the link it was handed", () => {
    const curate = "https://pulse.example.com/curate";
    const { html, text } = render([item("A", "shipped")], { preview: true, readLink: curate });
    expect(html).toContain("<h2>Highlights</h2>");
    expect(html).toContain(`<a href="${curate}"`);
    expect(html).not.toContain(READ);
    expect(text).toContain(curate);
    expect(text).not.toContain(READ);
  });

  it("carries the unsubscribe link in both bodies", () => {
    const { html, text } = render([item("A", "shipped")]);
    expect(html).toContain(`<a href="${LINK}">Unsubscribe</a>`);
    expect(text).toContain(LINK);
  });
});
