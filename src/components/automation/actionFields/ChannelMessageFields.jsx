/**
 * "Send social / chat message" step: reply on website chat, Facebook Messenger or Instagram (runner.actionSendChannelMessage).
 *   config { channel: "auto" | "live_chat" | "facebook" | "instagram", text }
 * "Automatic" answers on the channel the contact last wrote on, which is what most workflows started by
 * "Customer replied" want.
 */
import { CHAT_MESSAGE_CHANNELS, MAX_CHAT_MESSAGE } from "../workflowModel";
import { Field, NativeSelect } from "../ui";
import { Group, Note, TaggedTextArea, TriggerTagsHint } from "./shared";

export default function ChannelMessageFields({ config, setConfig, lookups }) {
  const text = String(config.text || "");
  return (
    <div className="space-y-4">
      <Field label="Send on" hint="Only contacts who have messaged you on that channel can be reached.">
        <NativeSelect value={config.channel || "auto"} onChange={(e) => setConfig({ channel: e.target.value })}>
          {CHAT_MESSAGE_CHANNELS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </NativeSelect>
      </Field>
      <Group label="Message">
        <TaggedTextArea
          ariaLabel="Message"
          rows={5}
          value={text}
          placeholder="Hi {{first_name}}, thanks for reaching out! ..."
          onChange={(v) => setConfig({ text: v })}
          customFields={lookups.customFields}
        />
        <div className="mt-1 flex justify-end text-[11px] tabular-nums text-ink-4">
          <span className={text.length > MAX_CHAT_MESSAGE ? "text-red-300" : ""}>{text.length} / {MAX_CHAT_MESSAGE.toLocaleString()}</span>
        </div>
        <div className="mt-1.5"><TriggerTagsHint /></div>
      </Group>
      <Note>
        Facebook and Instagram only allow replies within 24 hours of the contact's last message; outside that window the
        step fails with that reason. Skipped for contacts with Do Not Disturb on for the channel.
      </Note>
    </div>
  );
}
