/**
 * The "Build with AI" (Workflows list) / "Change with AI" (builder) button and its dialog (AiWorkflowDialog).
 * Hidden when AI assist is off for this build (VITE_AI_ASSIST); the caller shows it only to people who may edit.
 * onUse(draft, prompt) does the work (create the draft / apply it); this shows the toast and closes the dialog.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { aiAssistFlag } from "@/components/ai/useAiAssist";
import AiWorkflowDialog from "./AiWorkflowDialog";

export default function AiWorkflowButton({ accountId, mode = "create", current = null, lookups, onUse, disabled = false, className }) {
  const { t } = useTranslation("automation");
  const [open, setOpen] = useState(false);
  if (!aiAssistFlag()) return null;
  const use = async (draft, prompt) => {
    try {
      await onUse(draft, prompt);
      toast.success(mode === "change" ? t("ai.applied") : t("ai.created"));
      setOpen(false);
    } catch (err) {
      toast.error(t("ai.createFailed", { message: err?.message || t("ai.errors.generic") }));
    }
  };
  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={disabled} className={className} onClick={() => setOpen(true)}>
        <Sparkles aria-hidden="true" className="text-primary" /> {mode === "change" ? t("ai.changeButton") : t("ai.buildButton")}
      </Button>
      <AiWorkflowDialog open={open} onOpenChange={setOpen} accountId={accountId} mode={mode} current={current} lookups={lookups} onUse={use} />
    </>
  );
}
