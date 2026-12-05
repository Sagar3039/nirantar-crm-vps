import { useState, useEffect, useMemo } from "react";
import { Plus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormDialog, SearchInput } from "@/components/app/kit";
import { toast } from "sonner";
import { addTagsCaseInsensitive } from "@/utils/validation";
import { getSubAccountDoc } from "@/lib/tenancyApi";
import TagBadge from "@/components/common/TagBadge";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { canonicalTagText, mergeTags, tagKey } from "@/lib/tagNames";
import { useSubAccountTimeZone } from "@/lib/bulkActions";
import { startContactsJob } from "@/lib/contactsWrite";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { buildSchedulePayload, defaultScheduleForm, validateScheduleForm } from "@/lib/bulkScheduleModel";
import { useTranslation } from "@/i18n/react";

/**
 * Add tags to the selected contacts. Runs as a server bulk job - at once, at a scheduled time or in drip mode (as in
 * HighLevel, in the sub-account's time zone); `onApplied(contactIds, tags, merge)` lets a page show the new tags right
 * away when they are added at once (merge(currentTags) -> tags after the change). `selection` ({ spec } from "Select
 * all"): the job goes by the list's filter instead of the id list.
 */
// A stable default: a new [] each render re-ran the loading effect below forever (and cleared the picked tags).
const NO_TAGS = [];

