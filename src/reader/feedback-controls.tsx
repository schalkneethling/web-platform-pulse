import { useEffect, useRef, useState } from "react";
import {
  clearFeedback,
  setFeedback,
  type Feedback,
  type ReasonKind,
  type Verdict,
} from "./issue-reader-source.ts";
import { SaveStatusLine } from "./save-status.tsx";
import { getCuratorClient } from "./supabase.ts";
import { useSaver } from "./use-saver.ts";

/** The database caps a comment at 2000 characters (migration 12); this only
 * stops typing at the limit, and the database remains the authority. */
const COMMENT_MAX_LENGTH = 2000;

/** What is on screen for one event: the vote, and the reason and comment that
 * only a "Not useful" or a "Should have been included" carries. */
interface Shown {
  verdict: Verdict | null;
  reasonKind: ReasonKind | null;
  comment: string;
}

const none: Shown = { verdict: null, reasonKind: null, comment: "" };

const shownFrom = (feedback: Feedback | null): Shown =>
  feedback === null
    ? none
    : { verdict: feedback.verdict, reasonKind: feedback.reasonKind, comment: feedback.comment };

/** Compared and stored trimmed, because the database stores a trimmed comment. */
const normalised = (shown: Shown): Shown => ({ ...shown, comment: shown.comment.trim() });

const sameFeedback = (a: Shown, b: Shown): boolean =>
  a.verdict === b.verdict && a.reasonKind === b.reasonKind && a.comment === b.comment;

/**
 * The state and the saving of one event's feedback.
 *
 * As in `CurationItem`, there are two copies of each value on purpose. `shown`
 * drives what is drawn. `wanted` is what the operator last asked for and
 * `saved` is what the database is known to hold; a queued write compares them
 * when its turn comes, so two quick presses never send a write for a state the
 * next press already replaced. Nothing here remounts the controls, so keyboard
 * focus stays on the control that was used.
 *
 * Changing the vote starts from an empty reason and comment, so "Not useful" is
 * saved with none and "Useful" drops what a "Not useful" held. A write that
 * changes the vote and fails puts the vote back to what is saved, unless the
 * operator has asked for something else since, in which case the queued write
 * for that request decides; a write that only carries a reason or a comment and
 * fails keeps what was typed.
 */
const useFeedback = (
  issueId: string,
  eventId: string,
  initial: Feedback | null,
  onSaved: (eventId: string, verdict: Verdict | null) => void,
  onPending: (eventId: string, pending: boolean) => void,
) => {
  const [shown, setShown] = useState<Shown>(() => shownFrom(initial));
  const [savedShown, setSavedShown] = useState<Shown>(() => normalised(shownFrom(initial)));
  const wanted = useRef<Shown>(shownFrom(initial));
  const saved = useRef<Shown>(normalised(shownFrom(initial)));
  const { status, save } = useSaver();

  // Changes that would be lost by leaving: a write in flight, or reason or
  // comment text on screen that differs from what is saved.
  const detailsUnsaved =
    shown.verdict !== null &&
    shown.verdict === savedShown.verdict &&
    (shown.reasonKind !== savedShown.reasonKind || shown.comment.trim() !== savedShown.comment);
  const pending = status.kind === "saving" || detailsUnsaved;
  useEffect(() => {
    onPending(eventId, pending);
    return () => onPending(eventId, false);
  }, [pending]);

  const show = (next: Shown) => {
    wanted.current = next;
    setShown(next);
  };

  const sync = () =>
    save(() => {
      const goal = normalised(wanted.current);
      if (sameFeedback(goal, saved.current)) return null;
      return async () => {
        const client = getCuratorClient();
        const hasDetails = goal.verdict === "down" || goal.verdict === "missed";
        const result =
          goal.verdict === null
            ? await clearFeedback(client, issueId, eventId)
            : await setFeedback(client, issueId, eventId, {
                verdict: goal.verdict,
                reasonKind: goal.verdict === "down" ? goal.reasonKind : null,
                // "Useful" sends no comment, so a comment typed under
                // "Not useful" is dropped with the vote it explained.
                comment: hasDetails && goal.comment !== "" ? goal.comment : null,
              });
        if (result.ok) {
          saved.current = goal;
          setSavedShown(goal);
          onSaved(eventId, goal.verdict);
          return result;
        }
        if (goal.verdict === saved.current.verdict) return result;
        // The operator has pressed again since this write started, so what is
        // wanted is no longer this goal. Reverting would overwrite that press
        // before its queued write could read it; that write runs next and
        // reports its own outcome.
        if (!sameFeedback(normalised(wanted.current), goal)) return result;
        // The vote is not what the database holds, and a button must not claim
        // a state it does not. Put it back, with the reason and comment it had.
        show(saved.current);
        return { ...result, reverted: true };
      };
    });

  /** Pressing the pressed button again withdraws the vote. */
  const vote = (verdict: Verdict) => {
    show({
      verdict: wanted.current.verdict === verdict ? null : verdict,
      reasonKind: null,
      comment: "",
    });
    sync();
  };

  return {
    shown,
    status,
    vote,
    chooseReason: (reasonKind: ReasonKind) => {
      show({ ...wanted.current, reasonKind });
      sync();
    },
    typeComment: (comment: string) => show({ ...wanted.current, comment }),
    saveComment: sync,
  };
};

