/**
 * "Send social / chat message" step: reply on website chat, Facebook Messenger or Instagram (runner.actionSendChannelMessage).
 *   config { channel: "auto" | "live_chat" | "facebook" | "instagram", text }
 * "Automatic" answers on the channel the contact last wrote on, which is what most workflows started by
 * "Customer replied" want.
 */
import { CHAT_MESSAGE_CHANNELS, MAX_CHAT_MESSAGE } from "../workflowModel";
import { Field, NativeSelect } from "../ui";
import { Group, Note, TaggedTextArea, TriggerTagsHint } from "./shared";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

export default function ChannelMessageFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const text = String(config.text || "");
  return (
    <div className="space-y-4">
      <Field label={t("actions.chat.sendOn")} hint={t("actions.chat.sendOnHint")}>
        <NativeSelect value={config.channel || "auto"} onChange={(e) => setConfig({ channel: e.target.value })}>
          {CHAT_MESSAGE_CHANNELS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </NativeSelect>
      </Field>
      <Group label={t("actions.common.message")}>
        <TaggedTextArea
          ariaLabel={t("actions.common.message")}
          rows={5}
          value={text}
          placeholder={t("actions.chat.placeholder", { tag: "{{first_name}}" })}
          onChange={(v) => setConfig({ text: v })}
          customFields={lookups.customFields}
        />
        <div className="mt-1 flex justify-end text-[11px] tabular-nums text-ink-4">
          <span className={text.length > MAX_CHAT_MESSAGE ? "text-red-300" : ""}>{formatNumber(text.length)} / {formatNumber(MAX_CHAT_MESSAGE)}</span>
        </div>
        <div className="mt-1.5"><TriggerTagsHint /></div>
      </Group>
      <Note>{t("actions.chat.window")}</Note>
    </div>
  );
}