export default function BulkTagModal({
  open,
  onClose,
  selectedCount,
  selectedContacts = [],
  accountId,
  tagsMeta: initialTagsMeta = NO_TAGS,
  onComplete,
  onApplied,
  timeZone: knownTz = null,
  selection = null,
}) {
  const { t } = useTranslation("contacts");
  const tz = useSubAccountTimeZone(open ? accountId : null, knownTz);
  const [schedule, setSchedule] = useState(defaultScheduleForm);
  const [selectedTagsToAdd, setSelectedTagsToAdd] = useState([]);
  const [customTagInput, setCustomTagInput] = useState("");
  const [availableTags, setAvailableTags] = useState(initialTagsMeta);
  const [searchTag, setSearchTag] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadingTags, setLoadingTags] = useState(false);
  // Suggestions while typing: the tags listed below first (they carry colours), then the rest of the saved list.
  const { tags: savedTags } = useAccountTags(open ? accountId : null);
  const knownTags = useMemo(() => [...availableTags, ...savedTags], [availableTags, savedTags]);

  // Fetch sub-account tags metadata if not provided
  useEffect(() => {
    if (!open || !accountId) return;

    async function fetchTags() {
      if (initialTagsMeta && initialTagsMeta.length > 0) {
        setAvailableTags(initialTagsMeta);
        return;
      }
      setLoadingTags(true);
      try {
        // the sub-account from the VPS (Firebase-zero)
        const data = await getSubAccountDoc(accountId);
        if (data) setAvailableTags(data.tags_meta || []);
      } catch (err) {
        console.warn("Could not load sub-account tags for modal:", err);
      } finally {
        setLoadingTags(false);
      }
    }

    fetchTags();
    setSelectedTagsToAdd([]);
    setCustomTagInput("");
    setSearchTag("");
    setSchedule(defaultScheduleForm());
  }, [open, accountId, initialTagsMeta]);


  // Toggle selecting an existing tag
  const toggleSelectTag = (tagName) => {
    const trimmed = tagName.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (selectedTagsToAdd.some((t) => t.toLowerCase() === lower)) {
      setSelectedTagsToAdd((prev) => prev.filter((t) => t.toLowerCase() !== lower));
    } else {
      setSelectedTagsToAdd((prev) => [...prev, trimmed]);
    }
  };

  // Add custom tag(s) from the input (Enter, comma, a picked suggestion or the Add Tag button). One that exists
  // already in another case or with extra spaces is added the way the sub-account spells it.
  const handleAddCustomTag = (text = customTagInput) => {
    const parts = canonicalTagText(text, knownTags).split(", ").filter(Boolean);
    if (parts.length === 0) return;
    setSelectedTagsToAdd((prev) => mergeTags(prev, parts));
    setCustomTagInput("");
  };

  const handleRemoveSelectedTag = (tagName) => {
    setSelectedTagsToAdd((prev) => prev.filter((t) => tagKey(t) !== tagKey(tagName)));
  };

  const handleSave = async () => {
    // If user has uncommitted text in customTagInput, add it
    const finalTags = mergeTags(selectedTagsToAdd, canonicalTagText(customTagInput, knownTags).split(", "));

    if (finalTags.length === 0) {
      toast.error(t("bulk.tag.need_tag"));
      return;
    }

    const scheduleProblem = validateScheduleForm(schedule, { tz })[0];
    if (scheduleProblem) {
      toast.error(scheduleProblem);
      return;
    }

    setSaving(true);
    try {
      // A server bulk job (functions/src/bulkJobs.js): a version-history snapshot first, tracked in Bulk Actions and
      // the floating tray from the start, keeps going if this tab is closed.
      const ids = selectedContacts.map((c) => c.id);
      // "Select all" on a filtered list / smart list: the list's spec, so the server tags EVERY match (166,000 contacts
      // as well), not only the rows loaded here.
      const spec = selection?.spec || null;
      const res = await startContactsJob({ accountId, op: "add_tags", contactIds: ids, spec, params: { tags: finalTags }, schedule: buildSchedulePayload(schedule, tz) });
      if (schedule.mode === "now") onApplied?.(ids, finalTags, (tags) => addTagsCaseInsensitive(finalTags.join(", "), tags || []));
      const when = res.batches > 1 ? "batches" : res.status === "scheduled" ? "scheduled" : "background";
      toast.success(t(`bulk.tag.adding_${when}`, {
        tags: t("bulk.tag.n_tags", { count: finalTags.length }),
        contacts: t("bulk.n_contacts", { count: res.total }),
        batches: res.batches,
      }), { id: "bulk-tag" });
      setSelectedTagsToAdd([]);
      setCustomTagInput("");
      onComplete?.();
      onClose();
    } catch (err) {
      console.error("Bulk tag error:", err);
      toast.error(err?.message || t("bulk.tag.failed"), { id: "bulk-tag" });
    } finally {
      setSaving(false);
    }
  };

  // Filter available tags by search
  const filteredAvailableTags = availableTags.filter((t) => {
    if (!searchTag.trim()) return true;
    const query = searchTag.toLowerCase();
    return (
      t.name?.toLowerCase().includes(query) ||
      t.parent_name?.toLowerCase().includes(query)
    );
  });

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!v && !saving) onClose(); }}
      title={t("bulk.tag.title")}
      description={t("bulk.tag.description", { count: selectedCount })}
      onSubmit={handleSave}
      submitText={saving ? t("bulk.tag.adding") : t("bulk.tag.submit")}
      submitting={saving}
      submitDisabled={selectedTagsToAdd.length === 0 && !customTagInput.trim()}
    >
      <div className="space-y-5">
        {/* Selected tags */}
        <div className="space-y-1.5">
          <p id="bulk-tag-selected" className="text-[12.5px] font-medium text-ink-2">
            {t("bulk.tag.to_apply")} <span className="tabular-nums text-ink-3">({selectedTagsToAdd.length})</span>
          </p>
          <div aria-labelledby="bulk-tag-selected" role="group" className="flex min-h-[44px] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface-2 p-2">
            {selectedTagsToAdd.length === 0 ? (
              <span className="px-1 text-[12.5px] text-ink-4">{t("bulk.tag.select_hint")}</span>
            ) : (
              selectedTagsToAdd.map((tagName) => (
                <TagBadge
                  key={tagName}
                  tag={tagName}
                  tagsMeta={availableTags}
                  showParent={true}
                  onRemove={() => handleRemoveSelectedTag(tagName)}
                  size="md"
                />
              ))
            )}
          </div>
        </div>

        {/* Custom tag input */}
        <div className="space-y-1.5">
          <label htmlFor="bulk-tag-custom" className="block text-[12.5px] font-medium text-ink-2">{t("bulk.tag.new_tag")}</label>
          <div className="flex items-center gap-2">
            <TagSuggestInput
              as={Input}
              id="bulk-tag-custom"
              className="min-w-0 flex-1"
              value={customTagInput}
              onChange={setCustomTagInput}
              onCommit={handleAddCustomTag}
              suggestions={knownTags}
              accountId={accountId}
              exclude={selectedTagsToAdd}
              commaCommits={false}
              onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
              placeholder={t("bulk.tag.new_placeholder")}
              aria-describedby="bulk-tag-custom-hint"
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => handleAddCustomTag()}
              disabled={!customTagInput.trim()}
              className="shrink-0"
            >
              <Plus aria-hidden="true" />
              {t("bulk.tag.add_tag")}
            </Button>
          </div>
          <p id="bulk-tag-custom-hint" className="text-[12px] text-ink-3">{t("bulk.tag.custom_hint")}</p>
        </div>

        {/* Existing tags */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <p id="bulk-tag-existing" className="text-[12.5px] font-medium text-ink-2">
              {t("bulk.tag.pick_existing")} <span className="tabular-nums text-ink-3">({availableTags.length})</span>
            </p>
            {availableTags.length > 5 && (
              <SearchInput
                value={searchTag}
                onChange={(v) => setSearchTag(v)}
                placeholder={t("bulk.tag.filter_placeholder")}
                className="w-44 min-w-0"
                onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
              />
            )}
          </div>

          <div role="group" aria-labelledby="bulk-tag-existing" className="max-h-[180px] overflow-y-auto rounded-lg border border-line bg-surface-2 p-2">
            {loadingTags ? (
              <div className="flex items-center justify-center gap-2 py-6 text-[12.5px] text-ink-3">
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-3" />
                {t("bulk.tag.loading")}
              </div>
            ) : filteredAvailableTags.length === 0 ? (
              <p className="py-4 text-center text-[12.5px] text-ink-3">
                {searchTag ? t("bulk.tag.no_match") : t("bulk.tag.none_yet")}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {filteredAvailableTags.map((tagObj) => {
                  const isSelected = selectedTagsToAdd.some(
                    (t) => t.toLowerCase() === tagObj.name.toLowerCase()
                  );
                  return (
                    <button
                      key={tagObj.id || tagObj.name}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => toggleSelectTag(tagObj.name)}
                      className="rounded-full text-left"
                    >
                      <TagBadge
                        tag={tagObj.name}
                        color={tagObj.color}
                        parentName={tagObj.parent_name}
                        showParent={Boolean(tagObj.parent_name)}
                        className={
                          isSelected
                            ? "ring-2 ring-primary/70 ring-offset-1 ring-offset-surface-2"
                            : "opacity-75 transition-opacity hover:opacity-100"
                        }
                        size="sm"
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-line pt-4">
          <BulkScheduleFields value={schedule} onChange={setSchedule} timeZone={tz} recipientCount={selectedCount} disabled={saving} idPrefix="bulk-tag" />
        </div>
      </div>
    </FormDialog>
  );
}
