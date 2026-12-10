/**
 * The top of the contact panel (GHL): avatar, name and an "open contact" link (new tab), then Owner (a user picker,
 * "Unassigned"), Followers (several users) and Tags with a + (the shared tag box with the sub-account's tags).
 * Owner and followers are stored as member uids; legacy name / email values still resolve to the member.
 */
import { useMemo, useState } from "react";
import { Building2, ChevronDown, ExternalLink, Plus, Trash2, User, X } from "lucide-react";
import { toast } from "sonner";
import TagBadge from "@/components/common/TagBadge";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import { ContactPhotoPicker, uploadContactPhoto } from "@/components/contacts/ContactPhoto";
import useAccountTags from "@/hooks/useAccountTags";
import { assigneeUid, resolveAssignee } from "@/lib/assignees";
import { addTagsCaseInsensitive } from "@/utils/validation";
import { useTranslation } from "@/i18n/react";

export const memberKey = (m) => (m ? m.id || m.uid || m.email : null);
const plainName = (m) => m?.full_name || m?.name || m?.email || "";
/** A member's name; two people with the same name also show their email. */
export function memberName(m, members = []) {
  const name = plainName(m);
  const shared = members.some((x) => x !== m && memberKey(x) !== memberKey(m) && plainName(x).trim().toLowerCase() === name.trim().toLowerCase());
  return shared && m?.email && m.email !== name ? `${name} (${m.email})` : name;
}

