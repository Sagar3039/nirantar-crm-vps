import { useState, useEffect, useMemo, useRef } from "react";
import {
  Search, Plus, Pencil, Trash2, X, ChevronDown, ChevronRight, ArrowDown, ArrowUp,
  Loader2, FolderPlus, Tag as TagIcon, Palette, GitFork, CornerDownRight,
  ListTree, List, Download, ShieldAlert
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader, PageTabs, Pagination, Segmented, StatCard, StatGrid } from "@/components/app/kit";
import { toast } from "sonner";
import { readSubAccount, writeSubAccount } from "@/lib/tenancyWrites";
import { loadAccountContacts } from "@/lib/contactsData";
import { countTags } from "@/lib/accountStats";
import { tagsOfContacts } from "@/lib/accountStatsModel";
import { watchBulkAction } from "@/lib/bulkActions";
import { startTagJob } from "@/lib/contactsWrite";
import { runningProgressLine } from "@/lib/bulkActionModel";
import { captureSnapshot, isPermissionDenied } from "@/utils/versionHistory";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { SkeletonTable } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import TagBadge from "@/components/common/TagBadge";
import TagColorPicker from "@/components/common/TagColorPicker";
import { DEFAULT_TAG_COLOR } from "@/utils/tagColors";
import { forgetAccountTags } from "@/hooks/useAccountTags";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { useTranslation, Trans } from "@/i18n/react";
import { formatDate, formatTime, formatNumber } from "@/i18n/format";

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

// Format date matching GoHighLevel: "May 14, 2026 01:55 AM"
export function formatGhlDate(dateVal) {
  if (!dateVal) return "—";
  let d;
  if (dateVal?.toDate && typeof dateVal.toDate === "function") {
    d = dateVal.toDate();
  } else if (dateVal?.seconds) {
    d = new Date(dateVal.seconds * 1000);
  } else {
    d = new Date(dateVal);
  }
  if (isNaN(d.getTime())) return "—";

  // In the person's language ("May 14, 2026 01:55 AM" in English).
  return `${formatDate(d, { month: "short", day: "2-digit", year: "numeric" })} ${formatTime(d, { hour: "2-digit", minute: "2-digit" })}`;
}

