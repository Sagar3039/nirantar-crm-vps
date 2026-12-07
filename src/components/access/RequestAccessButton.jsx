import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { accessRequestKey, requestAccess, wasRequested } from "@/lib/accessRequests";
import { useTranslation } from "@/i18n/react";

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
  const { t } = useTranslation("access");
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
        toast.info(kind === "plan" ? t("request.nobody_plan") : t("request.nobody"));
        onSent?.(res);
        return;
      }
      if (alive.current) setState("sent");
      if (res?.duplicate) {
        toast.info(t("request.duplicate"));
      } else {
        toast.success(kind === "plan" ? t("request.sent_plan") : t("request.sent"));
      }
      onSent?.(res);
    } catch (err) {
      console.warn("[access] request failed:", err?.code || err?.message);
      if (alive.current) setState("idle");
      toast.error(err?.message && !String(err.message).startsWith("internal") ? err.message : t("request.failed"));
    }
  };

  if (state === "sent") {
    return (
      <Button type="button" variant="outline" size={size} disabled className={className}>
        <Check aria-hidden="true" /> {t("request.sent_state")}
      </Button>
    );
  }
  return (
    <Button type="button" variant={variant} size={size} onClick={send} disabled={state === "sending"} className={className}>
      {state === "sending" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
      {children || (kind === "plan" ? t("request.ask_upgrade") : t("request.request_access"))}
    </Button>
  );
}
