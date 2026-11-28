import { useEffect, useMemo, useState, useCallback } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { isContactDocId, resolveSender, storedConversationNumber } from "@/lib/conversationNumber";

/**
 * The From number for texting / calling one contact (src/lib/conversationNumber.js): what the person picked by hand for
 * this contact, else the number the contact last talked with (kept live from its Contact doc), else the sub-account
 * default. Picking a number by hand lasts while the same contact is open; sending with it (fromChosen) makes the
 * server store it as the contact's number.
 *
 * -> { selectedNumber, setSelectedNumber, source, fromChosen, conversationNumber }
 */
export default function useConversationSender({ contactId, contact = null, numbers = [], defaultNumber = "" }) {
  const listenId = isContactDocId(contactId) ? String(contactId) : "";
  const [live, setLive] = useState({ id: "", number: "" });
  const [manual, setManual] = useState({ id: "", number: "" });

  useEffect(() => {
    if (!listenId) return undefined;
    // One document, live: a reply to another number while the conversation is open moves the default with it.
    return onSnapshot(doc(db, "Contact", listenId),
      (snap) => setLive({ id: listenId, number: snap.exists() ? storedConversationNumber(snap.data()) : "" }),
      (err) => console.warn("Conversation number not loaded:", err?.message));
  }, [listenId]);

  const key = String(contactId || "");
  const conversationNumber = (live.id === listenId && listenId ? live.number : "") || storedConversationNumber(contact);
  const resolved = useMemo(
    () => resolveSender({ manual: manual.id === key ? manual.number : "", conversation: conversationNumber, numbers, defaultNumber }),
    [manual, key, conversationNumber, numbers, defaultNumber],
  );
  const setSelectedNumber = useCallback((n) => setManual({ id: key, number: n || "" }), [key]);

  return {
    selectedNumber: resolved.number,
    setSelectedNumber,
    source: resolved.source,
    fromChosen: resolved.source === "manual",
    conversationNumber,
  };
}
