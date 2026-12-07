import { useState } from "react";
import { useAuth } from "@/lib/AuthContext";
import { auth } from "@/lib/firebase";
import { noticeSecurityChange } from "@/lib/accountEmails";
import { updatePassword } from "firebase/auth";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { KeyRound, Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";

export default function FirstLoginPasswordModal() {
  const { t } = useTranslation("auth");
  const { user, clearMustChangePassword } = useAuth();
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dismissedInSession, setDismissedInSession] = useState(false);

  // Only show if user has mustChangePassword flag and hasn't dismissed it in current session
  const isOpen = Boolean(user && user.mustChangePassword && !dismissedInSession);

  const handleUpdate = async (e) => {
    if (e) e.preventDefault();
    if (!newPassword) {
      toast.error(t("first_login.enter_password"));
      return;
    }
    if (newPassword.length < 6) {
      toast.error(t("first_login.too_short"));
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(t("first_login.mismatch"));
      return;
    }

    setSaving(true);
    try {
      if (!auth.currentUser) throw new Error(t("first_login.no_session"));
      await updatePassword(auth.currentUser, newPassword);
      noticeSecurityChange("password_changed");
      await clearMustChangePassword();
      setDismissedInSession(true);
      toast.success(t("first_login.updated"));
    } catch (err) {
      console.error("Failed to update password:", err);
      toast.error(err.message || t("first_login.update_failed"));
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = () => {
    setDismissedInSession(true);
    toast.info(t("first_login.skipped"));
  };

  if (!isOpen) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleSkip()}>
      <DialogContent className="max-w-md rounded-3xl p-6 shadow-2xl border-line">
        <DialogHeader>
          <div className="w-12 h-12 rounded-2xl bg-blue-500/10 text-blue-400 flex items-center justify-center mb-2">
            <KeyRound className="w-6 h-6" />
          </div>
          <DialogTitle className="text-lg font-bold text-ink">
            {t("first_login.title")}
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-3">
            {t("first_login.description")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleUpdate} className="space-y-4 py-2">
          <div>
            <Label className="text-xs font-semibold text-ink-2">{t("first_login.new_password")}</Label>
            <div className="relative mt-1">
              <Input
                type={showPassword ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t("first_login.new_placeholder")}
                className="pr-10 rounded-xl text-xs h-10"
                autoFocus
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-2.5 text-ink-3 hover:text-ink-2"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <Label className="text-xs font-semibold text-ink-2">{t("first_login.confirm_password")}</Label>
            <Input
              type={showPassword ? "text" : "password"}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t("first_login.confirm_placeholder")}
              className="mt-1 rounded-xl text-xs h-10"
            />
          </div>

          <DialogFooter className="pt-2 flex flex-col-reverse sm:flex-row gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleSkip}
              className="rounded-xl text-xs h-10 flex-1"
            >
              {t("first_login.skip")}
            </Button>
            <Button
              type="submit"
              disabled={saving || !newPassword}
              className="rounded-xl text-xs h-10 flex-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold"
            >
              {saving ? t("common:status.saving") : t("first_login.update")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
