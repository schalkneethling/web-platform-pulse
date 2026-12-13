import { useEffect, useRef, useState } from "react";
import { formatUtcDate } from "../core/dates.ts";
import { SECTION_LABELS } from "../core/issue.ts";
import { ItemFeedback, MissedFeedback } from "./feedback-controls.tsx";
import {
  fetchReview,
  type NotIncludedEvent,
  type Review,
  type ReviewItem,
  type ReviewState,
  type Verdict,
} from "./issue-reader-source.ts";
import { browserPathStorage, forgetRememberedIssuePath, rememberIssuePath } from "./issue-path.ts";
import { usePendingGroups } from "./leave-warning.ts";
import { SignOut, useSignedIn } from "./operator-session.tsx";
import { EVENTS_PER_PAGE } from "./paging.ts";
import { getCuratorClient } from "./supabase.ts";
import { TAGLINE } from "./tagline.ts";

type LoadState = { status: "loading" } | { status: "error" } | ReviewState;

/** What the page's first live region says: only the states that have no content of their own. */
const loadStatusText = (state: LoadState): string => {
  switch (state.status) {
    case "loading":
      return "Loading…";
    case "error":
      return "The issue could not be loaded. Reload to try again.";
    default:
      return "";
  }
};

const SignIn = ({ path }: { path: string }) => {
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    // Google returns to /curate, the only address the project allows (see
    // issue-path.ts), so this page's path is left behind for /curate to read.
    rememberIssuePath(browserPathStorage(), path);
    const { error: failure } = await getCuratorClient().auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/curate` },
    });
    if (failure) {
      // Nothing was started, so nothing should send the operator here later.
      forgetRememberedIssuePath(browserPathStorage());
      setError(failure.message);
    }
  };

  return (
    <>
      <p>Sign in with the operator's Google account to read and rate this issue.</p>
      <button className="button" type="button" onClick={signIn}>
        Sign in with Google
      </button>
      <p className={`curation__status${error ? " curation__status--failed" : ""}`} role="status">
        {error ? `Sign-in did not start: ${error}` : ""}
      </p>
    </>
  );
};

/** The intro is plain text: a blank line starts a paragraph, as in the email. */
const paragraphs = (value: string): string[] =>
  value
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");

const EventHeading = ({ event }: { event: ReviewItem | NotIncludedEvent }) => (
  <>
    <h4 className="review-item__title">
      {event.href ? (
        <a className="curation-item__link" href={event.href}>
          {event.title}
        </a>
      ) : (
        event.title
      )}
    </h4>
    {event.source && <p className="review-item__source">{event.source}</p>}
  </>
);

interface ReviewProps {
  review: Review;
}

/**
 * The published issue and the operator's feedback on it.
 *
 * Both lists are ordered once, when the issue loads (see `toReview`), and
 * only "Show more" changes what is listed. A vote never moves an item: a row
 * that jumped when it was rated would take the keyboard focus with it.
 */
const IssueReview = ({ review }: ReviewProps) => {
  const [limit, setLimit] = useState(EVENTS_PER_PAGE);
  const revealed = useRef<string | null>(null);
  const reportPending = usePendingGroups();

  // The verdicts the database holds for the included items, for the count.
  // Seeded from the load and updated only after a write succeeded.
  const [ratings, setRatings] = useState<Record<string, Verdict | null>>(() =>
    Object.fromEntries(
      review.sections.flatMap((group) =>
        group.items.map((item) => [item.eventId, item.feedback?.verdict ?? null]),
      ),
    ),
  );
  const rated = Object.values(ratings).filter((verdict) => verdict !== null).length;
  const onItemSaved = (eventId: string, verdict: Verdict | null) =>
    setRatings((current) => ({ ...current, [eventId]: verdict }));

  const visible = review.notIncluded.slice(0, limit);
  const hidden = review.notIncluded.length - visible.length;

  const showMore = () => {
    // Keyboard focus moves to the first event the press revealed: the button
    // disappears when nothing is left, and focus on a removed element is lost.
    revealed.current = review.notIncluded[limit]?.eventId ?? null;
    setLimit(limit + EVENTS_PER_PAGE);
  };

  useEffect(() => {
    if (revealed.current === null) return;
    document.getElementById(`missed-${revealed.current}`)?.focus();
    revealed.current = null;
  }, [limit]);

  const heading =
    review.title.trim() === ""
      ? `Issue #${review.number}`
      : `Issue #${review.number}: ${review.title.trim()}`;

  return (
    <article className="issue" aria-labelledby="issue-heading">
      <header className="issue__header">
        <h2 className="issue__title" id="issue-heading">
          {heading}
        </h2>
        {/* The masthead leaves its tagline out on this page (see App), so the
            sentence is said once, with the dates this issue covers. */}
        <p className="issue__standfirst">
          {TAGLINE} between{" "}
          <time dateTime={review.windowStart}>{formatUtcDate(review.windowStart)}</time> and{" "}
          <time dateTime={review.windowEnd}>{formatUtcDate(review.windowEnd)}</time>.
        </p>
        {paragraphs(review.intro).map((paragraph) => (
          <p className="issue__intro" key={paragraph}>
            {paragraph}
          </p>
        ))}
      </header>
      {/* Present from the first render of the article and only ever given
          different text, so the count is announced when it changes. */}
      <p className="curation__count" role="status">
        You have rated {rated} of {review.itemCount} items.
      </p>
      {review.itemCount === 0 && <p>This issue has no items.</p>}
      {review.sections.map((group) => (
        <section
          key={group.section}
          className="issue__section"
          aria-labelledby={`section-${group.section}`}
        >
          <h3 className="issue__section-title" id={`section-${group.section}`}>
            {SECTION_LABELS[group.section]}
          </h3>
          <ol className="curation__items">
            {group.items.map((item) => (
              <li className="review-item" key={item.eventId}>
                <EventHeading event={item} />
                {item.note !== "" && <p className="review-item__note">{item.note}</p>}
                {item.rationale.trim() !== "" && (
                  <p className="review-item__rationale">
                    <span className="review-item__rationale-label">Why this was picked:</span>{" "}
                    {item.rationale}
                  </p>
                )}
                <ItemFeedback
                  issueId={review.id}
                  eventId={item.eventId}
                  title={item.title}
                  feedback={item.feedback}
                  onSaved={onItemSaved}
                  onPending={reportPending}
                />
              </li>
            ))}
          </ol>
        </section>
      ))}
      <section className="issue__section" aria-labelledby="not-included-heading">
        <h3 className="issue__section-title" id="not-included-heading">
          Not included this week
        </h3>
        {review.notIncluded.length === 0 ? (
          <p>No other events were observed in this window.</p>
        ) : (
          <>
            <p className="curation__shown" role="status">
              Showing {visible.length} of {review.notIncluded.length} events from this window that
              are not in the issue, most significant first.
            </p>
            <ol className="curation__items">
              {visible.map((event) => (
                <li className="review-item" key={event.eventId}>
                  <EventHeading event={event} />
                  <MissedFeedback
                    issueId={review.id}
                    eventId={event.eventId}
                    title={event.title}
                    feedback={event.feedback}
                    buttonId={`missed-${event.eventId}`}
                    onSaved={() => {}}
                    onPending={reportPending}
                  />
                </li>
              ))}
            </ol>
            {hidden > 0 && (
              <button className="button" type="button" onClick={showMore}>
                Show {Math.min(EVENTS_PER_PAGE, hidden)} more ({hidden} not shown)
              </button>
            )}
          </>
        )}
      </section>
    </article>
  );
};

