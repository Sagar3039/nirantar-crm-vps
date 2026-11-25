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

export default function FirstLoginPasswordModal() {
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
      toast.error("Please enter a new password");
      return;
    }
    if (newPassword.length < 6) {
      toast.error("Password must be at least 6 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }

    setSaving(true);
    try {
      if (!auth.currentUser) throw new Error("No active user session");
      await updatePassword(auth.currentUser, newPassword);
      noticeSecurityChange("password_changed");
      await clearMustChangePassword();
      setDismissedInSession(true);
      toast.success("Password updated successfully! Welcome to your workspace.");
    } catch (err) {
      console.error("Failed to update password:", err);
      toast.error(err.message || "Failed to update password. Try again later in Settings.");
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = () => {
    setDismissedInSession(true);
    toast.info("You can change your password anytime from Settings.");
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
            Set Your Permanent Password
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-3">
            Welcome to your workspace! You are currently signed in with a temporary password. Choose your permanent password now, or skip and change it later in Settings.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleUpdate} className="space-y-4 py-2">
          <div>
            <Label className="text-xs font-semibold text-ink-2">New Password</Label>
            <div className="relative mt-1">
              <Input
                type={showPassword ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 6 characters"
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
            <Label className="text-xs font-semibold text-ink-2">Confirm Password</Label>
            <Input
              type={showPassword ? "text" : "password"}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm new password"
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
              Skip (Change Later in Settings)
            </Button>
            <Button
              type="submit"
              disabled={saving || !newPassword}
              className="rounded-xl text-xs h-10 flex-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold"
            >
              {saving ? "Saving…" : "Update Password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
