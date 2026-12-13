import { useEffect, useState } from "react";
import { CurationEditor } from "./curation-editor.tsx";
import { fetchCuration, type CurationState } from "./issue-source.ts";
import { takeRememberedIssuePath, browserPathStorage } from "./issue-path.ts";
import { SignOut, useSignedIn } from "./operator-session.tsx";
import { getCuratorClient } from "./supabase.ts";

type LoadState = { status: "loading" } | { status: "error" } | CurationState;

/** What the page's live region says: only the two states that have no content of their own. */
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

const SignIn = () => {
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    const { error: failure } = await getCuratorClient().auth.signInWithOAuth({
      provider: "google",
      // Back to this page, which completes the sign-in when it loads.
      options: { redirectTo: `${window.location.origin}/curate` },
    });
    if (failure) setError(failure.message);
  };

  return (
    <>
      <p>Sign in with the operator's Google account to curate the weekly issue.</p>
      <button className="button" type="button" onClick={signIn}>
        Sign in with Google
      </button>
      <p className={`curation__status${error ? " curation__status--failed" : ""}`} role="status">
        {error ? `Sign-in did not start: ${error}` : ""}
      </p>
    </>
  );
};

/**
 * The operator's curation page (/curate). Which of its states shows is
 * decided by the database's answer (see `fetchCuration`), never by anything
 * the browser knows about the account: a signed-in stranger is shown the same
 * "not the operator" message whatever they edit in local storage, and could
 * read and write nothing even if they forced the form open.
 */
export const Curate = () => {
  const signedIn = useSignedIn();
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    // The issue page cannot sign in on its own path, because the redirect
    // allow-list holds only /curate, so it leaves its path behind (see
    // issue-path.ts). Once a session exists, the operator goes back to it.
    if (signedIn !== true) return;
    const remembered = takeRememberedIssuePath(browserPathStorage());
    if (remembered !== null) window.location.replace(remembered);
  }, [signedIn]);

  useEffect(() => {
    if (signedIn === null) return;
    let cancelled = false;
    // A new load is a new question, so the old answer must not stay on screen.
    setState({ status: "loading" });
    fetchCuration(getCuratorClient())
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  return (
    <section className="reader__curate" aria-labelledby="curate-heading">
      <h2 className="reader__curate-title" id="curate-heading">
        Curate the weekly issue
      </h2>
      {/* One live region for the whole page, present from the first render and
          only ever given different text. A region that is inserted already
          holding its message is not announced, so the error cannot arrive in a
          new element. */}
      <p className="reader__status" role="status">
        {loadStatusText(state)}
      </p>
      {state.status === "signed-out" && <SignIn />}
      {state.status === "not-operator" && (
        <>
          <p>This account is not the operator.</p>
          <p>
            If it should be, run <code>vp run pulse operator link</code> with this account's user
            id, then reload this page:
          </p>
          <p>
            <code className="curation__user-id">{state.userId}</code>
          </p>
          <SignOut />
        </>
      )}
      {state.status === "no-draft" && (
        <>
          <p>
            There is no draft issue. Open one with <code>vp run pulse issue open</code>, then reload
            this page.
          </p>
          <SignOut />
        </>
      )}
      {state.status === "draft" && (
        <>
          <CurationEditor draft={state.draft} />
          <SignOut />
        </>
      )}
    </section>
  );
};
