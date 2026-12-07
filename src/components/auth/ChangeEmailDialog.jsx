import { useState } from "react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import { requestEmailChange } from "@/lib/accountEmails";
import { userErrorMessage } from "@/lib/errorMessage";
import { providerIdsOf } from "@/lib/twoFactorModel";
import { FormDialog, Field } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n/react";

/** "Change" next to the sign-in email: a link goes to the new address, and nothing changes until it is opened. */
export default function ChangeEmailDialog() {
  const { t } = useTranslation("auth");
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Google and other sign-ins bring their own address; only a password login has one to change here.
  if (!providerIdsOf(auth.currentUser).includes("password")) return null;

  const submit = async () => {
    const address = email.trim().toLowerCase();
    setBusy(true);
    setError("");
    try {
      const { sent } = await requestEmailChange(address);
      if (!sent) {
        setError(t("change_email.send_failed"));
        return;
      }
      toast.success(t("change_email.sent", { address }));
      setOpen(false);
      setEmail("");
    } catch (err) {
      setError(userErrorMessage(err, t("verify.offline")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" variant="outline" onClick={() => { setError(""); setOpen(true); }}>{t("change_email.change")}</Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("change_email.title")}
        description={t("change_email.description")}
        onSubmit={submit}
        submitting={busy}
        submitDisabled={!email.trim()}
        submitText={t("change_email.submit")}
        size="sm"
      >
        <Field label={t("change_email.new_email")} required error={error || undefined}>
          <Input type="email" autoComplete="email" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </FormDialog>
    </>
  );
}
