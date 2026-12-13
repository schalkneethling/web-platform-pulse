import { safeHttpUrl } from "../core/provenance.ts";
import { groupBySection, isUnannotated } from "../core/issue.ts";
import type { IssueItemView, IssueView } from "../store/issue.ts";
import {
  escapeHtml,
  unsubscribeFooterHtml,
  unsubscribeFooterText,
  type EmailContent,
} from "./email.ts";

export interface IssueEmailOptions {
  /** The recipient's own unsubscribe page. */
  unsubscribeLink: string;
  /**
   * Where "Read the full issue" goes: the issue's page for a sent issue, the
   * curation page for a preview, because a draft has no issue page.
   */
  readLink: string;
  /** True only for the operator's read-through; the sent issue never carries the banner. */
  preview: boolean;
}

const PREVIEW_WARNING =
  "No included item has a note yet, so the issue page would read as a changelog. The email does not show notes: they appear on the issue page.";

const PREVIEW_NOTICE = "This is a preview for the operator. It has not been sent to subscribers.";

/** How many items the email names. The rest are one sentence and a link. */
const HIGHLIGHT_LIMIT = 5;

/**
 * The intro is plain text. A blank line starts a new paragraph and
 * a single newline stays a line break; nothing else is interpreted, so neither
 * Markdown nor HTML can pass through.
 */
const paragraphs = (value: string): string[] =>
  value
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");

const paragraphsHtml = (value: string): string[] =>
  paragraphs(value).map(
    (paragraph) => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br />")}</p>`,
  );

const highlightHtml = (item: IssueItemView): string => {
  const first = item.event.provenance[0];
  const url = first ? safeHttpUrl(first.url) : null;
  const title = escapeHtml(item.event.title);
  return `    <li class="issue-highlight">${url ? `<a href="${escapeHtml(url)}">${title}</a>` : title}</li>`;
};

const highlightText = (item: IssueItemView): string => {
  const first = item.event.provenance[0];
  const url = first ? safeHttpUrl(first.url) : null;
  return [`- ${item.event.title}`, ...(url ? [`  ${url}`] : [])].join("\n");
};

/**
 * The items the email names: the lead section's first, in position order, then
 * the others in section and position order, up to the limit. `groupBySection`
 * puts the lead first and keeps input order inside a section, so sorting by
 * position beforehand gives exactly that.
 */
const highlightsOf = (items: IssueItemView[]): IssueItemView[] =>
  groupBySection([...items].sort((a, b) => a.position - b.position))
    .flatMap((group) => group.items)
    .slice(0, HIGHLIGHT_LIMIT);

const moreSentence = (more: number): string =>
  `The full issue has ${more} more ${more === 1 ? "item" : "items"}.`;

/**
 * Styled inline, because mail clients drop most `<style>` blocks. A solid,
 * padded block with white text on a dark blue is the one thing in the email
 * that looks like a control.
 */
const READ_LINK_STYLE =
  "display:inline-block;padding:0.75em 1.25em;background:#1d4ed8;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:4px";

/**
 * The weekly issue as an email: a short notification. It carries the title,
 * the intro, up to five highlights and a link to read the rest, because the
 * operator reads and rates the issue on its own page, not in the mail. Only
 * included items count. The preview adds a banner when no included item has a
 * note, and both bodies and the subject carry a `[Preview]` marking; the sent
 * email never contains either. A preview's link is labelled for what it opens,
 * the draft, because it is not the issue.
 */
export const renderIssueEmail = (
  issue: Pick<IssueView, "number" | "title" | "intro">,
  allItems: IssueItemView[],
  { unsubscribeLink, readLink, preview }: IssueEmailOptions,
): EmailContent => {
  const items = allItems.filter((item) => item.included);
  const title = issue.title.trim();
  const heading =
    title === "" ? `Platform Pulse #${issue.number}` : `Platform Pulse #${issue.number}: ${title}`;
  const subject = preview ? `[Preview] ${heading}` : heading;
  const warn = preview && isUnannotated(items);
  const highlights = highlightsOf(items);
  const more = items.length - highlights.length;
  const readLabel = preview ? "Open the draft to review it" : "Read the full issue";

  const html = [
    ...(warn
      ? [
          `<p class="issue-preview-banner" role="note" style="border:2px solid #b45309;padding:0.75em"><strong>Preview.</strong> ${escapeHtml(PREVIEW_WARNING)}</p>`,
        ]
      : []),
    `<h1>${escapeHtml(heading)}</h1>`,
    ...paragraphsHtml(issue.intro).map((line) => `  ${line}`),
    ...(highlights.length > 0
      ? [
          "  <h2>Highlights</h2>",
          "  <ul>",
          ...highlights.map(highlightHtml),
          "  </ul>",
          ...(more > 0 ? [`  <p>${moreSentence(more)}</p>`] : []),
        ]
      : []),
    `  <p style="font-size:1.25em"><a href="${escapeHtml(readLink)}" style="${READ_LINK_STYLE}">${readLabel}</a></p>`,
    unsubscribeFooterHtml(unsubscribeLink),
  ].join("\n");

  const text = [
    // Every preview is marked in the plain-text body, like its subject, so a
    // text-only mail client cannot show a preview as if it had been sent. The
    // un-annotated warning, when it applies, is the marker's sentence.
    ...(preview ? [`[Preview] ${warn ? PREVIEW_WARNING : PREVIEW_NOTICE}`, ""] : []),
    heading,
    ...(paragraphs(issue.intro).length > 0 ? ["", paragraphs(issue.intro).join("\n\n")] : []),
    ...(highlights.length > 0
      ? [
          "",
          "Highlights",
          highlights.map(highlightText).join("\n"),
          ...(more > 0 ? ["", moreSentence(more)] : []),
        ]
      : []),
    "",
    `${readLabel}: ${readLink}`,
    "",
    unsubscribeFooterText(unsubscribeLink),
  ].join("\n");

  return { subject, text, html };
};