/**
 * The operator's page for one published issue (/issues/<number>). Which of its
 * states shows is decided by the database's answer (see `fetchReview`), and
 * the page holds no access rule of its own: a stranger, a draft and a number
 * that does not exist all read as rows the database does not return.
 */
export const IssuePage = ({ number }: { number: number }) => {
  const signedIn = useSignedIn();
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    if (signedIn === null) return;
    let cancelled = false;
    // A new load is a new question, so the old answer must not stay on screen.
    setState({ status: "loading" });
    fetchReview(getCuratorClient(), number)
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, number]);

  return (
    <div className="reader__issue">
      {/* One live region for the load, present from the first render and only
          ever given different text, as on /curate. */}
      <p className="reader__status" role="status">
        {loadStatusText(state)}
      </p>
      {state.status === "ready" ? (
        // Keyed by the issue, so a different number never inherits another
        // issue's unsaved text or open reasons.
        <>
          <IssueReview key={state.review.id} review={state.review} />
          <SignOut />
        </>
      ) : (
        <section aria-labelledby="issue-page-heading">
          <h2 className="reader__curate-title" id="issue-page-heading">
            Issue #{number}
          </h2>
          {state.status === "signed-out" && <SignIn path={`/issues/${number}`} />}
          {state.status === "not-operator" && (
            <>
              <p>This account is not the operator.</p>
              <SignOut />
            </>
          )}
          {state.status === "not-found" && (
            <>
              <p>Issue #{number} was not found, or it has not been published yet.</p>
              <SignOut />
            </>
          )}
        </section>
      )}
    </div>
  );
};
