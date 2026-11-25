/**
 * The workspace's own email sender, as the composer shows it ("Workspace email" + the address). Pure (no Firebase /
 * React imports; unit-tested in tests/workspace-email.test.js). Input: what the getEmailStatus function returns.
 */

/** Addresses nobody can write from: the default of a workspace that has set up nothing. */
const isPlaceholder = (address) => /@example\.(com|org|net)$/i.test(address);

const clean = (v) => String(v ?? "").trim();

/** { address: what the contact will see, "" when unknown; problem: why email can't be sent right now, "" when it can }. */
export function workspaceSender(status) {
  const address = [clean(status?.effective_from), clean(status?.from_email)].find((a) => a && !isPlaceholder(a)) || "";
  return { address, problem: clean(status?.problem).slice(0, 200) };
}

/** The note under a received email, "" when there is nothing to say (sender_verified / auto_reply are set by the server). */
export function inboundEmailNote(message) {
  if (message?.auto_reply === "bounce") return "Delivery failure notice, sent automatically.";
  if (message?.auto_reply) return "Automatic reply.";
  if (message?.sender_verified === false) return "Sender not verified: this may not be from the address it shows.";
  return "";
}
