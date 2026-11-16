/**
 * The person's card layout for one sub-account (Customize Card drawer).
 *
 * Saved on their own profile, Users/{uid}.opportunity_card_config[accountId] (a field the rules already let people
 * write on their own profile), so it follows them to any device. A copy per person + sub-account in localStorage
 * shows it instantly and keeps working offline or when the profile cannot be written.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { doc, getDoc, updateDoc, FieldPath } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { sanitizeCardConfig } from "./cardConfig";

const PROFILE_FIELD = "opportunity_card_config";
const localKey = (uid, accountId) => `opp_card_config_${uid || "anon"}_${accountId || "global"}`;

function readLocal(uid, accountId) {
  try {
    const own = localStorage.getItem(localKey(uid, accountId));
    if (own) return sanitizeCardConfig(JSON.parse(own));
    // Older builds kept one layout per sub-account for everyone using this browser.
    const shared = localStorage.getItem(`ghl_card_config_${accountId || "global"}`)
      || localStorage.getItem(`ghl_card_fields_${accountId || "global"}`);
    if (shared) return sanitizeCardConfig(JSON.parse(shared));
  } catch {
    /* unreadable copy: use the default */
  }
  return sanitizeCardConfig(null);
}

function writeLocal(uid, accountId, config) {
  try {
    localStorage.setItem(localKey(uid, accountId), JSON.stringify(config));
  } catch {
    /* storage full or blocked: the profile copy still has it */
  }
}

/** { cardConfig, saveCardConfig(config) } for this person in this sub-account. */
export function useCardConfig(accountId, uid) {
  const [cardConfig, setCardConfig] = useState(() => readLocal(uid, accountId));
  const savedAt = useRef(0); // a save made after the profile read started wins over what the read returns

  useEffect(() => {
    setCardConfig(readLocal(uid, accountId));
    if (!uid || !accountId) return undefined;
    let alive = true;
    const started = Date.now();
    getDoc(doc(db, "Users", uid))
      .then((snap) => {
        const saved = snap.exists() ? snap.data()?.[PROFILE_FIELD]?.[accountId] : null;
        if (!alive || !saved || savedAt.current >= started) return;
        const config = sanitizeCardConfig(saved);
        setCardConfig(config);
        writeLocal(uid, accountId, config);
      })
      .catch((err) => console.warn("Card layout could not be loaded from your profile:", err?.code || err));
    return () => { alive = false; };
  }, [uid, accountId]);

  const saveCardConfig = useCallback(async (next) => {
    const config = sanitizeCardConfig(next);
    savedAt.current = Date.now();
    setCardConfig(config);
    writeLocal(uid, accountId, config);
    if (!uid || !accountId) return;
    try {
      await updateDoc(doc(db, "Users", uid), new FieldPath(PROFILE_FIELD, accountId), config);
    } catch (err) {
      console.warn("Card layout could not be saved to your profile:", err?.code || err);
      toast.info("Card layout saved in this browser only", { description: "It could not be synced to your account. It will still be used here." });
    }
  }, [uid, accountId]);

  return { cardConfig, saveCardConfig };
}
