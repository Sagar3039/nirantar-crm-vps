import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Elements, CardElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import { useTheme } from "@/lib/theme";
import { contentTheme } from "@/lib/themeModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslation } from "@/i18n/react";

/**
 * Live card entry (server in Stripe mode). The card is typed into Stripe's own iframe (Stripe Elements), the
 * SetupIntent is confirmed in the browser (3-D Secure if the bank asks), and only the resulting pm_ id is handed
 * to `onSubmit({ payment_method_id, name })`. Card numbers never touch our app or servers.
 */
// Stripe draws the card field in its own frame, so it cannot read the app's color variables.
const CARD_STYLE = {
  dark: { base: { fontSize: "14px", color: "#e6e8eb", "::placeholder": { color: "#6b7280" } }, invalid: { color: "#fca5a5" } },
  light: { base: { fontSize: "14px", color: "#14161a", "::placeholder": { color: "#69707d" } }, invalid: { color: "#b91c1c" } },
};
const stripeCache = new Map();
const stripeFor = (key) => {
  if (!stripeCache.has(key)) stripeCache.set(key, loadStripe(key));
  return stripeCache.get(key);
};

function Fields({ clientSecret, onSubmit, onCancel, cta }) {
  const { t } = useTranslation("billing");
  const theme = contentTheme(useTheme()); // the card form sits in the page content
  const stripe = useStripe();
  const elements = useElements();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (!stripe || !elements) return;
    setError("");
    setBusy(true);
    try {
      const { setupIntent, error: err } = await stripe.confirmCardSetup(clientSecret, {
        payment_method: { card: elements.getElement(CardElement), billing_details: { name: name.trim() || undefined } },
      });
      if (err) throw new Error(err.message || t("card.not_saved"));
      const pm = typeof setupIntent.payment_method === "string" ? setupIntent.payment_method : setupIntent.payment_method?.id;
      await onSubmit({ payment_method_id: pm, name: name.trim() });
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="cc-name-live" className="text-[12.5px] font-medium text-ink-2">{t("shared.card.name")}</Label>
        <Input id="cc-name-live" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("shared.card.name_placeholder")} autoComplete="cc-name" />
      </div>
      <div className="space-y-1.5">
        <Label className="text-[12.5px] font-medium text-ink-2">{t("card.card")}</Label>
        <div className="rounded-lg border border-line bg-surface-1 px-3 py-2.5">
          <CardElement options={{ hidePostalCode: false, style: CARD_STYLE[theme] }} />
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{error}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>{t("common:actions.cancel")}</Button>
        <Button type="button" onClick={submit} disabled={busy || !stripe}>{busy && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />} {cta}</Button>
      </div>
    </div>
  );
}

export default function StripeCardForm({ publishableKey, clientSecret, onSubmit, onCancel, cta: ctaProp }) {
  const { t } = useTranslation("billing");
  const cta = ctaProp || t("shared.card.save");
  const stripePromise = useMemo(() => stripeFor(publishableKey), [publishableKey]);
  const [ready, setReady] = useState(false);
  useEffect(() => { let on = true; stripePromise.then((s) => on && setReady(Boolean(s))); return () => { on = false; }; }, [stripePromise]);
  if (!ready) return <p className="flex items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {t("shared.card.loading_secure")}</p>;
  return (
    <Elements stripe={stripePromise}>
      <Fields clientSecret={clientSecret} onSubmit={onSubmit} onCancel={onCancel} cta={cta} />
    </Elements>
  );
}
