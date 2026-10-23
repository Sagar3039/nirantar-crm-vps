import { useState } from "react";
import EmailTemplatesView from "./EmailTemplatesView";
import SmsTemplatesView from "./SmsTemplatesView";

export default function TemplatesHubView({ accountId }) {
  const [templateType, setTemplateType] = useState("email");

  return (
    <div className="space-y-6">
      {/* GoHighLevel Style Email Templates Header */}
      <div className="border-b border-border pb-4">
        <h2 className="text-base font-semibold text-foreground">Email Templates</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Create and maintain reusable email message templates with dynamic merge tags
        </p>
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