interface SharedProps {
  issueId: string;
  eventId: string;
  title: string;
  feedback: Feedback | null;
  /** Called after a write succeeded, with the verdict the database now holds. */
  onSaved: (eventId: string, verdict: Verdict | null) => void;
  /** Called when this event gains or loses changes that are not saved yet. */
  onPending: (eventId: string, pending: boolean) => void;
}

interface VoteButtonProps {
  pressed: boolean;
  label: string;
  /** Decorative; the label carries the meaning. */
  symbol: string;
  onPress: () => void;
  id?: string;
}

const VoteButton = ({ pressed, label, symbol, onPress, id }: VoteButtonProps) => (
  <button className="feedback__vote" type="button" id={id} aria-pressed={pressed} onClick={onPress}>
    <span aria-hidden="true">{symbol}</span> {label}
  </button>
);

const CommentField = ({
  id,
  label,
  value,
  onChange,
  onBlur,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) => (
  <div className="curation__field">
    <label htmlFor={id}>{label}</label>
    <textarea
      id={id}
      rows={3}
      maxLength={COMMENT_MAX_LENGTH}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
      onBlur={onBlur}
    />
  </div>
);

/** The two buttons on an included item, and what "Not useful" asks. */
export const ItemFeedback = ({
  issueId,
  eventId,
  title,
  feedback,
  onSaved,
  onPending,
}: SharedProps) => {
  const { shown, status, vote, chooseReason, typeComment, saveComment } = useFeedback(
    issueId,
    eventId,
    feedback,
    onSaved,
    onPending,
  );
  const statusId = `feedback-status-${eventId}`;

  return (
    <fieldset className="feedback" aria-describedby={statusId}>
      <legend className="visually-hidden">Feedback on {title}</legend>
      <div className="feedback__votes">
        <VoteButton
          pressed={shown.verdict === "up"}
          label="Useful"
          symbol="👍"
          onPress={() => vote("up")}
        />
        <VoteButton
          pressed={shown.verdict === "down"}
          label="Not useful"
          symbol="👎"
          onPress={() => vote("down")}
        />
      </div>
      {shown.verdict === "down" && (
        <>
          <fieldset className="feedback__reasons">
            <legend>What was the problem? (optional)</legend>
            <div className="feedback__reason">
              <input
                type="radio"
                id={`reason-item-${eventId}`}
                name={`reason-${eventId}`}
                checked={shown.reasonKind === "item"}
                onChange={() => chooseReason("item")}
              />
              <label htmlFor={`reason-item-${eventId}`}>
                The item should not have been included
              </label>
            </div>
            <div className="feedback__reason">
              <input
                type="radio"
                id={`reason-writeup-${eventId}`}
                name={`reason-${eventId}`}
                checked={shown.reasonKind === "writeup"}
                onChange={() => chooseReason("writeup")}
              />
              <label htmlFor={`reason-writeup-${eventId}`}>The write-up was not useful</label>
            </div>
          </fieldset>
          <CommentField
            id={`comment-${eventId}`}
            label="Why was this not useful?"
            value={shown.comment}
            onChange={typeComment}
            onBlur={saveComment}
          />
        </>
      )}
      <SaveStatusLine id={statusId} status={status} revertedControl="button" />
    </fieldset>
  );
};

/** The one button on an event the curator left out. */
export const MissedFeedback = ({
  issueId,
  eventId,
  title,
  feedback,
  onSaved,
  onPending,
  buttonId,
}: SharedProps & { buttonId: string }) => {
  const { shown, status, vote, typeComment, saveComment } = useFeedback(
    issueId,
    eventId,
    feedback,
    onSaved,
    onPending,
  );
  const statusId = `feedback-status-${eventId}`;

  return (
    <fieldset className="feedback" aria-describedby={statusId}>
      <legend className="visually-hidden">Feedback on {title}</legend>
      <div className="feedback__votes">
        <VoteButton
          id={buttonId}
          pressed={shown.verdict === "missed"}
          label="Should have been included"
          symbol="➕"
          onPress={() => vote("missed")}
        />
      </div>
      {shown.verdict === "missed" && (
        <CommentField
          id={`comment-${eventId}`}
          label="Why should this have been included?"
          value={shown.comment}
          onChange={typeComment}
          onBlur={saveComment}
        />
      )}
      <SaveStatusLine id={statusId} status={status} revertedControl="button" />
    </fieldset>
  );
};
