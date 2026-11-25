import { useState } from "react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import { requestEmailChange } from "@/lib/accountEmails";
import { userErrorMessage } from "@/lib/errorMessage";
import { providerIdsOf } from "@/lib/twoFactorModel";
import { FormDialog, Field } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** "Change" next to the sign-in email: a link goes to the new address, and nothing changes until it is opened. */
export default function ChangeEmailDialog() {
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
        setError("We couldn't send the confirmation email right now. Try again in a few minutes.");
        return;
      }
      toast.success(`If ${address} is free to use, we sent it a confirmation link. Your email changes when you open it.`);
      setOpen(false);
      setEmail("");
    } catch (err) {
      setError(userErrorMessage(err, "Could not reach the server. Check your connection and try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" variant="outline" onClick={() => { setError(""); setOpen(true); }}>Change</Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="Change your sign-in email"
        description="We email a confirmation link to the new address. Until you open it, you keep signing in with the current one."
        onSubmit={submit}
        submitting={busy}
        submitDisabled={!email.trim()}
        submitText="Send Confirmation Link"
        size="sm"
      >
        <Field label="New email" required error={error || undefined}>
          <Input type="email" autoComplete="email" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </FormDialog>
    </>
  );
}
