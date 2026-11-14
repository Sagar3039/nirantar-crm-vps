import { useState, useEffect } from "react";
import { Tag, X, Plus, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { addTagsCaseInsensitive } from "@/utils/validation";
import { captureContactsSnapshot } from "@/utils/versionHistory";
import { doc, getDoc, addDoc, collection } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import TagBadge from "@/components/common/TagBadge";

export default function BulkTagModal({
  open,
  onClose,
  selectedCount,
  selectedContacts = [],
  accountId,
  tagsMeta: initialTagsMeta = [],
  onComplete,
  updateContactDoc,
}) {
  const [selectedTagsToAdd, setSelectedTagsToAdd] = useState([]);
  const [customTagInput, setCustomTagInput] = useState("");
  const [availableTags, setAvailableTags] = useState(initialTagsMeta);
  const [searchTag, setSearchTag] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadingTags, setLoadingTags] = useState(false);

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
        const subSnap = await getDoc(doc(db, "SubAccount", accountId));
        if (subSnap.exists()) {
          const data = subSnap.data();
          setAvailableTags(data.tags_meta || []);
        }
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
  }, [open, accountId, initialTagsMeta]);

  if (!open) return null;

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

  // Add custom tag from input
  const handleAddCustomTag = () => {
    const parts = customTagInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    setSelectedTagsToAdd((prev) => {
      const next = [...prev];
      parts.forEach((p) => {
        if (!next.some((t) => t.toLowerCase() === p.toLowerCase())) {
          next.push(p);
        }
      });
      return next;
    });

    setCustomTagInput("");
  };

  const handleRemoveSelectedTag = (tagName) => {
    setSelectedTagsToAdd((prev) =>
      prev.filter((t) => t.toLowerCase() !== tagName.toLowerCase())
    );
  };

  const handleSave = async () => {
    // If user has uncommitted text in customTagInput, add it
    let finalTags = [...selectedTagsToAdd];
    if (customTagInput.trim()) {
      const parts = customTagInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      parts.forEach((p) => {
        if (!finalTags.some((t) => t.toLowerCase() === p.toLowerCase())) {
          finalTags.push(p);
        }
      });
    }

    if (finalTags.length === 0) {
      toast.error("Please select or enter at least one tag.");
      return;
    }

    setSaving(true);
    toast.loading(`Adding tags to ${selectedContacts.length} contacts…`, {
      id: "bulk-tag",
    });

    try {
      await captureContactsSnapshot(
        accountId,
        selectedContacts,
        `Before bulk add tag (${selectedContacts.length} contacts)`
      );

      const tagString = finalTags.join(", ");
      await Promise.all(
        selectedContacts.map(async (c) => {
          const updatedTags = addTagsCaseInsensitive(tagString, c.tags || []);
          await updateContactDoc("Contact", c.id, { tags: updatedTags });
        })
      );

      if (accountId) {
        try {
          const userName = auth.currentUser?.displayName || (auth.currentUser?.email ? auth.currentUser.email.split("@")[0] : "Tuhin Das");
          await addDoc(collection(db, "BulkAction"), {
            sub_account_id: accountId,
            action_name: `Add tag: ${tagString}`,
            operation: "Add tag",
            type: "tag_add",
            channel: "tag",
            status: "completed",
            created_by: userName,
            created_at: new Date().toISOString(),
            completed_at: new Date().toISOString(),
            stats: {
              total: selectedContacts.length,
              eligible: selectedContacts.length,
              sent: selectedContacts.length,
              delivered: selectedContacts.length,
              failed: 0,
              skipped: 0
            }
          });
        } catch (bErr) {
          console.warn("Could not write BulkAction record for tag:", bErr);
        }
      }

      toast.success(
        `Added ${finalTags.length} tag(s) to ${selectedContacts.length} contact(s)`,
        { id: "bulk-tag" }
      );
      setSelectedTagsToAdd([]);
      setCustomTagInput("");
      onComplete?.();
      onClose();
    } catch (err) {
      console.error("Bulk tag error:", err);
      toast.error("Failed to add tags", { id: "bulk-tag" });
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="bg-surface-1 rounded-xl w-full max-w-lg shadow-2xl border border-line p-6 animate-in zoom-in-95 duration-150 space-y-4 max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between pb-2 border-b border-line">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
              <Tag aria-hidden="true" className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-ink">Add Tags to Contacts</h3>
              <p className="text-xs text-ink-3">
                Applying to <span className="font-semibold text-ink">{selectedCount}</span> contact{selectedCount !== 1 ? "s" : ""}
              </p>
            </div>
          </div>
          <button aria-label="Close"
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-lg text-ink-3 hover:text-ink-2 hover:bg-surface-3"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        {/* Selected Tags Preview */}
        <div>
          <Label className="text-xs font-semibold text-ink-2 block mb-1.5">
            Tags to Apply ({selectedTagsToAdd.length})
          </Label>
          <div className="min-h-[44px] p-2 bg-surface-2 border border-line rounded-xl flex flex-wrap items-center gap-1.5">
            {selectedTagsToAdd.length === 0 ? (
              <span className="text-xs text-ink-3 italic px-1">
                Select from below or type custom tags…
              </span>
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

        {/* Custom Tag Input */}
        <div>
          <Label className="text-xs font-semibold text-ink-2">Add New / Custom Tag</Label>
          <div className="flex items-center gap-2 mt-1">
            <Input
              value={customTagInput}
              onChange={(e) => setCustomTagInput(e.target.value)}
              placeholder="e.g. VIP, Follow-up (comma-separated)"
              className="h-9 text-xs rounded-xl"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddCustomTag();
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleAddCustomTag}
              disabled={!customTagInput.trim()}
              className="h-9 px-3 text-xs rounded-xl font-medium shrink-0"
            >
              <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-1" />
              Add
            </Button>
          </div>
        </div>

        {/* Existing Colored Tags with Hierarchy */}
        <div className="flex-1 overflow-hidden flex flex-col pt-1">
          <div className="flex items-center justify-between mb-2">
            <Label className="text-xs font-semibold text-ink-2">
              Pick from Existing Tags ({availableTags.length})
            </Label>
            {availableTags.length > 5 && (
              <div className="relative w-40">
                <Search aria-hidden="true" className="w-3 h-3 text-ink-3 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchTag}
                  onChange={(e) => setSearchTag(e.target.value)}
                  placeholder="Filter tags…"
                  className="w-full pl-7 pr-2 py-1 text-[11px] border border-line rounded-lg focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 bg-surface-1"
                />
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto max-h-[160px] p-2 bg-surface-2/50 rounded-xl border border-line">
            {loadingTags ? (
              <div className="flex items-center justify-center py-6 gap-2 text-xs text-ink-3">
                <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-blue-400" />
                Loading tags…
              </div>
            ) : filteredAvailableTags.length === 0 ? (
              <div className="text-center py-4 text-xs text-ink-3">
                {searchTag ? "No matching tags" : "No existing tags found. Type above to add new tags."}
              </div>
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
                      onClick={() => toggleSelectTag(tagObj.name)}
                      className="group transition-transform hover:scale-[1.03] text-left"
                    >
                      <TagBadge
                        tag={tagObj.name}
                        color={tagObj.color}
                        parentName={tagObj.parent_name}
                        showParent={Boolean(tagObj.parent_name)}
                        className={
                          isSelected
                            ? "ring-2 ring-blue-600 ring-offset-1 font-semibold"
                            : "opacity-80 hover:opacity-100"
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

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-3 border-t border-line">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 text-xs font-medium border border-line-2 rounded-xl hover:bg-surface-2 transition-colors"
          >
            Cancel
          </button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={saving || (selectedTagsToAdd.length === 0 && !customTagInput.trim())}
            className="rounded-xl text-xs gap-1.5 bg-[#1877F2] hover:bg-[#3b76f6] text-white font-semibold h-9 px-4"
          >
            {saving ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Plus aria-hidden="true" className="w-3.5 h-3.5" />}
            {saving ? "Adding…" : "Add Tags"}
          </Button>
        </div>
      </div>
    </div>
  );
}
