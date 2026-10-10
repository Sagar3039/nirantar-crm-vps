import { functions } from "@/lib/firebase";
import { useState, useEffect } from "react";
import { httpsCallable } from "firebase/functions";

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
  const [defaultNumber, setDefaultNumber] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!accountId) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    httpsCallable(functions, "getTwilioNumbers")({ accountId })
      .then((res) => {
        if (cancelled) return;
        const { all = [], defaultNumber: defNum = null } = res.data || {};
        const nums = all.map((n) => n.phone_number || n);
        setNumbers(nums);
        setDefaultNumber(defNum || nums[0] || null);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to load Twilio numbers:", err);
        setError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [accountId]);

  return { numbers, defaultNumber, loading, error };
}
