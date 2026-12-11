import { useState, useEffect, useCallback, useRef } from "react";
import { callConversations } from "@/lib/conversationsApi";
import { defaultSenderOf, senderOptions } from "@/lib/senderNumbers";

/**
 * Loads phone numbers for an account via the getTwilioNumbers Cloud
 * Function, which does the live Twilio API sync server-side.
 *
 * Previously this fell back to reading raw TwilioCredentials documents
 * (including secrets) straight out of Firestore in the browser whenever
 * the Cloud Function call failed - and Firestore rules let ANY signed-in
 * user read ANY sub-account's credentials that way. That fallback path,
 * and the credential exposure it relied on, is gone.
 */
export default function useTwilioNumbers(accountId) {
  const [numbers, setNumbers] = useState([]);
  const [availableNumbers, setAvailableNumbers] = useState([]);
  const [allNumbers, setAllNumbers] = useState([]);
  const [defaultNumber, setDefaultNumber] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const fetchNumbers = useCallback(async () => {
    if (!accountId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      // the VPS phone routes for a sub-account on the VPS (conversationsApiModel phoneCallableRoute), else the callable
      const res = await callConversations("getTwilioNumbers", { accountId });
      // Only assigned numbers are usable senders for this sub-account.
      // `all` is every number on the shared Twilio account and must not
      // leak into senders/pickers.
      const data = res.data || {};
      const { available = [], all = [] } = data;
      const options = senderOptions(data); // assigned only, default first
      const avail = available.map((n) => n.phone_number || n);
      const allNums = all.map((n) => n.phone_number || n);
      const def = defaultSenderOf(data, options) || null;
      setNumbers(options.map((o) => o.phone_number));
      setAvailableNumbers(avail);
      setAllNumbers(allNums);
      setDefaultNumber(def);
    } catch (err) {
      // Leaving the page cancels the call; that is not an error worth reporting.
      if (!alive.current) return;
      // No phone service connected yet is the normal start of a new account, not a fault.
      const notConnected = err?.status === 412 || /failed-precondition$/.test(err?.code || "");
      (notConnected ? console.debug : console.error)("Failed to load Twilio numbers:", err);
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    fetchNumbers();
  }, [fetchNumbers]);

  return { numbers, availableNumbers, allNumbers, defaultNumber, loading, error, refetch: fetchNumbers };
}

