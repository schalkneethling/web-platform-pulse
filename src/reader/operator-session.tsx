import { useEffect, useState } from "react";
import { getCuratorClient } from "./supabase.ts";

/** Whether the curator client holds a session, or null until it has said. */
export const useSignedIn = (): boolean | null => {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => {
    // Registering the listener is also what makes supabase-js report the
    // session it recovered from storage or from the Google redirect: the
    // callback is first called with INITIAL_SESSION once that has finished.
    // Only whether a session exists is kept. The SDK also announces SIGNED_IN
    // when a tab regains focus, and acting on the session object itself would
    // reload the page's data under the operator's cursor each time.
    //
    // The callback only sets state: supabase-js awaits it, and calling back
    // into the auth client from here can deadlock.
    const { data } = getCuratorClient().auth.onAuthStateChange((_event, session) => {
      setSignedIn(session !== null);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  return signedIn;
};

export const SignOut = () => (
  <button
    className="button button--secondary"
    type="button"
    onClick={() => void getCuratorClient().auth.signOut()}
  >
    Sign out
  </button>
);