export default function TagsManager({ accountId }) {
  const { t } = useTranslation("settings");
  const [activeTab, setActiveTab] = useState("tags"); // "tags" | "categories"
  const [viewMode, setViewMode] = useState("hierarchy"); // "hierarchy" | "flat"
  const [tags, setTags] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);

  // Search, sorting & pagination
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState("updated_at");
  const [sortOrder, setSortOrder] = useState("desc"); // 'asc' | 'desc'
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedTags, setSelectedTags] = useState([]);
  const [selectedCategories, setSelectedCategories] = useState([]);

  // Filters
  const [filterCategory, setFilterCategory] = useState("all");
  const [filterHierarchy, setFilterHierarchy] = useState("all"); // "all" | "root_only" | "subs_only" | [parent_id]

  // Expand / collapse for hierarchy tree view (Set of tag IDs)
  const [expandedTagIds, setExpandedTagIds] = useState(new Set());

  // Modals state
  const [showCreateTagModal, setShowCreateTagModal] = useState(false);
  const [showEditTagModal, setShowEditTagModal] = useState(false);
  const [tagToEdit, setTagToEdit] = useState(null);

  const [showCreateCategoryModal, setShowCreateCategoryModal] = useState(false);
  const [showEditCategoryModal, setShowEditCategoryModal] = useState(false);
  const [categoryToEdit, setCategoryToEdit] = useState(null);

  const [showDeleteTagModal, setShowDeleteTagModal] = useState(false);
  const [tagToDelete, setTagToDelete] = useState(null);

  const [showDeleteCategoryModal, setShowDeleteCategoryModal] = useState(false);
  const [categoryToDelete, setCategoryToDelete] = useState(null);

  // Bulk Modals
  const [showBulkCategoryModal, setShowBulkCategoryModal] = useState(false);
  const [showBulkColorModal, setShowBulkColorModal] = useState(false);
  const [showBulkParentModal, setShowBulkParentModal] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [bulkColor, setBulkColor] = useState(DEFAULT_TAG_COLOR);
  const [bulkParentId, setBulkParentId] = useState("");
  const [bulkCategoryId, setBulkCategoryId] = useState("");

  // Quick category assignment modal
  const [showAssignCategoryModal, setShowAssignCategoryModal] = useState(false);
  const [tagForQuickCategory, setTagForQuickCategory] = useState(null);
  const [quickCategoryId, setQuickCategoryId] = useState("");

  // Forms
  const [tagForm, setTagForm] = useState({
    name: "",
    description: "",
    category_id: "",
    parent_id: "",
    color: DEFAULT_TAG_COLOR
  });
  const [categoryForm, setCategoryForm] = useState({ name: "", description: "" });
  const [isSubmitting, setIsSubmitting] = useState(false);
  // A sub-account too large to list every contact: how many there are, and how many tags have been counted so far.
  const [largeTotal, setLargeTotal] = useState(null);
  const [counting, setCounting] = useState(null); // { done, total }
  // Tag jobs this page follows (stopped when it closes; the jobs themselves carry on on the server).
  const tagJobWatchers = useRef(new Set());
  useEffect(() => {
    const watchers = tagJobWatchers.current;
    return () => { watchers.forEach((stop) => stop()); watchers.clear(); };
  }, []);

  // Load ACTUAL tags present on this sub-account and its contacts
  useEffect(() => {
    let isCancelled = false;

    async function loadActualTags() {
      if (!accountId) return;
      setLoading(true);

      try {
        // 1. Fetch SubAccount document
        const subData = await readSubAccount(accountId);

        const loadedCategories = subData?.tag_categories || [];

        const fakeSeedNames = new Set([
          "masterlead1", "salesql", "jcrm", "losangeles", "re-seller",
          "firstseg", "apollo", "client", "f-followup", "client lead", "leak", "scheduled"
        ]);

        // 2. The tags on the contacts and how many contacts have each. Small sub-account: from its whole list. Large one:
        //    the saved tags plus those on the newest contacts, each counted by Firestore.
        let contactTagsMap = new Map();
        try {
          const { contacts, total, complete } = await loadAccountContacts(accountId);
          contactTagsMap = tagsOfContacts(contacts);
          if (!isCancelled) setLargeTotal(complete ? null : total);
          if (!complete) {
            const saved = [...(subData?.tags_meta || []).map(m => m?.name), ...(subData?.tags || [])];
            for (const name of saved) {
              const trimmed = typeof name === "string" ? name.trim() : "";
              if (trimmed && !contactTagsMap.has(trimmed.toLowerCase())) contactTagsMap.set(trimmed.toLowerCase(), { name: trimmed });
            }
            const keys = [...contactTagsMap.keys()];
            const counts = await countTags(accountId, keys.map(k => contactTagsMap.get(k).name), (done, all) => {
              if (!isCancelled) setCounting({ done, total: all });
            });
            // A tag nobody has is left out (as when the list is read); one that could not be counted stays, without a number.
            keys.forEach((k, i) => {
              if (counts[i] === 0) contactTagsMap.delete(k);
              else contactTagsMap.get(k).count = counts[i];
            });
          }
        } catch (cErr) {
          console.warn("Could not query contacts:", cErr);
        } finally {
          if (!isCancelled) setCounting(null);
        }

        // 3. Build unified list of ACTUAL tags
        const tagMap = new Map();

        // A. Add tags from saved tags_meta
        const savedTagsMeta = subData?.tags_meta || [];
        savedTagsMeta.forEach(meta => {
          if (!meta || !meta.name) return;
          const lower = meta.name.toLowerCase();
          const isSeedId = meta.id?.startsWith("seed_");
          if (isSeedId && !contactTagsMap.has(lower)) return;

          tagMap.set(lower, {
            id: meta.id || `tag_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            name: meta.name,
            color: meta.color || DEFAULT_TAG_COLOR,
            parent_id: meta.parent_id || null,
            parent_name: meta.parent_name || "",
            description: meta.description || "",
            category_id: meta.category_id || null,
            category_name: meta.category_name || "",
            contact_count: contactTagsMap.get(lower)?.count || 0,
            created_at: meta.created_at || contactTagsMap.get(lower)?.earliestDate || new Date().toISOString(),
            updated_at: meta.updated_at || contactTagsMap.get(lower)?.latestDate || new Date().toISOString(),
          });
        });

        // B. Add tags from subAccount.tags array if not already present
        const savedSubAccountTags = subData?.tags || [];
        savedSubAccountTags.forEach(tagName => {
          if (!tagName || typeof tagName !== "string") return;
          const trimmed = tagName.trim();
          if (!trimmed) return;
          const lower = trimmed.toLowerCase();
          if (fakeSeedNames.has(lower) && !contactTagsMap.has(lower) && !tagMap.has(lower)) {
            return;
          }

          if (!tagMap.has(lower)) {
            tagMap.set(lower, {
              id: `tag_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
              name: trimmed,
              color: DEFAULT_TAG_COLOR,
              parent_id: null,
              parent_name: "",
              description: "",
              category_id: null,
              category_name: "",
              contact_count: contactTagsMap.get(lower)?.count || 0,
              created_at: contactTagsMap.get(lower)?.earliestDate || new Date().toISOString(),
              updated_at: contactTagsMap.get(lower)?.latestDate || new Date().toISOString(),
            });
          }
        });

        // C. Add all tags discovered from actual contacts
        contactTagsMap.forEach((info, lower) => {
          if (!tagMap.has(lower)) {
            tagMap.set(lower, {
              id: `tag_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
              name: info.name,
              color: DEFAULT_TAG_COLOR,
              parent_id: null,
              parent_name: "",
              description: "",
              category_id: null,
              category_name: "",
              contact_count: info.count,
              created_at: info.earliestDate || new Date().toISOString(),
              updated_at: info.latestDate || new Date().toISOString(),
            });
          } else {
            const existing = tagMap.get(lower);
            existing.contact_count = info.count;
          }
        });

        const actualTags = Array.from(tagMap.values());

        // Validate parent_names
        const idToTag = new Map(actualTags.map(t => [t.id, t]));
        actualTags.forEach(t => {
          if (t.parent_id && idToTag.has(t.parent_id)) {
            t.parent_name = idToTag.get(t.parent_id).name;
          } else {
            t.parent_id = null;
            t.parent_name = "";
          }
        });

        // Default expand all parent tags with sub-tags
        const parentsWithChildren = new Set();
        actualTags.forEach(t => {
          if (t.parent_id) parentsWithChildren.add(t.parent_id);
        });
        setExpandedTagIds(parentsWithChildren);

        // Update SubAccount
        if (subData) {
          try {
            await writeSubAccount(accountId, {
              tags_meta: actualTags,
              tag_categories: loadedCategories,
              tags: actualTags.map(t => t.name)
            }, { quiet: true });
          } catch (syncErr) {
            // Viewers can't write the SubAccount: expected on every visit, so not worth a warning.
            if (isPermissionDenied(syncErr)) console.debug("Tags sync skipped: read-only access to this sub-account");
            else console.warn("Could not sync cleaned tags to SubAccount:", syncErr);
          }
        }

        if (!isCancelled) {
          setCategories(loadedCategories);
          setTags(actualTags);
        }
      } catch (err) {
        console.error("Error loading actual tags:", err);
        toast.error(t("tags.toasts.load_failed"));
      } finally {
        if (!isCancelled) setLoading(false);
      }
    }

    loadActualTags();

    return () => {
      isCancelled = true;
    };
  }, [accountId]);

  // Persist tags & categories to SubAccount doc
  const saveToSubAccount = async (newTags, newCategories = categories) => {
    forgetAccountTags(accountId); // the tag boxes' suggestions read the list again
    try {
      const tagNames = newTags.map(t => t.name);
      // For staff this records nothing (only account admins may create snapshots) and stays quiet; the catch only
      // makes sure a snapshot problem can never block the tag save below.
      await captureSnapshot({
        subAccountId: accountId,
        scope: "settings",
        payload: { tags: tagNames },
        summary: "Tags updated"
      }).catch(() => {});

      await writeSubAccount(accountId, {
        tags_meta: newTags,
        tag_categories: newCategories,
        tags: tagNames
      }, { label: t("tags.title") });
    } catch (err) {
      console.warn("Error updating SubAccount with tags:", err);
    }
    if (accountOnVps(accountId)) {
      // The sub-account's tag list on the VPS (account_tags: tag boxes, workflows, contacts) follows: new / recoloured
      // tags are saved there, removed ones taken off. Categories and parent tags stay on the SubAccount settings.
      const base = `/v1/accounts/${encodeURIComponent(accountId)}/tag-list`;
      const keep = new Set(newTags.map(t => String(t.name || "").trim().toLowerCase()));
      try {
        await Promise.all([
          ...newTags.filter(t => t?.name).map(t => vpsRequest("POST", base, { body: { name: t.name, color: t.color || null } })),
          ...tags.filter(t => t?.name && !keep.has(String(t.name).trim().toLowerCase())).map(t => vpsRequest("DELETE", `${base}/${encodeURIComponent(t.name)}`)),
        ]);
      } catch (err) {
        console.warn("Tag list on the VPS not updated:", err?.message);
      }
    }
  };

  /**
   * Renames a tag on every contact ({ op: "rename", tag, to }) or takes tags off them ({ op: "delete", tags }). It runs
   * on the server as a bulk job (functions/src/contacts/tagJob.js): closing this tab or switching sub-account does not
   * stop it. A toast follows its progress while the page is open; the Bulk Actions tab, the header indicator and a
   * bell entry when it ends show it everywhere. Never throws: the tag list itself is already saved.
   */
  const runTagJob = async (request) => {
    const what = request.op === "rename" ? `"${request.tag}"` : request.tags.length === 1 ? `"${request.tags[0]}"` : t("tags.job.n_tags", { count: request.tags.length });
    const toastId = `tag-job-${request.op}-${(request.tag || request.tags.join(",")).toLowerCase()}`;
    try {
      const r = await startTagJob({ accountId, ...request });
      if (!r?.actionId) return; // no contact carries it
      toast.loading(t("tags.job.running", { title: r.title }), { id: toastId });
      let done = false;
      let stop = null;
      const end = () => {
        done = true;
        if (stop) { stop(); tagJobWatchers.current.delete(stop); }
      };
      stop = watchBulkAction(r.actionId, (v) => {
        if (done) return;
        if (v.running) {
          toast.loading(`${v.title} · ${runningProgressLine(v)}`, { id: toastId });
          return;
        }
        const n = Number(v.stats?.succeeded) || 0;
        const on = t("tags.job.contacts", { count: n, n: formatNumber(n) });
        const verb = request.op === "rename" ? t("tags.job.renamed", { what, to: request.to, on }) : t("tags.job.removed", { what, on });
        if (v.status === "completed") toast.success(t("tags.job.done", { verb }), { id: toastId });
        else if (v.status === "cancelled") toast.error(t("tags.job.cancelled", { verb }), { id: toastId });
        else toast.error(t("tags.job.stopped", { verb, error: v.lastError || t("tags.job.some_failed") }), { id: toastId });
        end();
      });
      if (done) stop();
      else tagJobWatchers.current.add(stop);
    } catch (err) {
      console.warn("Tag job not started:", err);
      toast.error(t("tags.job.not_started", { what, error: err?.message || t("tags.job.could_not_start") }), { id: toastId });
    }
  };

  // Build hierarchy maps & counts
  const { rootTags, tagChildrenMap, tagIdMap, stats } = useMemo(() => {
    const idMap = new Map();
    const childrenMap = new Map();
    let totalTaggedContacts = 0;

    tags.forEach(t => {
      idMap.set(t.id, t);
      childrenMap.set(t.id, []);
      totalTaggedContacts += (t.contact_count || 0);
    });

    const roots = [];
    let subTagCount = 0;

    tags.forEach(t => {
      if (t.parent_id && idMap.has(t.parent_id) && t.parent_id !== t.id) {
        childrenMap.get(t.parent_id).push(t);
        subTagCount++;
      } else {
        roots.push(t);
      }
    });

    return {
      rootTags: roots,
      tagChildrenMap: childrenMap,
      tagIdMap: idMap,
      stats: {
        total: tags.length,
        roots: roots.length,
        subTags: subTagCount,
        categories: categories.length,
        contacts: totalTaggedContacts,
      }
    };
  }, [tags, categories]);

  // Map category ID to count of tags
  const categoryTagCounts = useMemo(() => {
    const counts = {};
    tags.forEach(t => {
      if (t.category_id) {
        counts[t.category_id] = (counts[t.category_id] || 0) + 1;
      }
    });
    return counts;
  }, [tags]);

  // Filter and sort tags (FLAT list)
  const filteredTags = useMemo(() => {
    return tags.filter(t => {
      // Category filter
      if (filterCategory !== "all") {
        if (filterCategory === "none" && t.category_id) return false;
        if (filterCategory !== "none" && t.category_id !== filterCategory) return false;
      }
      // Hierarchy filter
      if (filterHierarchy === "root_only" && t.parent_id) return false;
      if (filterHierarchy === "subs_only" && !t.parent_id) return false;
      if (filterHierarchy !== "all" && filterHierarchy !== "root_only" && filterHierarchy !== "subs_only") {
        if (t.parent_id !== filterHierarchy) return false;
      }
      // Search filter
      if (search.trim()) {
        const queryStr = search.toLowerCase();
        const matchName = t.name?.toLowerCase().includes(queryStr);
        const matchParent = t.parent_name?.toLowerCase().includes(queryStr);
        const matchDesc = t.description?.toLowerCase().includes(queryStr);
        const matchCat = t.category_name?.toLowerCase().includes(queryStr);
        if (!matchName && !matchParent && !matchDesc && !matchCat) return false;
      }
      return true;
    }).sort((a, b) => {
      let aVal = a[sortField] || "";
      let bVal = b[sortField] || "";

      if (sortField === "created_at" || sortField === "updated_at") {
        const aTime = new Date(aVal).getTime() || 0;
        const bTime = new Date(bVal).getTime() || 0;
        return sortOrder === "desc" ? bTime - aTime : aTime - bTime;
      }

      if (sortField === "contact_count") {
        return sortOrder === "desc" ? (b.contact_count || 0) - (a.contact_count || 0) : (a.contact_count || 0) - (b.contact_count || 0);
      }

      aVal = String(aVal).toLowerCase();
      bVal = String(bVal).toLowerCase();
      if (aVal === bVal) return 0;
      return sortOrder === "desc" ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }, [tags, search, sortField, sortOrder, filterCategory, filterHierarchy]);

  // Hierarchical display rows calculation (for Tree View)
  const hierarchicalRows = useMemo(() => {
    // If there's an active search query or filters, show matching items with tree context
    const matchingIds = new Set(filteredTags.map(t => t.id));

    const rows = [];
    const rootsSorted = [...rootTags].sort((a, b) => {
      let aVal = a[sortField] || "";
      let bVal = b[sortField] || "";
      if (sortField === "created_at" || sortField === "updated_at") {
        const aTime = new Date(aVal).getTime() || 0;
        const bTime = new Date(bVal).getTime() || 0;
        return sortOrder === "desc" ? bTime - aTime : aTime - bTime;
      }
      if (sortField === "contact_count") {
        return sortOrder === "desc" ? (b.contact_count || 0) - (a.contact_count || 0) : (a.contact_count || 0) - (b.contact_count || 0);
      }
      aVal = String(aVal).toLowerCase();
      bVal = String(bVal).toLowerCase();
      return sortOrder === "desc" ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });

    rootsSorted.forEach(root => {
      const children = tagChildrenMap.get(root.id) || [];
      const hasChildren = children.length > 0;
      const rootMatches = matchingIds.has(root.id);
      const anyChildMatches = children.some(c => matchingIds.has(c.id));

      // Include root if it matches or any child matches (or no search filter active)
      if (search.trim() || filterCategory !== "all" || filterHierarchy !== "all") {
        if (!rootMatches && !anyChildMatches) return;
      }

      const isExpanded = expandedTagIds.has(root.id) || search.trim().length > 0;

      rows.push({
        ...root,
        isRoot: true,
        hasChildren,
        subCount: children.length,
        isExpanded,
      });

      if (isExpanded && hasChildren) {
        children.forEach(child => {
          if (search.trim() || filterCategory !== "all" || filterHierarchy !== "all") {
            if (!matchingIds.has(child.id) && !rootMatches) return;
          }
          rows.push({
            ...child,
            isRoot: false,
            parentName: root.name,
            parentColor: root.color,
          });
        });
      }
    });

    return rows;
  }, [rootTags, tagChildrenMap, filteredTags, search, filterCategory, filterHierarchy, sortField, sortOrder, expandedTagIds]);

  // Toggle tree node expansion
  const toggleExpand = (tagId) => {
    setExpandedTagIds(prev => {
      const next = new Set(prev);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
  };

  const expandAll = () => {
    const all = new Set();
    tags.forEach(t => {
      if ((tagChildrenMap.get(t.id) || []).length > 0) all.add(t.id);
    });
    setExpandedTagIds(all);
  };

  const collapseAll = () => {
    setExpandedTagIds(new Set());
  };

  // Filter and sort categories
  const filteredCategories = useMemo(() => {
    return categories.filter(c => {
      if (search.trim()) {
        const queryStr = search.toLowerCase();
        const matchName = c.name?.toLowerCase().includes(queryStr);
        const matchDesc = c.description?.toLowerCase().includes(queryStr);
        if (!matchName && !matchDesc) return false;
      }
      return true;
    }).sort((a, b) => {
      if (sortField === "tag_count") {
        const aCount = categoryTagCounts[a.id] || 0;
        const bCount = categoryTagCounts[b.id] || 0;
        return sortOrder === "desc" ? bCount - aCount : aCount - bCount;
      }
      let aVal = a[sortField] || "";
      let bVal = b[sortField] || "";

      if (sortField === "created_at" || sortField === "updated_at") {
        const aTime = new Date(aVal).getTime() || 0;
        const bTime = new Date(bVal).getTime() || 0;
        return sortOrder === "desc" ? bTime - aTime : aTime - bTime;
      }

      aVal = String(aVal).toLowerCase();
      bVal = String(bVal).toLowerCase();
      if (aVal === bVal) return 0;
      return sortOrder === "desc" ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }, [categories, search, sortField, sortOrder, categoryTagCounts]);

  // Active items for pagination
  const currentItems = useMemo(() => {
    if (activeTab === "categories") return filteredCategories;
    return viewMode === "hierarchy" ? hierarchicalRows : filteredTags;
  }, [activeTab, viewMode, filteredCategories, hierarchicalRows, filteredTags]);

  const paginatedItems = currentItems.slice((page - 1) * pageSize, page * pageSize);

  useEffect(() => {
    setPage(1);
    setSelectedTags([]);
    setSelectedCategories([]);
  }, [activeTab, viewMode, search, pageSize, filterCategory, filterHierarchy]);

  // Sorting handler
  const handleSort = (field) => {
    if (sortField === field) {
      setSortOrder(prev => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortOrder("asc");
    }
  };

  // Selection handlers
  const toggleSelectAllTags = () => {
    const pageTagIds = paginatedItems.map(t => t.id);
    const allSelected = pageTagIds.every(id => selectedTags.includes(id));
    if (allSelected) {
      setSelectedTags(prev => prev.filter(id => !pageTagIds.includes(id)));
    } else {
      setSelectedTags(prev => Array.from(new Set([...prev, ...pageTagIds])));
    }
  };

  const toggleSelectTag = (id) => {
    setSelectedTags(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const toggleSelectAllCategories = () => {
    if (selectedCategories.length === paginatedItems.length) {
      setSelectedCategories([]);
    } else {
      setSelectedCategories(paginatedItems.map(c => c.id));
    }
  };

  const toggleSelectCategory = (id) => {
    setSelectedCategories(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  // CREATE TAG (with Color & Parent)
  const handleOpenCreateTag = (initialParentId = "") => {
    setTagForm({
      name: "",
      description: "",
      category_id: "",
      parent_id: initialParentId,
      color: DEFAULT_TAG_COLOR
    });
    setShowCreateTagModal(true);
  };

  const handleCreateTag = async (e) => {
    e?.preventDefault();
    const trimmed = tagForm.name.trim();
    if (!trimmed) {
      toast.error(t("tags.errors.name_required"));
      return;
    }

    if (tags.some(x => x.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error(t("tags.errors.name_taken"));
      return;
    }

    setIsSubmitting(true);
    try {
      const selectedCategory = categories.find(c => c.id === tagForm.category_id);
      const selectedParent = tags.find(t => t.id === tagForm.parent_id);

      const newTag = {
        id: `tag_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        name: trimmed,
        color: tagForm.color || DEFAULT_TAG_COLOR,
        parent_id: selectedParent ? selectedParent.id : null,
        parent_name: selectedParent ? selectedParent.name : "",
        description: tagForm.description.trim(),
        category_id: selectedCategory ? selectedCategory.id : null,
        category_name: selectedCategory ? selectedCategory.name : "",
        contact_count: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      const nextTags = [newTag, ...tags];
      setTags(nextTags);
      if (newTag.parent_id) {
        setExpandedTagIds(prev => new Set([...prev, newTag.parent_id]));
      }
      await saveToSubAccount(nextTags, categories);

      toast.success(
        selectedParent
          ? t("tags.toasts.sub_created", { name: trimmed, parent: selectedParent.name })
          : t("tags.toasts.created", { name: trimmed })
      );
      setShowCreateTagModal(false);
      setTagForm({ name: "", description: "", category_id: "", parent_id: "", color: DEFAULT_TAG_COLOR });
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.create_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // EDIT TAG
  const handleOpenEditTag = (tag) => {
    setTagToEdit(tag);
    setTagForm({
      name: tag.name || "",
      description: tag.description || "",
      category_id: tag.category_id || "",
      parent_id: tag.parent_id || "",
      color: tag.color || DEFAULT_TAG_COLOR,
    });
    setShowEditTagModal(true);
  };

  const handleUpdateTag = async (e) => {
    e?.preventDefault();
    if (!tagToEdit) return;
    const trimmed = tagForm.name.trim();
    if (!trimmed) {
      toast.error(t("tags.errors.name_required"));
      return;
    }

    if (tags.some(x => x.id !== tagToEdit.id && x.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error(t("tags.errors.name_taken"));
      return;
    }

    // Cyclic parent check: cannot set parent to itself or any child
    if (tagForm.parent_id === tagToEdit.id) {
      toast.error(t("tags.errors.own_parent"));
      return;
    }

    // Check if the selected parent is a descendant of this tag
    const descendants = new Set();
    const findChildren = (pid) => {
      const children = tags.filter(t => t.parent_id === pid);
      children.forEach(c => {
        descendants.add(c.id);
        findChildren(c.id);
      });
    };
    findChildren(tagToEdit.id);

    if (descendants.has(tagForm.parent_id)) {
      toast.error(t("tags.errors.circular"));
      return;
    }

    setIsSubmitting(true);
    try {
      const selectedCategory = categories.find(c => c.id === tagForm.category_id);
      const selectedParent = tags.find(t => t.id === tagForm.parent_id);
      const nameChanged = tagToEdit.name !== trimmed;

      const updates = {
        name: trimmed,
        color: tagForm.color || DEFAULT_TAG_COLOR,
        parent_id: selectedParent ? selectedParent.id : null,
        parent_name: selectedParent ? selectedParent.name : "",
        description: tagForm.description.trim(),
        category_id: selectedCategory ? selectedCategory.id : null,
        category_name: selectedCategory ? selectedCategory.name : "",
        updated_at: new Date().toISOString(),
      };

      // Also if this tag was renamed, update parent_name for any tags that have this tag as parent
      let nextTags = tags.map(t => {
        if (t.id === tagToEdit.id) {
          return { ...t, ...updates };
        }
        if (nameChanged && t.parent_id === tagToEdit.id) {
          return { ...t, parent_name: trimmed };
        }
        return t;
      });

      setTags(nextTags);
      if (updates.parent_id) {
        setExpandedTagIds(prev => new Set([...prev, updates.parent_id]));
      }
      await saveToSubAccount(nextTags, categories);

      if (nameChanged) {
        await runTagJob({ op: "rename", tag: tagToEdit.name, to: trimmed });
      }

      toast.success(t("tags.toasts.updated"));
      setShowEditTagModal(false);
      setTagToEdit(null);
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.update_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // QUICK COLOR CHANGE (Directly from table row popover)
  const handleQuickColorChange = async (tag, newColor) => {
    try {
      const nextTags = tags.map(t => t.id === tag.id ? { ...t, color: newColor, updated_at: new Date().toISOString() } : t);
      setTags(nextTags);
      await saveToSubAccount(nextTags, categories);
      toast.success(t("tags.toasts.color_updated", { name: tag.name }));
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.color_failed"));
    }
  };

  // DELETE TAG
  const handleOpenDeleteTag = (tag) => {
    setTagToDelete(tag);
    setShowDeleteTagModal(true);
  };

  const handleDeleteTag = async () => {
    if (!tagToDelete) return;
    setIsSubmitting(true);
    try {
      // If tag had sub-tags, promote them to root tags so no child tags are orphaned
      const nextTags = tags
        .filter(t => t.id !== tagToDelete.id)
        .map(t => t.parent_id === tagToDelete.id ? { ...t, parent_id: null, parent_name: "" } : t);

      setTags(nextTags);
      setSelectedTags(prev => prev.filter(id => id !== tagToDelete.id));
      await saveToSubAccount(nextTags, categories);

      // Remove from contacts
      await runTagJob({ op: "delete", tags: [tagToDelete.name] });

      toast.success(t("tags.toasts.deleted", { name: tagToDelete.name }));
      setShowDeleteTagModal(false);
      setTagToDelete(null);
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.delete_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // BULK DELETE TAGS
  const handleBulkDeleteTags = async () => {
    if (selectedTags.length === 0) return;
    setIsSubmitting(true);
    try {
      const tagsToDeleteList = tags.filter(t => selectedTags.includes(t.id));
      const deletedIds = new Set(selectedTags);

      // One server job takes all of them off the contacts.
      await runTagJob({ op: "delete", tags: tagsToDeleteList.map((t) => t.name) });

      // Promote any children of deleted tags to root
      const nextTags = tags
        .filter(t => !deletedIds.has(t.id))
        .map(t => deletedIds.has(t.parent_id) ? { ...t, parent_id: null, parent_name: "" } : t);

      setTags(nextTags);
      setSelectedTags([]);
      await saveToSubAccount(nextTags, categories);

      toast.success(t("tags.toasts.bulk_deleted", { count: tagsToDeleteList.length }));
      setShowBulkDeleteModal(false);
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.bulk_delete_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // BULK COLOR ASSIGN
  const handleBulkAssignColor = async () => {
    if (selectedTags.length === 0) return;
    setIsSubmitting(true);
    try {
      const nextTags = tags.map(t => {
        if (selectedTags.includes(t.id)) {
          return { ...t, color: bulkColor, updated_at: new Date().toISOString() };
        }
        return t;
      });

      setTags(nextTags);
      await saveToSubAccount(nextTags, categories);

      toast.success(t("tags.toasts.bulk_color", { count: selectedTags.length }));
      setShowBulkColorModal(false);
      setSelectedTags([]);
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.bulk_color_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // BULK PARENT ASSIGN (Tag under another tag)
  const handleBulkAssignParent = async () => {
    if (selectedTags.length === 0) return;
    setIsSubmitting(true);
    try {
      const parentTag = tags.find(t => t.id === bulkParentId);
      const parentId = parentTag ? parentTag.id : null;
      const parentName = parentTag ? parentTag.name : "";

      const nextTags = tags.map(t => {
        if (selectedTags.includes(t.id)) {
          if (t.id === parentId) return t; // Skip self
          return {
            ...t,
            parent_id: parentId,
            parent_name: parentName,
            updated_at: new Date().toISOString()
          };
        }
        return t;
      });

      setTags(nextTags);
      if (parentId) {
        setExpandedTagIds(prev => new Set([...prev, parentId]));
      }
      await saveToSubAccount(nextTags, categories);

      toast.success(
        parentTag
          ? t("tags.toasts.bulk_moved", { count: selectedTags.length, parent: parentTag.name })
          : t("tags.toasts.bulk_top_level", { count: selectedTags.length })
      );
      setShowBulkParentModal(false);
      setSelectedTags([]);
      setBulkParentId("");
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.bulk_parent_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // BULK CATEGORY ASSIGN
  const handleBulkAssignCategory = async () => {
    if (selectedTags.length === 0) return;
    setIsSubmitting(true);
    try {
      const selectedCategory = categories.find(c => c.id === bulkCategoryId);
      const catId = selectedCategory ? selectedCategory.id : null;
      const catName = selectedCategory ? selectedCategory.name : "";

      const nextTags = tags.map(t => {
        if (selectedTags.includes(t.id)) {
          return { ...t, category_id: catId, category_name: catName, updated_at: new Date().toISOString() };
        }
        return t;
      });

      setTags(nextTags);
      await saveToSubAccount(nextTags, categories);

      toast.success(t("tags.toasts.bulk_category", { count: selectedTags.length }));
      setShowBulkCategoryModal(false);
      setSelectedTags([]);
      setBulkCategoryId("");
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.bulk_category_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // QUICK ASSIGN CATEGORY ON ROW CLICK
  const handleOpenQuickCategory = (tag) => {
    setTagForQuickCategory(tag);
    setQuickCategoryId(tag.category_id || "");
    setShowAssignCategoryModal(true);
  };

  const handleSaveQuickCategory = async () => {
    if (!tagForQuickCategory) return;
    setIsSubmitting(true);
    try {
      const selectedCategory = categories.find(c => c.id === quickCategoryId);
      const catId = selectedCategory ? selectedCategory.id : null;
      const catName = selectedCategory ? selectedCategory.name : "";

      const nextTags = tags.map(t => {
        if (t.id === tagForQuickCategory.id) {
          return { ...t, category_id: catId, category_name: catName, updated_at: new Date().toISOString() };
        }
        return t;
      });

      setTags(nextTags);
      await saveToSubAccount(nextTags, categories);

      toast.success(t("tags.toasts.category_assigned"));
      setShowAssignCategoryModal(false);
      setTagForQuickCategory(null);
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.category_update_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // CREATE CATEGORY
  const handleOpenCreateCategory = () => {
    setCategoryForm({ name: "", description: "" });
    setShowCreateCategoryModal(true);
  };

  const handleCreateCategory = async (e) => {
    e?.preventDefault();
    const trimmed = categoryForm.name.trim();
    if (!trimmed) {
      toast.error(t("tags.errors.category_required"));
      return;
    }

    if (categories.some(c => c.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error(t("tags.errors.category_taken"));
      return;
    }

    setIsSubmitting(true);
    try {
      const newCategory = {
        id: `cat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        name: trimmed,
        description: categoryForm.description.trim(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      const nextCategories = [newCategory, ...categories];
      setCategories(nextCategories);
      await saveToSubAccount(tags, nextCategories);

      toast.success(t("tags.toasts.category_created", { name: trimmed }));
      setShowCreateCategoryModal(false);
      setCategoryForm({ name: "", description: "" });
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.category_create_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // EDIT CATEGORY
  const handleOpenEditCategory = (category) => {
    setCategoryToEdit(category);
    setCategoryForm({
      name: category.name || "",
      description: category.description || ""
    });
    setShowEditCategoryModal(true);
  };

  const handleUpdateCategory = async (e) => {
    e?.preventDefault();
    if (!categoryToEdit) return;
    const trimmed = categoryForm.name.trim();
    if (!trimmed) {
      toast.error(t("tags.errors.category_required"));
      return;
    }

    if (categories.some(c => c.id !== categoryToEdit.id && c.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error(t("tags.errors.category_taken"));
      return;
    }

    setIsSubmitting(true);
    try {
      const updates = {
        name: trimmed,
        description: categoryForm.description.trim(),
        updated_at: new Date().toISOString(),
      };

      const nextCategories = categories.map(c => c.id === categoryToEdit.id ? { ...c, ...updates } : c);
      setCategories(nextCategories);

      const nextTags = tags.map(t => t.category_id === categoryToEdit.id ? { ...t, category_name: trimmed } : t);
      setTags(nextTags);

      await saveToSubAccount(nextTags, nextCategories);

      toast.success(t("tags.toasts.category_updated"));
      setShowEditCategoryModal(false);
      setCategoryToEdit(null);
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.category_update_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // DELETE CATEGORY
  const handleOpenDeleteCategory = (category) => {
    setCategoryToDelete(category);
    setShowDeleteCategoryModal(true);
  };

  const handleDeleteCategory = async () => {
    if (!categoryToDelete) return;
    setIsSubmitting(true);
    try {
      const nextCategories = categories.filter(c => c.id !== categoryToDelete.id);
      setSelectedCategories(prev => prev.filter(id => id !== categoryToDelete.id));
      setCategories(nextCategories);

      const nextTags = tags.map(t => t.category_id === categoryToDelete.id ? { ...t, category_id: null, category_name: "" } : t);
      setTags(nextTags);

      await saveToSubAccount(nextTags, nextCategories);

      toast.success(t("tags.toasts.category_deleted", { name: categoryToDelete.name }));
      setShowDeleteCategoryModal(false);
      setCategoryToDelete(null);
    } catch (err) {
      console.error(err);
      toast.error(t("tags.toasts.category_delete_failed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Switch to Tags tab filtered by category
  const viewTagsInCategory = (categoryId) => {
    setActiveTab("tags");
    setFilterCategory(categoryId);
  };

  // Export Tags to CSV
  const handleExportCsv = () => {
    if (tags.length === 0) {
      toast.error(t("tags.toasts.nothing_to_export"));
      return;
    }

    const headers = ["Tag Name", "Parent Tag", "Hierarchy Path", "Color", "Category", "Contact Count", "Description", "Created (ISO)", "Updated (ISO)"];
    const rows = tags.map(t => [
      `"${(t.name || "").replace(/"/g, '""')}"`,
      `"${(t.parent_name || "").replace(/"/g, '""')}"`,
      `"${((t.parent_name ? `${t.parent_name} > ` : "") + t.name).replace(/"/g, '""')}"`,
      `"${t.color || DEFAULT_TAG_COLOR}"`,
      `"${(t.category_name || "").replace(/"/g, '""')}"`,
      t.contact_count ?? "",
      `"${(t.description || "").replace(/"/g, '""')}"`,
      `"${t.created_at || ""}"`,
      `"${t.updated_at || ""}"`
    ]);

    const csvContent = [headers.join(","), ...rows.map(r => r.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `crm_tags_${new Date().toISOString().split("T")[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success(t("tags.toasts.exported", { count: tags.length }));
  };

  // Helper for available parent choices in Edit modal (avoids circular loops)
  const availableParentsForEdit = useMemo(() => {
    if (!tagToEdit) return rootTags;
    // Disallow self and any of its descendants
    const invalidIds = new Set([tagToEdit.id]);
    const collectChildren = (pid) => {
      tags.filter(t => t.parent_id === pid).forEach(c => {
        invalidIds.add(c.id);
        collectChildren(c.id);
      });
    };
    collectChildren(tagToEdit.id);

    return tags.filter(t => !invalidIds.has(t.id));
  }, [tagToEdit, tags, rootTags]);

  return (
    <div className="flex flex-col h-full gap-6">
      <PageHeader
        title={t("tags.title")}
        description={t("tags.description")}
        actions={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={handleExportCsv}>
              <Download aria-hidden="true" className="w-4 h-4" /> {t("tags.actions.export_csv")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={handleOpenCreateCategory}>
              <FolderPlus aria-hidden="true" className="w-4 h-4" /> {t("tags.actions.create_category")}
            </Button>
            <Button type="button" size="sm" onClick={() => handleOpenCreateTag()}>
              <Plus aria-hidden="true" className="w-4 h-4" /> {t("tags.actions.create_tag")}
            </Button>
          </>
        }
      />

      <StatGrid className="lg:grid-cols-5">
        <StatCard label={t("tags.stats.total")} value={stats.total} />
        <StatCard label={t("tags.stats.top_level")} value={stats.roots} />
        <StatCard label={t("tags.stats.sub_tags")} value={stats.subTags} />
        <StatCard label={t("tags.stats.categories")} value={stats.categories} />
        <StatCard label={t("tags.stats.contacts")} value={`${formatNumber(stats.contacts)}${tags.some(x => x.contact_count === null) ? "+" : ""}`} />
      </StatGrid>

      {largeTotal !== null && !loading && (
        <p className="text-[12.5px] text-ink-3">
          {t("tags.large_note", { count: largeTotal, total: formatNumber(largeTotal) })}
        </p>
      )}

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-line">
        <PageTabs
          className="border-b-0"
          value={activeTab}
          onChange={(k) => { setActiveTab(k); if (k === "tags") setFilterCategory("all"); }}
          items={[
            { key: "tags", label: t("tags.tabs.tags"), count: tags.length },
            { key: "categories", label: t("tags.tabs.categories"), count: categories.length },
          ]}
        />

        {/* View Mode Toggle (Hierarchy Tree vs Flat) */}
        {activeTab === "tags" && (
          <div className="flex items-center gap-2 pb-2">
            <Segmented
              value={viewMode}
              onChange={setViewMode}
              items={[
                { key: "hierarchy", label: <span className="inline-flex items-center gap-1.5"><ListTree aria-hidden="true" className="w-3.5 h-3.5" />{t("tags.view.tree")}</span> },
                { key: "flat", label: <span className="inline-flex items-center gap-1.5"><List aria-hidden="true" className="w-3.5 h-3.5" />{t("tags.view.flat")}</span> },
              ]}
            />
            {viewMode === "hierarchy" && (
              <div className="flex items-center gap-1 text-xs text-ink-3">
                <button
                  type="button"
                  onClick={expandAll}
                  className="h-7 px-2 rounded-md transition-colors hover:text-ink hover:bg-surface-3"
                >
                  {t("tags.view.expand_all")}
                </button>
                <span>·</span>
                <button
                  type="button"
                  onClick={collapseAll}
                  className="h-7 px-2 rounded-md transition-colors hover:text-ink hover:bg-surface-3"
                >
                  {t("tags.view.collapse_all")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Card Container */}
      <div className="panel overflow-hidden flex flex-col flex-1 min-h-[480px]">
        {/* Card Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between px-4 py-3 border-b border-line gap-3">
          {/* Left: Bulk Actions or Filters */}
          <div className="flex items-center flex-wrap gap-2.5">
            {activeTab === "tags" && selectedTags.length > 0 ? (
              <div className="flex items-center flex-wrap gap-2">
                <span className="text-xs font-semibold text-ink-2 bg-surface-3 px-2.5 py-1 rounded-md border border-line">
                  {t("tags.selected", { count: selectedTags.length })}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkColorModal(true)}
                  className="h-8 text-xs border-line-2 text-ink-2 hover:bg-surface-2"
                >
                  <Palette aria-hidden="true" className="w-3.5 h-3.5 mr-1 text-ink-3" />
                  {t("tags.bulk.change_color")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkParentModal(true)}
                  className="h-8 text-xs border-line-2 text-ink-2 hover:bg-surface-2"
                >
                  <GitFork aria-hidden="true" className="w-3.5 h-3.5 mr-1 text-ink-3" />
                  {t("tags.bulk.change_parent")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkCategoryModal(true)}
                  className="h-8 text-xs border-line-2 text-ink-2 hover:bg-surface-2"
                >
                  <FolderPlus aria-hidden="true" className="w-3.5 h-3.5 mr-1 text-ink-3" />
                  {t("tags.bulk.category")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkDeleteModal(true)}
                  className="h-8 text-xs border-red-500/30 text-red-400 hover:bg-red-500/10 hover:border-red-500/30"
                >
                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5 mr-1" />
                  {t("common:actions.delete")}
                </Button>
                <button
                  type="button"
                  onClick={() => setSelectedTags([])}
                  className="text-xs text-ink-3 hover:text-ink ml-1 underline"
                >
                  {t("tags.bulk.deselect_all")}
                </button>
              </div>
            ) : activeTab === "categories" && selectedCategories.length > 0 ? (
              <div className="flex items-center gap-2.5">
                <span className="text-xs font-medium text-ink-2 bg-surface-3 px-2.5 py-1 rounded-md border border-line">
                  {t("tags.selected", { count: selectedCategories.length })}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedCategories([])}
                  className="text-xs text-ink-3 hover:text-ink ml-1 underline"
                >
                  {t("tags.bulk.deselect_all")}
                </button>
              </div>
            ) : activeTab === "tags" ? (
              /* Tag Filters */
              <div className="flex items-center flex-wrap gap-2">
                {/* Category Filter */}
                <div className="relative">
                  <select
                    aria-label={t("tags.filters.by_category")}
                    value={filterCategory}
                    onChange={e => setFilterCategory(e.target.value)}
                    className="appearance-none h-8 border border-line rounded-lg pl-3 pr-7 text-[12.5px] text-ink-2 bg-surface-1 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 cursor-pointer font-medium"
                  >
                    <option value="all">{t("tags.filters.all_categories")}</option>
                    <option value="none">{t("tags.no_category")}</option>
                    {categories.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {/* Hierarchy Filter */}
                <div className="relative">
                  <select
                    aria-label={t("tags.filters.by_hierarchy")}
                    value={filterHierarchy}
                    onChange={e => setFilterHierarchy(e.target.value)}
                    className="appearance-none h-8 border border-line rounded-lg pl-3 pr-7 text-[12.5px] text-ink-2 bg-surface-1 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 cursor-pointer font-medium"
                  >
                    <option value="all">{t("tags.filters.all_levels")}</option>
                    <option value="root_only">{t("tags.filters.top_level_only")}</option>
                    <option value="subs_only">{t("tags.filters.sub_tags_only")}</option>
                    {rootTags.map(rt => (
                      <option key={rt.id} value={rt.id}>{t("tags.filters.under", { name: rt.name })}</option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {(filterCategory !== "all" || filterHierarchy !== "all") && (
                  <button
                    type="button"
                    onClick={() => { setFilterCategory("all"); setFilterHierarchy("all"); }}
                    className="h-8 text-[12.5px] text-ink-3 hover:text-ink flex items-center gap-1 font-medium px-2 rounded-md transition-colors hover:bg-surface-2"
                  >
                    <X aria-hidden="true" className="w-3 h-3" /> {t("tags.filters.clear")}
                  </button>
                )}
              </div>
            ) : null}
          </div>

          {/* Right: Search Input */}
          <div className="relative w-full sm:w-72">
            <Search aria-hidden="true" className="w-4 h-4 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label={t("tags.search.label")}
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t("tags.search.placeholder")}
              className="w-full h-8 pl-9 pr-8 text-[13px] text-ink rounded-lg border border-line bg-surface-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 hover:border-line-2 placeholder:text-ink-4 transition-colors"
            />
            {search && (
              <button aria-label={t("tags.search.clear")}
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-3 hover:text-ink-2"
              >
                <X aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Table View */}
        <div className="flex-1 overflow-x-auto min-h-[380px]">
          {loading ? (
            <>
              {counting && (
                <p className="px-4 py-2.5 text-xs text-ink-3 tabular-nums" role="status">
                  {t("tags.counting", { done: formatNumber(counting.done), total: formatNumber(counting.total) })}
                </p>
              )}
              <SkeletonTable rows={8} cols={6} checkbox label={t("tags.loading")} />
            </>
          ) : activeTab === "tags" ? (
            /* TAGS TABLE (Tree or Flat View) */
            <table className="w-full text-[13px] border-collapse">
              <thead>
                <tr className="border-b border-line text-ink-3">
                  <th className="w-12 px-4 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={paginatedItems.length > 0 && paginatedItems.every(x => selectedTags.includes(x.id))}
                      onChange={toggleSelectAllTags}
                      className="rounded border-line-2 accent-primary h-4 w-4 cursor-pointer"
                    />
                  </th>
                  <th
                    onClick={() => handleSort("name")}
                    className="w-[28%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>{viewMode === "hierarchy" ? t("tags.table.name_hierarchy") : t("tags.table.name")}</span>
                      {sortField === "name" && (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </th>
                  <th className="w-14 px-2 h-10 font-medium text-[12px] text-ink-3 text-center">
                    {t("tags.table.color")}
                  </th>
                  <th
                    onClick={() => handleSort("category_name")}
                    className="w-[16%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>{t("tags.table.category")}</span>
                      {sortField === "category_name" && (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("contact_count")}
                    className="w-[12%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2 text-center"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>{t("tags.table.contacts")}</span>
                      {sortField === "contact_count" && (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("updated_at")}
                    className="w-[16%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>{t("tags.table.updated")}</span>
                      {sortField === "updated_at" ? (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      ) : (
                        <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 opacity-40" />
                      )}
                    </div>
                  </th>
                  <th className="w-24 px-4 h-10 font-medium text-[12px] text-ink-3 text-center">
                    {t("tags.table.actions")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paginatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-16 text-ink-3">
                      <div className="flex flex-col items-center gap-2">
                        <div className="grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><TagIcon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" /></div>
                        <p className="text-[14px] font-semibold text-ink">{t("tags.empty.title")}</p>
                        <p className="text-xs text-ink-3 max-w-sm">
                          {search ? t("tags.empty.no_match") : t("tags.empty.body")}
                        </p>
                        <Button
                          type="button"
                          onClick={() => handleOpenCreateTag()}
                          className="mt-2 text-xs bg-primary text-white h-8"
                        >
                          <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-1" />
                          {t("tags.actions.create_tag")}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  paginatedItems.map(tag => {
                    const isChecked = selectedTags.includes(tag.id);
                    const isSubTag = Boolean(tag.parent_id);
                    const isTreeMode = viewMode === "hierarchy";

                    return (
                      <tr
                        key={tag.id}
                        className={cn(
                          "transition-colors hover:bg-surface-2/70",
                          isChecked && "bg-blue-500/5",
                          isTreeMode && isSubTag && "bg-surface-2/40"
                        )}
                      >
                        {/* Checkbox */}
                        <td className="px-4 py-3 text-center">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectTag(tag.id)}
                            className="rounded border-line-2 accent-primary h-4 w-4 cursor-pointer"
                          />
                        </td>

                        {/* Tag Name & Hierarchy Indentation */}
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {/* Tree View connectors */}
                            {isTreeMode && (
                              <>
                                {tag.isRoot ? (
                                  tag.hasChildren ? (
                                    <button
                                      type="button"
                                      onClick={() => toggleExpand(tag.id)}
                                      className="p-1 -ml-1 text-ink-3 hover:text-ink rounded hover:bg-surface-3 transition-colors"
                                      title={tag.isExpanded ? t("tags.row.collapse") : t("tags.row.expand")}
                                    >
                                      {tag.isExpanded ? (
                                        <ChevronDown aria-hidden="true" className="w-4 h-4 text-blue-400" />
                                      ) : (
                                        <ChevronRight aria-hidden="true" className="w-4 h-4 text-ink-3" />
                                      )}
                                    </button>
                                  ) : (
                                    <span className="w-4" />
                                  )
                                ) : (
                                  <div className="flex items-center text-ink-3 pl-4 mr-1">
                                    <CornerDownRight aria-hidden="true" className="w-4 h-4 text-ink-3" />
                                  </div>
                                )}
                              </>
                            )}

                            {/* Tag Badge with Color */}
                            <div className="flex items-center gap-2 flex-wrap">
                              <TagBadge
                                tag={tag.name}
                                color={tag.color || DEFAULT_TAG_COLOR}
                                parentName={viewMode === "flat" ? tag.parent_name : ""}
                                showParent={viewMode === "flat" && Boolean(tag.parent_name)}
                                size="md"
                              />

                              {/* Sub-tags indicator on root tag */}
                              {isTreeMode && tag.isRoot && tag.hasChildren && (
                                <span role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                                  onClick={() => toggleExpand(tag.id)}
                                  className="text-[10px] font-medium text-ink-3 bg-surface-3 hover:bg-surface-4 border border-line px-1.5 py-0.5 rounded cursor-pointer transition-colors"
                                >
                                  {t("tags.row.sub_count", { count: tag.subCount })}
                                </span>
                              )}

                              {/* Description tooltip hint if present */}
                              {tag.description && (
                                <span className="text-[11px] text-ink-3 truncate max-w-[140px]" title={tag.description}>
                                  · {tag.description}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Quick Color Picker Trigger */}
                        <td className="px-2 py-3 text-center">
                          <Popover>
                            <PopoverTrigger asChild>
                              <button aria-label={t("tags.row.change_color", { name: tag.name })}
                                type="button"
                                title={t("tags.row.change_color", { name: tag.name })}
                                className="w-6 h-6 rounded-full border border-line-2 shadow-2xs inline-flex items-center justify-center hover:scale-110 transition-transform cursor-pointer"
                                style={{ backgroundColor: tag.color || DEFAULT_TAG_COLOR }}
                              >
                                <Palette aria-hidden="true" className="w-2.5 h-2.5 text-white drop-shadow mix-blend-difference" />
                              </button>
                            </PopoverTrigger>
                            <PopoverContent className="w-64 p-3 bg-surface-1 shadow-xl rounded-xl border border-line" align="center">
                              <div className="text-xs font-semibold text-ink mb-2">
                                {t("tags.row.change_color_title")}
                              </div>
                              <TagColorPicker
                                value={tag.color || DEFAULT_TAG_COLOR}
                                onChange={(hex) => handleQuickColorChange(tag, hex)}
                                tagName={tag.name}
                                parentName={tag.parent_name}
                                showPreview={true}
                              />
                            </PopoverContent>
                          </Popover>
                        </td>

                        {/* Category */}
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => handleOpenQuickCategory(tag)}
                            className="text-ink-2 font-normal hover:text-ink hover:underline text-left text-[13px]"
                          >
                            {tag.category_name || t("tags.no_category")}
                          </button>
                        </td>

                        {/* Contact Count */}
                        <td className="px-4 py-3 text-center">
                          {tag.contact_count > 0 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11.5px] font-medium tabular-nums bg-surface-3 text-ink-2 border border-line-2">
                              {t("tags.row.contact_count", { count: tag.contact_count })}
                            </span>
                          ) : (
                            <span className="text-ink-3 text-xs">—</span>
                          )}
                        </td>

                        {/* Updated Date */}
                        <td className="px-4 py-3 text-ink-2 text-xs whitespace-nowrap">
                          {formatGhlDate(tag.updated_at)}
                        </td>

                        {/* Row Actions */}
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            {/* Direct "+ Sub-tag" button */}
                            <button aria-label={t("tags.row.add_sub", { name: tag.name })}
                              type="button"
                              onClick={() => handleOpenCreateTag(tag.id)}
                              title={t("tags.row.add_sub", { name: tag.name })}
                              className="text-ink-3 hover:text-blue-400 transition-colors p-1.5 rounded-md hover:bg-blue-500/10"
                            >
                              <GitFork aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label={t("tags.row.edit")}
                              type="button"
                              onClick={() => handleOpenEditTag(tag)}
                              title={t("tags.row.edit")}
                              className="text-ink-3 hover:text-ink transition-colors p-1.5 rounded-md hover:bg-surface-3"
                            >
                              <Pencil aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label={t("tags.row.delete")}
                              type="button"
                              onClick={() => handleOpenDeleteTag(tag)}
                              title={t("tags.row.delete")}
                              className="text-ink-3 hover:text-red-400 transition-colors p-1.5 rounded-md hover:bg-red-500/10"
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            /* CATEGORIES TABLE */
            <table className="w-full text-[13px] border-collapse">
              <thead>
                <tr className="border-b border-line text-ink-3">
                  <th className="w-12 px-4 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={paginatedItems.length > 0 && selectedCategories.length === paginatedItems.length}
                      onChange={toggleSelectAllCategories}
                      className="rounded border-line-2 accent-primary h-4 w-4 cursor-pointer"
                    />
                  </th>
                  <th
                    onClick={() => handleSort("name")}
                    className="w-[28%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>{t("tags.categories.name")}</span>
                      {sortField === "name" && (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("description")}
                    className="w-[24%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>{t("tags.categories.description")}</span>
                      {sortField === "description" && (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("tag_count")}
                    className="w-[14%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>{t("tags.categories.tags")}</span>
                      {sortField === "tag_count" && (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("updated_at")}
                    className="w-[18%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>{t("tags.table.updated")}</span>
                      {sortField === "updated_at" ? (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      ) : (
                        <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 opacity-40" />
                      )}
                    </div>
                  </th>
                  <th className="w-20 px-4 h-10 font-medium text-[12px] text-ink-3 text-center">
                    {t("tags.table.actions")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paginatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-16 text-ink-3">
                      <div className="flex flex-col items-center gap-2">
                        <FolderPlus aria-hidden="true" className="w-8 h-8 text-ink-3" />
                        <p className="font-semibold text-ink-2 text-sm">{t("tags.categories.empty_title")}</p>
                        <p className="text-xs text-ink-3">
                          {search ? t("tags.categories.no_match") : t("tags.categories.empty_body")}
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  paginatedItems.map(cat => {
                    const count = categoryTagCounts[cat.id] || 0;
                    const isChecked = selectedCategories.includes(cat.id);
                    return (
                      <tr
                        key={cat.id}
                        className={cn(
                          "transition-colors hover:bg-surface-2/70",
                          isChecked && "bg-blue-500/5"
                        )}
                      >
                        <td className="px-4 py-3 text-center">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectCategory(cat.id)}
                            className="rounded border-line-2 accent-primary h-4 w-4 cursor-pointer"
                          />
                        </td>
                        <td className="px-4 py-3 font-medium text-ink">
                          {cat.name}
                        </td>
                        <td className="px-4 py-3 text-ink-2 text-xs">
                          {cat.description || <span className="text-ink-3">—</span>}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => viewTagsInCategory(cat.id)}
                            className="text-blue-400 font-normal hover:underline text-xs sm:text-sm"
                          >
                            {t("tags.categories.tag_count", { count })}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-ink-2 text-xs whitespace-nowrap">
                          {formatGhlDate(cat.updated_at)}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button aria-label={t("tags.categories.edit")}
                              type="button"
                              onClick={() => handleOpenEditCategory(cat)}
                              title={t("tags.categories.edit")}
                              className="text-ink-3 hover:text-ink transition-colors p-1.5 rounded hover:bg-surface-3"
                            >
                              <Pencil aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label={t("tags.categories.delete")}
                              type="button"
                              onClick={() => handleOpenDeleteCategory(cat)}
                              title={t("tags.categories.delete")}
                              className="text-ink-3 hover:text-red-400 transition-colors p-1.5 rounded hover:bg-red-500/10"
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Card Footer: Pagination */}
        <Pagination
          page={page}
          pageSize={pageSize}
          total={currentItems.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          pageSizes={PAGE_SIZE_OPTIONS}
        />
      </div>

      {/* CREATE TAG MODAL (with Color Picker & Parent Nesting) */}
      <Dialog open={showCreateTagModal} onOpenChange={setShowCreateTagModal}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.actions.create_tag")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              {t("tags.form.create_description")}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateTag} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.form.name_required")}</Label>
              <Input
                autoFocus
                placeholder={t("tags.form.name_placeholder")}
                value={tagForm.name}
                onChange={e => setTagForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            {/* Tag Color Picker & Live Preview */}
            <div>
              <Label className="text-xs font-semibold text-ink-2 block mb-1.5">{t("tags.form.color")}</Label>
              <TagColorPicker
                value={tagForm.color}
                onChange={c => setTagForm(p => ({ ...p, color: c }))}
                tagName={tagForm.name || t("tags.form.preview")}
                parentName={tags.find(x => x.id === tagForm.parent_id)?.name}
                showPreview={true}
              />
            </div>

            {/* Parent Tag (Hierarchy / "Tag under another tag") */}
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-ink-2 flex items-center gap-1.5">
                  <GitFork aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                  {t("tags.form.parent")}
                </Label>
                <span className="text-[11px] text-ink-3">{t("common:status.optional")}</span>
              </div>
              <p className="text-[11px] text-ink-3 mt-0.5 mb-1.5">
                {t("tags.form.parent_hint_create")}
              </p>
              <div className="relative">
                <select
                  value={tagForm.parent_id}
                  onChange={e => setTagForm(p => ({ ...p, parent_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">{t("tags.form.no_parent")}</option>
                  {rootTags.map(rt => (
                    <option key={rt.id} value={rt.id}>
                      {rt.name}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* Category */}
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-ink-2">{t("tags.table.category")}</Label>
                <button
                  type="button"
                  onClick={() => { setShowCreateTagModal(false); handleOpenCreateCategory(); }}
                  className="text-xs text-blue-400 hover:underline"
                >
                  {t("tags.form.new_category")}
                </button>
              </div>
              <div className="relative mt-1">
                <select
                  value={tagForm.category_id}
                  onChange={e => setTagForm(p => ({ ...p, category_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">{t("tags.no_category")}</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.categories.description")}</Label>
              <Textarea
                placeholder={t("tags.form.notes_placeholder")}
                value={tagForm.description}
                onChange={e => setTagForm(p => ({ ...p, description: e.target.value }))}
                className="mt-1 text-sm resize-none"
                rows={2}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowCreateTagModal(false)}
                className="text-sm h-9"
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !tagForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                {t("tags.actions.create_tag")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* EDIT TAG MODAL (with Color & Hierarchy) */}
      <Dialog open={showEditTagModal} onOpenChange={setShowEditTagModal}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.form.edit_title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              {t("tags.form.edit_description")}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdateTag} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.form.name_required")}</Label>
              <Input
                autoFocus
                placeholder={t("tags.form.name")}
                value={tagForm.name}
                onChange={e => setTagForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            {/* Tag Color Picker & Live Preview */}
            <div>
              <Label className="text-xs font-semibold text-ink-2 block mb-1.5">{t("tags.form.color")}</Label>
              <TagColorPicker
                value={tagForm.color}
                onChange={c => setTagForm(p => ({ ...p, color: c }))}
                tagName={tagForm.name || t("tags.form.preview")}
                parentName={tags.find(x => x.id === tagForm.parent_id)?.name}
                showPreview={true}
              />
            </div>

            {/* Parent Tag (Hierarchy) */}
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-ink-2 flex items-center gap-1.5">
                  <GitFork aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                  {t("tags.form.parent")}
                </Label>
                <span className="text-[11px] text-ink-3">{t("common:status.optional")}</span>
              </div>
              <p className="text-[11px] text-ink-3 mt-0.5 mb-1.5">
                {t("tags.form.parent_hint_edit")}
              </p>
              <div className="relative">
                <select
                  value={tagForm.parent_id}
                  onChange={e => setTagForm(p => ({ ...p, parent_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">{t("tags.form.no_parent")}</option>
                  {availableParentsForEdit.map(pt => (
                    <option key={pt.id} value={pt.id}>
                      {pt.name} {pt.parent_name ? `(${pt.parent_name} / ${pt.name})` : ""}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.table.category")}</Label>
              <div className="relative mt-1">
                <select
                  value={tagForm.category_id}
                  onChange={e => setTagForm(p => ({ ...p, category_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">{t("tags.no_category")}</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.categories.description")}</Label>
              <Textarea
                placeholder={t("tags.form.notes_placeholder")}
                value={tagForm.description}
                onChange={e => setTagForm(p => ({ ...p, description: e.target.value }))}
                className="mt-1 text-sm resize-none"
                rows={2}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowEditTagModal(false)}
                className="text-sm h-9"
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !tagForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                {t("tags.form.save_changes")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* DELETE TAG CONFIRMATION */}
      <Dialog open={showDeleteTagModal} onOpenChange={setShowDeleteTagModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink flex items-center gap-2">
              <ShieldAlert aria-hidden="true" className="w-5 h-5 text-red-500" />
              {t("tags.delete.title")}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="text-xs text-ink-3 mt-1 space-y-2">
              <p>
                <Trans t={t} i18nKey="tags.delete.confirm" values={{ name: tagToDelete?.name }} components={{ b: <span className="font-semibold text-ink" /> }} />
              </p>
              {tagToDelete?.contact_count > 0 && (
                <p className="text-amber-300 bg-amber-500/10 p-2 rounded-md border border-amber-500/30">
                  <Trans t={t} i18nKey="tags.delete.on_contacts" count={tagToDelete.contact_count} values={{ count: tagToDelete.contact_count }} components={{ b: <strong /> }} />
                </p>
              )}
              {tagToDelete && (tagChildrenMap.get(tagToDelete.id) || []).length > 0 && (
                <p className="text-blue-300 bg-blue-500/10 p-2 rounded-md border border-blue-500/30">
                  <Trans t={t} i18nKey="tags.delete.has_subs" count={(tagChildrenMap.get(tagToDelete.id) || []).length} values={{ count: (tagChildrenMap.get(tagToDelete.id) || []).length }} components={{ b: <strong /> }} />
                </p>
              )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowDeleteTagModal(false)}
              className="text-sm h-9"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeleteTag}
              disabled={isSubmitting}
              className="text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              {t("tags.delete.title")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK COLOR CHANGE MODAL */}
      <Dialog open={showBulkColorModal} onOpenChange={setShowBulkColorModal}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.bulk_color.title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              {t("tags.bulk_color.body", { count: selectedTags.length })}
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <TagColorPicker
              value={bulkColor}
              onChange={setBulkColor}
              tagName={t("tags.bulk_color.preview", { count: selectedTags.length })}
              showPreview={true}
            />
          </div>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowBulkColorModal(false)}
              className="text-sm h-9"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleBulkAssignColor}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              {t("tags.bulk_color.apply")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK PARENT CHANGE MODAL (Tag under another tag) */}
      <Dialog open={showBulkParentModal} onOpenChange={setShowBulkParentModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.bulk_parent.title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              {t("tags.bulk_parent.body", { count: selectedTags.length })}
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-ink-2">{t("tags.bulk_parent.label")}</Label>
            <div className="relative mt-1">
              <select
                value={bulkParentId}
                onChange={e => setBulkParentId(e.target.value)}
                className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
              >
                <option value="">{t("tags.bulk_parent.none")}</option>
                {rootTags
                  .filter(rt => !selectedTags.includes(rt.id))
                  .map(rt => (
                    <option key={rt.id} value={rt.id}>{rt.name}</option>
                  ))}
              </select>
              <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowBulkParentModal(false)}
              className="text-sm h-9"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleBulkAssignParent}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              {t("tags.bulk_parent.apply")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK CATEGORY MODAL */}
      <Dialog open={showBulkCategoryModal} onOpenChange={setShowBulkCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.bulk_category.title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              {t("tags.bulk_category.body", { count: selectedTags.length })}
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-ink-2">{t("tags.table.category")}</Label>
            <div className="relative mt-1">
              <select
                value={bulkCategoryId}
                onChange={e => setBulkCategoryId(e.target.value)}
                className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
              >
                <option value="">{t("tags.no_category")}</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowBulkCategoryModal(false)}
              className="text-sm h-9"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleBulkAssignCategory}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              {t("common:actions.apply")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK DELETE CONFIRMATION */}
      <Dialog open={showBulkDeleteModal} onOpenChange={setShowBulkDeleteModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.bulk_delete.title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              {t("tags.bulk_delete.body", { count: selectedTags.length })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowBulkDeleteModal(false)}
              className="text-sm h-9"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleBulkDeleteTags}
              disabled={isSubmitting}
              className="text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              {t("tags.bulk_delete.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* QUICK ASSIGN CATEGORY MODAL */}
      <Dialog open={showAssignCategoryModal} onOpenChange={setShowAssignCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.assign_category.title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              <Trans t={t} i18nKey="tags.assign_category.body" values={{ name: tagForQuickCategory?.name }} components={{ b: <span className="font-semibold text-ink" /> }} />
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-ink-2">{t("tags.table.category")}</Label>
            <div className="relative mt-1">
              <select
                value={quickCategoryId}
                onChange={e => setQuickCategoryId(e.target.value)}
                className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
              >
                <option value="">{t("tags.no_category")}</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowAssignCategoryModal(false)}
              className="text-sm h-9"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleSaveQuickCategory}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              {t("common:actions.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CREATE CATEGORY MODAL */}
      <Dialog open={showCreateCategoryModal} onOpenChange={setShowCreateCategoryModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.categories.create_title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              {t("tags.categories.create_description")}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateCategory} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.categories.name_required")}</Label>
              <Input
                autoFocus
                placeholder={t("tags.categories.name_placeholder")}
                value={categoryForm.name}
                onChange={e => setCategoryForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.categories.description")}</Label>
              <Textarea
                placeholder={t("tags.categories.notes_placeholder")}
                value={categoryForm.description}
                onChange={e => setCategoryForm(p => ({ ...p, description: e.target.value }))}
                className="mt-1 text-sm resize-none"
                rows={3}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowCreateCategoryModal(false)}
                className="text-sm h-9"
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !categoryForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                {t("tags.categories.create_title")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* EDIT CATEGORY MODAL */}
      <Dialog open={showEditCategoryModal} onOpenChange={setShowEditCategoryModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.categories.edit")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              {t("tags.categories.edit_description")}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdateCategory} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.categories.name_required")}</Label>
              <Input
                autoFocus
                placeholder={t("tags.categories.name")}
                value={categoryForm.name}
                onChange={e => setCategoryForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">{t("tags.categories.description")}</Label>
              <Textarea
                placeholder={t("tags.categories.notes_placeholder")}
                value={categoryForm.description}
                onChange={e => setCategoryForm(p => ({ ...p, description: e.target.value }))}
                className="mt-1 text-sm resize-none"
                rows={3}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowEditCategoryModal(false)}
                className="text-sm h-9"
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !categoryForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                {t("tags.form.save_changes")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* DELETE CATEGORY CONFIRMATION */}
      <Dialog open={showDeleteCategoryModal} onOpenChange={setShowDeleteCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tags.categories.delete_title")}</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              <Trans t={t} i18nKey="tags.categories.delete_body" values={{ name: categoryToDelete?.name }} components={{ b: <span className="font-semibold text-ink" /> }} />
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowDeleteCategoryModal(false)}
              className="text-sm h-9"
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeleteCategory}
              disabled={isSubmitting}
              className="text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              {t("tags.categories.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
