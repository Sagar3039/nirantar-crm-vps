import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { accessRequestKey, requestAccess, wasRequested } from "@/lib/accessRequests";

/**
 * Sends an access / upgrade request to whoever can unlock the thing (see src/lib/accessRequests.js), then turns into
 * a calm "Request sent" state. Safe to show anywhere: a repeat within 24h is refused by the server as a duplicate.
 *
 * props: accountId, kind ("role" | "plan"), requestKey, label, note, children (button text), variant, size, className
 */
export default function RequestAccessButton(props) {
  const { accountId = null, kind = "role", requestKey } = props;
  // Keyed on what is being asked for: walls for different features render in the same place, and React would
  // otherwise reuse this button and keep the previous feature's "Request sent" state.
  return <RequestAccessButtonInner key={accessRequestKey({ accountId, kind, key: requestKey })} {...props} />;
}

function RequestAccessButtonInner({
  accountId = null,
  kind = "role",
  requestKey,
  label,
  note = "",
  children,
  variant = "default",
  size = "default",
  className,
  onSent,
}) {
  const req = { accountId, kind, key: requestKey, label, note };
  const [state, setState] = useState(() => (wasRequested(req) ? "sent" : "idle"));
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const send = async () => {
    if (state !== "idle") return;
    setState("sending");
    try {
      const res = await requestAccess(req);
      if (res?.recipients === 0 && !res?.duplicate) {
        // Nobody else can unlock it (e.g. you are the agency owner yourself) - nothing was sent.
        if (alive.current) setState("idle");
        toast.info(kind === "plan" ? "There's nobody else to ask. You can change the plan in Billing." : "There's nobody else to ask about this.");
        onSent?.(res);
        return;
      }
      if (alive.current) setState("sent");
      if (res?.duplicate) {
        toast.info("You already asked for this in the last 24 hours. Your admins have it.");
      } else {
        toast.success(kind === "plan" ? "Upgrade request sent." : "Access request sent. You'll be able to use it once an admin turns it on.");
      }
      onSent?.(res);
    } catch (err) {
      console.warn("[access] request failed:", err?.code || err?.message);
      if (alive.current) setState("idle");
      toast.error(err?.message && !String(err.message).startsWith("internal") ? err.message : "Couldn't send the request. Try again.");
    }
  };

  if (state === "sent") {
    return (
      <Button type="button" variant="outline" size={size} disabled className={className}>
        <Check aria-hidden="true" /> Request sent
      </Button>
    );
  }
  return (
    <Button type="button" variant={variant} size={size} onClick={send} disabled={state === "sending"} className={className}>
      {state === "sending" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
      {children || (kind === "plan" ? "Ask to upgrade" : "Request access")}
    </Button>
  );
}
