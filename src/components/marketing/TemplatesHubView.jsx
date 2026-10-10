import { useState } from "react";
import { Mail, MessageSquare } from "lucide-react";
import EmailTemplatesView from "./EmailTemplatesView";
import SmsTemplatesView from "./SmsTemplatesView";

export default function TemplatesHubView({ accountId }) {
  const [templateType, setTemplateType] = useState("email");

  return (
    <div className="space-y-6">
      {/* Template Type Sub-Toggle */}
      <div className="flex items-center justify-between border-b border-border pb-4">
        <div>
          <h2 className="text-base font-semibold text-foreground">Marketing Templates</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Create and maintain reusable email and SMS message templates with dynamic merge tags
          </p>
        </div>
        <div className="flex items-center gap-1 p-1 bg-muted rounded-xl border border-border">
          <button
            type="button"
            onClick={() => setTemplateType("email")}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              templateType === "email"
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Email Templates</span>
          </button>
          <button
            type="button"
            onClick={() => setTemplateType("sms")}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              templateType === "sms"
                ? "bg-card text-foreground shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>SMS Templates</span>
          </button>
        </div>
      </div>

      {/* Render Selected View */}
      {templateType === "email" ? (
        <EmailTemplatesView accountId={accountId} />
      ) : (
        <SmsTemplatesView accountId={accountId} />
      )}
    </div>
  );
}
