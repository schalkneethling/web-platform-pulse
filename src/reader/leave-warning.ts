import { useEffect, useState } from "react";

/**
 * Asks the browser to confirm before the page is closed, reloaded or left,
 * while `pending` is true, and not at all otherwise.
 *
 * The handler is registered only while something is pending. Some browsers
 * will not keep a page that has a `beforeunload` listener for instant back and
 * forward navigation, so a page that always held one would pay that cost for
 * no reason. Calling `preventDefault()` is how the HTML standard asks for the
 * prompt; the older `returnValue` assignment is marked deprecated in the DOM
 * typings. The browser shows its own wording, which a page cannot change.
 */
export const useLeaveWarning = (pending: boolean): void => {
  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);
};

/**
 * Tracks which field groups of a page have changes that are not saved yet, and
 * warns before the page is left while any does. A group reports itself by an
 * id of its own and withdraws the report when it has nothing pending or goes
 * away.
 */
export const usePendingGroups = (): ((id: string, pending: boolean) => void) => {
  const [pendingGroups, setPendingGroups] = useState<ReadonlySet<string>>(new Set());
  useLeaveWarning(pendingGroups.size > 0);
  return (id, pending) =>
    setPendingGroups((current) => {
      if (current.has(id) === pending) return current;
      const next = new Set(current);
      if (pending) next.add(id);
      else next.delete(id);
      return next;
    });
};