export function contactName(contact, fallback = "") {
  const c = contact || {};
  return `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.full_name || c.name || c.phone || c.email || fallback;
}

export default function PanelHeader({ accountId, record, members = [], contactHref, onClose, onDelete }) {
  const { t } = useTranslation(["conversations", "contacts"]);
  const { contact, saveFields, changeTags, subAccount } = record;
  const [followersOpen, setFollowersOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const { tags: knownTags } = useAccountTags(tagOpen ? accountId : null);

  const name = contactName(contact, t("panel.contact"));
  const company = contact?.company || contact?.business_name || "";
  const tags = Array.isArray(contact?.tags) ? contact.tags : [];
  const followers = Array.isArray(contact?.followers) ? contact.followers : [];

  const ownerOptions = useMemo(() => {
    const opts = members.map((u) => ({ value: memberKey(u), label: memberName(u, members) }));
    const owner = contact?.assigned_to;
    if (owner && !resolveAssignee(owner, members)) opts.push({ value: owner, label: owner });
    return opts;
  }, [members, contact?.assigned_to]);

  const fail = (r, key) => { if (r && r.ok === false) toast.error(r.message || t(key)); };

  const savePhoto = async (url) => {
    const r = await saveFields({ photo_url: url });
    if (!r.ok) throw new Error(r.message || t("contacts:list.photo.failed"));
  };
  const changePhoto = async (work) => {
    setPhotoBusy(true);
    try { await work(); } catch (err) { toast.error(err?.message || t("contacts:list.photo.failed")); } finally { setPhotoBusy(false); }
  };

  const addTag = async (text) => {
    const next = addTagsCaseInsensitive(text, tags);
    setTagInput("");
    const added = next.slice(tags.length);
    if (!added.length) return;
    fail(await changeTags({ add: added }), "panel.toasts.add_tag_failed");
  };
  const removeTag = async (tag) => fail(await changeTags({ remove: [tag] }), "panel.toasts.remove_tag_failed");

  const setFollower = async (uid, on) => {
    const isEntry = (x) => x === uid || memberKey(resolveAssignee(x, members)) === uid;
    const rest = followers.filter((x) => !isEntry(x));
    fail(await saveFields({ followers: on ? [...rest, uid] : rest }), "panel.inline.save_failed");
  };

  const followerCount = followers.length;

  return (
    <div className="flex-shrink-0 space-y-3.5 border-b border-line px-4 pb-4 pt-3">
      {/* Identity Card */}
      <div className="flex items-center gap-3">
        <ContactPhotoPicker
          contact={contact} name={name} busy={photoBusy} className="h-10 w-10 text-[13px]"
          onPick={(file) => changePhoto(() => uploadContactPhoto(accountId, contact.id, file, savePhoto))}
          onRemove={() => changePhoto(() => savePhoto(""))}
          onError={(key) => toast.error(t(`contacts:list.photo.${key}`))}
        />
        <div className="min-w-0 flex-1">
          {/* Full name, then the company (owner's request: no phone / e-mail under the name; they are in the fields below). */}
          <h2 className="truncate text-[14px] font-semibold text-ink" data-testid="panel-contact-name">{name}</h2>
          {(company || contact?.job_title) && (
            <p className="mt-0.5 flex min-w-0 items-center gap-1 text-[12px] text-ink-2">
              <Building2 aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
              <span className="truncate">{[company, contact?.job_title].filter(Boolean).join(" · ")}</span>
            </p>
          )}
        </div>
        <div className="flex items-center gap-0.5 text-ink-3">
          {contactHref && (
            <a href={contactHref} target="_blank" rel="noreferrer" aria-label={t("panel.open_contact")} title={t("panel.open_contact")}
              className="grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
              <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
            </a>
          )}
          {onDelete && (
            <button type="button" onClick={onDelete} aria-label={t("context.delete_conversation")} title={t("context.delete_conversation")}
              className="grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-red-500/10 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
          {onClose && (
            <button type="button" onClick={onClose} aria-label={t("context.close_panel")} title={t("context.close_panel")}
              className="grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Owner & Followers */}
      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <label htmlFor="panel-owner" className="mb-1 block text-[12px] font-medium text-ink-3">{t("panel.owner")}</label>
          <div className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2 transition-colors hover:border-line-2 focus-within:border-primary/60">
            <User aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
            <select
              id="panel-owner"
              value={assigneeUid(contact?.assigned_to, members) || ""}
              onChange={async (e) => fail(await saveFields({ assigned_to: e.target.value }), "panel.inline.save_failed")}
              className="w-full cursor-pointer truncate border-0 bg-transparent text-[13px] text-ink focus-visible:outline-none"
            >
              <option value="">{t("panel.unassigned")}</option>
              {ownerOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>

        <div className="relative">
          <p id="panel-followers-label" className="mb-1 text-[12px] font-medium text-ink-3">{t("panel.followers")}</p>
          <button
            type="button"
            aria-haspopup="true"
            aria-expanded={followersOpen}
            aria-labelledby="panel-followers-label panel-followers-value"
            onClick={() => setFollowersOpen((o) => !o)}
            onKeyDown={(e) => { if (e.key === "Escape") setFollowersOpen(false); }}
            className="flex h-8 w-full items-center justify-between rounded-lg border border-line bg-surface-2 px-2 text-[13px] text-ink transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <span className="flex items-center gap-1.5 truncate">
              <User aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
              <span id="panel-followers-value" className="truncate">{followerCount ? t("panel.followers_count", { count: followerCount }) : t("panel.none")}</span>
            </span>
            <ChevronDown aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />
          </button>
          {followersOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setFollowersOpen(false)} />
              <div role="group" aria-labelledby="panel-followers-label" onKeyDown={(e) => { if (e.key === "Escape") setFollowersOpen(false); }}
                className="absolute right-0 top-full z-50 mt-1 max-h-56 w-52 overflow-y-auto rounded-xl border border-line-2 bg-surface-2 p-1.5 shadow-xl">
                {members.length === 0 ? (
                  <p className="p-1 text-[11px] text-ink-4">{t("panel.no_team_members")}</p>
                ) : members.map((u) => {
                  const uid = memberKey(u);
                  const checked = followers.some((x) => x === uid || memberKey(resolveAssignee(x, members)) === uid);
                  return (
                    <label key={uid} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink">
                      <input type="checkbox" checked={checked} onChange={(e) => setFollower(uid, e.target.checked)} className="h-3.5 w-3.5 cursor-pointer rounded accent-[#2563eb]" />
                      <span className="truncate" title={memberName(u, members)}>{memberName(u, members)}</span>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Tags */}
      <div>
        <div className="mb-1 flex items-center gap-1.5">
          <p className="text-[12px] font-medium text-ink-3">{t("panel.tags")} <span className="tabular-nums text-ink-4">{tags.length}</span></p>
          <button type="button" aria-label={t("panel.add_tag")} aria-expanded={tagOpen} onClick={() => setTagOpen((s) => !s)}
            className="ml-auto grid h-6 w-6 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => <TagBadge key={tag} tag={tag} tagsMeta={subAccount?.tags_meta || []} showParent size="sm" onRemove={removeTag} />)}
          {tags.length === 0 && !tagOpen && <span className="text-[12px] text-ink-4">{t("panel.no_tags")}</span>}
        </div>
        {tagOpen && (
          <TagSuggestInput
            autoFocus
            className="mt-2"
            value={tagInput}
            onChange={setTagInput}
            onCommit={addTag}
            suggestions={knownTags}
            exclude={tags}
            aria-label={t("panel.new_tag")}
            placeholder={t("panel.new_tag_placeholder")}
            inputClassName="h-8 w-full rounded-lg border border-line-2 bg-surface-2 px-2.5 text-[13px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          />
        )}
      </div>
    </div>
  );
}
