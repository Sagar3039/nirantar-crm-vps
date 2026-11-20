import { functions } from "@/lib/firebase";
import { useState, useEffect, useCallback, useRef } from "react";
import { httpsCallable } from "@/lib/callable";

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
      const res = await httpsCallable(functions, "getTwilioNumbers")({ accountId });
      // Only assigned numbers are usable senders for this sub-account.
      // `all` is every number on the shared Twilio account and must not
      // leak into senders/pickers.
      const { assigned = [], available = [], all = [], defaultNumber: defNum = null } = res.data || {};
      const nums = assigned.map((n) => n.phone_number || n);
      const avail = available.map((n) => n.phone_number || n);
      const allNums = all.map((n) => n.phone_number || n);
      const def = defNum && nums.includes(defNum) ? defNum : nums[0] || null;
      // Prioritize the default number at the top of the numbers array
      const sorted = def && nums.includes(def) ? [def, ...nums.filter((n) => n !== def)] : nums;
      setNumbers(sorted);
      setAvailableNumbers(avail);
      setAllNumbers(allNums);
      setDefaultNumber(def);
    } catch (err) {
      // Leaving the page cancels the call; that is not an error worth reporting.
      if (!alive.current) return;
      console.error("Failed to load Twilio numbers:", err);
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

