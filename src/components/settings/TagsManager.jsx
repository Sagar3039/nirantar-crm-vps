import { useState, useEffect, useMemo, useRef } from "react";
import {
  Search, Plus, Pencil, Trash2, X, ChevronDown, ChevronRight, ArrowDown, ArrowUp,
  Loader2, FolderPlus, Tag as TagIcon, Palette, GitFork, CornerDownRight,
  ListTree, List, Download, ShieldAlert
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader, PageTabs, Segmented, StatCard, StatGrid } from "@/components/app/kit";
import { toast } from "sonner";
import { doc, updateDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import TagBadge from "@/components/common/TagBadge";
import TagColorPicker from "@/components/common/TagColorPicker";
import { DEFAULT_TAG_COLOR } from "@/utils/tagColors";
import { forgetAccountTags } from "@/hooks/useAccountTags";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";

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

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[d.getMonth()];
  const day = String(d.getDate()).padStart(2, "0");
  const year = d.getFullYear();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12;
  hours = hours ? String(hours).padStart(2, "0") : "12";

  return `${month} ${day}, ${year} ${hours}:${minutes} ${ampm}`;
}

export default function TagsManager({ accountId }) {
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
        const subSnap = await getDoc(doc(db, "SubAccount", accountId));
        const subData = subSnap.exists() ? subSnap.data() : null;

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
            await updateDoc(doc(db, "SubAccount", accountId), {
              tags_meta: actualTags,
              tag_categories: loadedCategories,
              tags: actualTags.map(t => t.name)
            });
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
        toast.error("Failed to load tags for this sub-account");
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

      await updateDoc(doc(db, "SubAccount", accountId), {
        tags_meta: newTags,
        tag_categories: newCategories,
        tags: tagNames
      });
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
    const what = request.op === "rename" ? `"${request.tag}"` : request.tags.length === 1 ? `"${request.tags[0]}"` : `${request.tags.length} tags`;
    const toastId = `tag-job-${request.op}-${(request.tag || request.tags.join(",")).toLowerCase()}`;
    try {
      const r = await startTagJob({ accountId, ...request });
      if (!r?.actionId) return; // no contact carries it
      toast.loading(`${r.title}: running on the server. You can close this tab.`, { id: toastId });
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
        const on = `${n.toLocaleString()} contact${n === 1 ? "" : "s"}`;
        const verb = request.op === "rename" ? `${what} renamed to "${request.to}" on ${on}` : `${what} removed from ${on}`;
        if (v.status === "completed") toast.success(`${verb}.`, { id: toastId });
        else if (v.status === "cancelled") toast.error(`Cancelled: ${verb}; the others still carry it.`, { id: toastId });
        else toast.error(`${verb}, then it stopped: ${v.lastError || "some contacts could not be changed"}. See Contacts > Bulk Actions.`, { id: toastId });
        end();
      });
      if (done) stop();
      else tagJobWatchers.current.add(stop);
    } catch (err) {
      console.warn("Tag job not started:", err);
      toast.error(`Contacts still carry ${what}: ${err?.message || "the change could not be started"}. Try again.`, { id: toastId });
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

  const totalPages = Math.max(1, Math.ceil(currentItems.length / pageSize));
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
      toast.error("Tag name is required");
      return;
    }

    if (tags.some(t => t.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error("A tag with this name already exists");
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
          ? `Sub-tag "${trimmed}" created under "${selectedParent.name}"`
          : `Tag "${trimmed}" created successfully`
      );
      setShowCreateTagModal(false);
      setTagForm({ name: "", description: "", category_id: "", parent_id: "", color: DEFAULT_TAG_COLOR });
    } catch (err) {
      console.error(err);
      toast.error("Failed to create tag");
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
      toast.error("Tag name is required");
      return;
    }

    if (tags.some(t => t.id !== tagToEdit.id && t.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error("A tag with this name already exists");
      return;
    }

    // Cyclic parent check: cannot set parent to itself or any child
    if (tagForm.parent_id === tagToEdit.id) {
      toast.error("A tag cannot be its own parent");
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
      toast.error("Cannot select a sub-tag as parent (circular hierarchy)");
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

      toast.success("Tag updated successfully");
      setShowEditTagModal(false);
      setTagToEdit(null);
    } catch (err) {
      console.error(err);
      toast.error("Failed to update tag");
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
      toast.success(`Color updated for "${tag.name}"`);
    } catch (err) {
      console.error(err);
      toast.error("Failed to update color");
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

      toast.success(`Tag "${tagToDelete.name}" deleted`);
      setShowDeleteTagModal(false);
      setTagToDelete(null);
    } catch (err) {
      console.error(err);
      toast.error("Failed to delete tag");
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

      toast.success(`${tagsToDeleteList.length} tag(s) deleted`);
      setShowBulkDeleteModal(false);
    } catch (err) {
      console.error(err);
      toast.error("Failed to delete selected tags");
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

      toast.success(`Color updated for ${selectedTags.length} tag(s)`);
      setShowBulkColorModal(false);
      setSelectedTags([]);
    } catch (err) {
      console.error(err);
      toast.error("Failed to assign color");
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
          ? `Moved ${selectedTags.length} tag(s) under "${parentTag.name}"`
          : `${selectedTags.length} tag(s) converted to top-level`
      );
      setShowBulkParentModal(false);
      setSelectedTags([]);
      setBulkParentId("");
    } catch (err) {
      console.error(err);
      toast.error("Failed to assign parent tag");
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

      toast.success(`Category updated for ${selectedTags.length} tag(s)`);
      setShowBulkCategoryModal(false);
      setSelectedTags([]);
      setBulkCategoryId("");
    } catch (err) {
      console.error(err);
      toast.error("Failed to assign category");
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

      toast.success("Category updated");
      setShowAssignCategoryModal(false);
      setTagForQuickCategory(null);
    } catch (err) {
      console.error(err);
      toast.error("Failed to update category");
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
      toast.error("Category name is required");
      return;
    }

    if (categories.some(c => c.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error("A category with this name already exists");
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

      toast.success(`Category "${trimmed}" created successfully`);
      setShowCreateCategoryModal(false);
      setCategoryForm({ name: "", description: "" });
    } catch (err) {
      console.error(err);
      toast.error("Failed to create category");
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
      toast.error("Category name is required");
      return;
    }

    if (categories.some(c => c.id !== categoryToEdit.id && c.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.error("A category with this name already exists");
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

      toast.success("Category updated successfully");
      setShowEditCategoryModal(false);
      setCategoryToEdit(null);
    } catch (err) {
      console.error(err);
      toast.error("Failed to update category");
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

      toast.success(`Category "${categoryToDelete.name}" deleted. Tags moved to "No category".`);
      setShowDeleteCategoryModal(false);
      setCategoryToDelete(null);
    } catch (err) {
      console.error(err);
      toast.error("Failed to delete category");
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
      toast.error("No tags to export");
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
    toast.success(`Exported ${tags.length} tags to CSV`);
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
        title="Tags"
        description="Label contacts with colour-coded tags. Nest sub-tags under a parent and group tags into categories."
        actions={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={handleExportCsv}>
              <Download aria-hidden="true" className="w-4 h-4" /> Export CSV
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={handleOpenCreateCategory}>
              <FolderPlus aria-hidden="true" className="w-4 h-4" /> Create Category
            </Button>
            <Button type="button" size="sm" onClick={() => handleOpenCreateTag()}>
              <Plus aria-hidden="true" className="w-4 h-4" /> Create Tag
            </Button>
          </>
        }
      />

      <StatGrid className="lg:grid-cols-5">
        <StatCard label="Total Tags" value={stats.total} />
        <StatCard label="Top-Level Tags" value={stats.roots} />
        <StatCard label="Sub-Tags" value={stats.subTags} />
        <StatCard label="Categories" value={stats.categories} />
        <StatCard label="Contacts Tagged" value={`${stats.contacts.toLocaleString()}${tags.some(t => t.contact_count === null) ? "+" : ""}`} />
      </StatGrid>

      {largeTotal !== null && !loading && (
        <p className="text-[12.5px] text-ink-3">
          This sub-account has {largeTotal.toLocaleString()} contacts: the counts are exact, and a tag that is only on older contacts and not in this list yet shows up once you create it here.
        </p>
      )}

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-line">
        <PageTabs
          className="border-b-0"
          value={activeTab}
          onChange={(k) => { setActiveTab(k); if (k === "tags") setFilterCategory("all"); }}
          items={[
            { key: "tags", label: "Tags", count: tags.length },
            { key: "categories", label: "Categories", count: categories.length },
          ]}
        />

        {/* View Mode Toggle (Hierarchy Tree vs Flat) */}
        {activeTab === "tags" && (
          <div className="flex items-center gap-2 pb-2">
            <Segmented
              value={viewMode}
              onChange={setViewMode}
              items={[
                { key: "hierarchy", label: <span className="inline-flex items-center gap-1.5"><ListTree aria-hidden="true" className="w-3.5 h-3.5" />Tree</span> },
                { key: "flat", label: <span className="inline-flex items-center gap-1.5"><List aria-hidden="true" className="w-3.5 h-3.5" />Flat</span> },
              ]}
            />
            {viewMode === "hierarchy" && (
              <div className="flex items-center gap-1 text-xs text-ink-3">
                <button
                  type="button"
                  onClick={expandAll}
                  className="h-7 px-2 rounded-md transition-colors hover:text-ink hover:bg-surface-3"
                >
                  Expand All
                </button>
                <span>·</span>
                <button
                  type="button"
                  onClick={collapseAll}
                  className="h-7 px-2 rounded-md transition-colors hover:text-ink hover:bg-surface-3"
                >
                  Collapse All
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
                  {selectedTags.length} selected
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkColorModal(true)}
                  className="h-8 text-xs border-line-2 text-ink-2 hover:bg-surface-2"
                >
                  <Palette aria-hidden="true" className="w-3.5 h-3.5 mr-1 text-ink-3" />
                  Change Color
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkParentModal(true)}
                  className="h-8 text-xs border-line-2 text-ink-2 hover:bg-surface-2"
                >
                  <GitFork aria-hidden="true" className="w-3.5 h-3.5 mr-1 text-ink-3" />
                  Change Parent
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkCategoryModal(true)}
                  className="h-8 text-xs border-line-2 text-ink-2 hover:bg-surface-2"
                >
                  <FolderPlus aria-hidden="true" className="w-3.5 h-3.5 mr-1 text-ink-3" />
                  Category
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkDeleteModal(true)}
                  className="h-8 text-xs border-red-500/30 text-red-400 hover:bg-red-500/10 hover:border-red-500/30"
                >
                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5 mr-1" />
                  Delete
                </Button>
                <button
                  type="button"
                  onClick={() => setSelectedTags([])}
                  className="text-xs text-ink-3 hover:text-ink ml-1 underline"
                >
                  Deselect all
                </button>
              </div>
            ) : activeTab === "categories" && selectedCategories.length > 0 ? (
              <div className="flex items-center gap-2.5">
                <span className="text-xs font-medium text-ink-2 bg-surface-3 px-2.5 py-1 rounded-md border border-line">
                  {selectedCategories.length} selected
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedCategories([])}
                  className="text-xs text-ink-3 hover:text-ink ml-1 underline"
                >
                  Deselect all
                </button>
              </div>
            ) : activeTab === "tags" ? (
              /* Tag Filters */
              <div className="flex items-center flex-wrap gap-2">
                {/* Category Filter */}
                <div className="relative">
                  <select
                    aria-label="Filter by category"
                    value={filterCategory}
                    onChange={e => setFilterCategory(e.target.value)}
                    className="appearance-none h-8 border border-line rounded-lg pl-3 pr-7 text-[12.5px] text-ink-2 bg-surface-1 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 cursor-pointer font-medium"
                  >
                    <option value="all">All categories</option>
                    <option value="none">No category</option>
                    {categories.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {/* Hierarchy Filter */}
                <div className="relative">
                  <select
                    aria-label="Filter by hierarchy"
                    value={filterHierarchy}
                    onChange={e => setFilterHierarchy(e.target.value)}
                    className="appearance-none h-8 border border-line rounded-lg pl-3 pr-7 text-[12.5px] text-ink-2 bg-surface-1 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 cursor-pointer font-medium"
                  >
                    <option value="all">All levels</option>
                    <option value="root_only">Top-Level Tags Only</option>
                    <option value="subs_only">Sub-Tags Only</option>
                    {rootTags.map(rt => (
                      <option key={rt.id} value={rt.id}>Under: {rt.name}</option>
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
                    <X aria-hidden="true" className="w-3 h-3" /> Clear Filters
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
              aria-label="Search tags"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search tags, categories, parents…"
              className="w-full h-8 pl-9 pr-8 text-[13px] text-ink rounded-lg border border-line bg-surface-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 hover:border-line-2 placeholder:text-ink-4 transition-colors"
            />
            {search && (
              <button aria-label="Clear search"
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
            <div className="flex flex-col items-center justify-center py-24 gap-3">
              <Loader2 aria-hidden="true" className="w-7 h-7 animate-spin text-blue-400" />
              <p className="text-xs text-ink-3 tabular-nums" role="status">
                {counting ? `Counting contacts per tag: ${counting.done.toLocaleString()} of ${counting.total.toLocaleString()}…` : "Loading sub-account tags & hierarchy…"}
              </p>
            </div>
          ) : activeTab === "tags" ? (
            /* TAGS TABLE (Tree or Flat View) */
            <table className="w-full text-[13px] border-collapse">
              <thead>
                <tr className="border-b border-line text-ink-3">
                  <th className="w-12 px-4 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={paginatedItems.length > 0 && paginatedItems.every(t => selectedTags.includes(t.id))}
                      onChange={toggleSelectAllTags}
                      className="rounded border-line-2 accent-primary h-4 w-4 cursor-pointer"
                    />
                  </th>
                  <th
                    onClick={() => handleSort("name")}
                    className="w-[28%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>Tag Name {viewMode === "hierarchy" ? "(Hierarchy)" : ""}</span>
                      {sortField === "name" && (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      )}
                    </div>
                  </th>
                  <th className="w-14 px-2 h-10 font-medium text-[12px] text-ink-3 text-center">
                    Color
                  </th>
                  <th
                    onClick={() => handleSort("category_name")}
                    className="w-[16%] px-4 h-10 font-medium text-[12px] text-ink-3 cursor-pointer select-none hover:text-ink-2"
                  >
                    <div className="flex items-center justify-between">
                      <span>Category</span>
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
                      <span>Contacts</span>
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
                      <span>Updated</span>
                      {sortField === "updated_at" ? (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      ) : (
                        <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 opacity-40" />
                      )}
                    </div>
                  </th>
                  <th className="w-24 px-4 h-10 font-medium text-[12px] text-ink-3 text-center">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paginatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-16 text-ink-3">
                      <div className="flex flex-col items-center gap-2">
                        <div className="grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><TagIcon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" /></div>
                        <p className="text-[14px] font-semibold text-ink">No tags yet</p>
                        <p className="text-xs text-ink-3 max-w-sm">
                          {search ? "No tags match your search. Try another name or clear the filters." : "Create a tag to label contacts, then nest sub-tags under it."}
                        </p>
                        <Button
                          type="button"
                          onClick={() => handleOpenCreateTag()}
                          className="mt-2 text-xs bg-primary text-white h-8"
                        >
                          <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-1" />
                          Create Tag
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
                                      title={tag.isExpanded ? "Collapse sub-tags" : "Expand sub-tags"}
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
                                  {tag.subCount} sub-tag{tag.subCount > 1 ? "s" : ""}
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
                              <button aria-label={`Change color for "${tag.name}"`}
                                type="button"
                                title={`Change color for "${tag.name}"`}
                                className="w-6 h-6 rounded-full border border-line-2 shadow-2xs inline-flex items-center justify-center hover:scale-110 transition-transform cursor-pointer"
                                style={{ backgroundColor: tag.color || DEFAULT_TAG_COLOR }}
                              >
                                <Palette aria-hidden="true" className="w-2.5 h-2.5 text-white drop-shadow mix-blend-difference" />
                              </button>
                            </PopoverTrigger>
                            <PopoverContent className="w-64 p-3 bg-surface-1 shadow-xl rounded-xl border border-line" align="center">
                              <div className="text-xs font-semibold text-ink mb-2">
                                Change Tag Color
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
                            {tag.category_name || "No category"}
                          </button>
                        </td>

                        {/* Contact Count */}
                        <td className="px-4 py-3 text-center">
                          {tag.contact_count > 0 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11.5px] font-medium tabular-nums bg-surface-3 text-ink-2 border border-line-2">
                              {tag.contact_count} contact{tag.contact_count > 1 ? "s" : ""}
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
                            <button aria-label={`Add sub-tag under "${tag.name}"`}
                              type="button"
                              onClick={() => handleOpenCreateTag(tag.id)}
                              title={`Add sub-tag under "${tag.name}"`}
                              className="text-ink-3 hover:text-blue-400 transition-colors p-1.5 rounded-md hover:bg-blue-500/10"
                            >
                              <GitFork aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label="Edit tag"
                              type="button"
                              onClick={() => handleOpenEditTag(tag)}
                              title="Edit tag"
                              className="text-ink-3 hover:text-ink transition-colors p-1.5 rounded-md hover:bg-surface-3"
                            >
                              <Pencil aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label="Delete tag"
                              type="button"
                              onClick={() => handleOpenDeleteTag(tag)}
                              title="Delete tag"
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
                      <span>Category name</span>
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
                      <span>Description</span>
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
                      <span>Tags</span>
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
                      <span>Updated</span>
                      {sortField === "updated_at" ? (
                        sortOrder === "asc" ? <ArrowUp aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> : <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                      ) : (
                        <ArrowDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 opacity-40" />
                      )}
                    </div>
                  </th>
                  <th className="w-20 px-4 h-10 font-medium text-[12px] text-ink-3 text-center">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paginatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-16 text-ink-3">
                      <div className="flex flex-col items-center gap-2">
                        <FolderPlus aria-hidden="true" className="w-8 h-8 text-ink-3" />
                        <p className="font-semibold text-ink-2 text-sm">No categories found</p>
                        <p className="text-xs text-ink-3">
                          {search ? "No categories matching your search." : "Click \"+ Create category\" to group your tags."}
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
                            {count} tag{count === 1 ? "" : "s"}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-ink-2 text-xs whitespace-nowrap">
                          {formatGhlDate(cat.updated_at)}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button aria-label="Edit category"
                              type="button"
                              onClick={() => handleOpenEditCategory(cat)}
                              title="Edit category"
                              className="text-ink-3 hover:text-ink transition-colors p-1.5 rounded hover:bg-surface-3"
                            >
                              <Pencil aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label="Delete category"
                              type="button"
                              onClick={() => handleOpenDeleteCategory(cat)}
                              title="Delete category"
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
        <div className="flex flex-col sm:flex-row items-center justify-end gap-5 px-5 py-3 border-t border-line bg-surface-1">
          <div className="flex items-center gap-2 text-xs text-ink-2">
            <span>Rows per page</span>
            <div className="relative inline-block">
              <select
                value={pageSize}
                onChange={e => setPageSize(Number(e.target.value))}
                className="appearance-none border border-line rounded pl-2.5 pr-6 py-1 text-xs text-ink-2 bg-surface-1 font-normal outline-none focus:border-blue-500 cursor-pointer"
              >
                {PAGE_SIZE_OPTIONS.map(size => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          <div className="text-xs text-ink-2 font-normal">
            {currentItems.length === 0
              ? "0 - 0 of 0"
              : `${(page - 1) * pageSize + 1} - ${Math.min(page * pageSize, currentItems.length)} of ${currentItems.length}`}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page === 1}
              onClick={() => setPage(p => Math.max(1, p - 1))}
              className="px-2.5 py-1 text-xs border border-line rounded text-ink-2 disabled:text-ink-3 disabled:cursor-not-allowed hover:not-disabled:bg-surface-2 transition-colors bg-surface-1"
            >
              Previous
            </button>

            {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => {
              if (
                p === 1 ||
                p === totalPages ||
                (p >= page - 1 && p <= page + 1)
              ) {
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPage(p)}
                    className={cn(
                      "px-2.5 py-1 text-xs rounded border transition-colors",
                      page === p
                        ? "border-line-2 font-semibold text-ink bg-surface-1 shadow-2xs"
                        : "border-transparent text-ink-2 hover:bg-surface-2"
                    )}
                  >
                    {p}
                  </button>
                );
              }
              if (p === 2 && page > 3) {
                return <span key="dots-1" className="text-xs text-ink-3 px-1">...</span>;
              }
              if (p === totalPages - 1 && page < totalPages - 2) {
                return <span key="dots-2" className="text-xs text-ink-3 px-1">...</span>;
              }
              return null;
            })}

            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 text-xs border border-line rounded text-ink-2 disabled:text-ink-3 disabled:cursor-not-allowed hover:not-disabled:bg-surface-2 transition-colors bg-surface-1"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* CREATE TAG MODAL (with Color Picker & Parent Nesting) */}
      <Dialog open={showCreateTagModal} onOpenChange={setShowCreateTagModal}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Create Tag</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              Add a tag with custom color and nest it under a parent tag if desired.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateTag} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">Tag name *</Label>
              <Input
                autoFocus
                placeholder="e.g. VIP, Hot Lead, High Priority"
                value={tagForm.name}
                onChange={e => setTagForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            {/* Tag Color Picker & Live Preview */}
            <div>
              <Label className="text-xs font-semibold text-ink-2 block mb-1.5">Tag Color</Label>
              <TagColorPicker
                value={tagForm.color}
                onChange={c => setTagForm(p => ({ ...p, color: c }))}
                tagName={tagForm.name || "Tag Preview"}
                parentName={tags.find(t => t.id === tagForm.parent_id)?.name}
                showPreview={true}
              />
            </div>

            {/* Parent Tag (Hierarchy / "Tag under another tag") */}
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-ink-2 flex items-center gap-1.5">
                  <GitFork aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                  Parent Tag (Nest Under Another Tag)
                </Label>
                <span className="text-[11px] text-ink-3">Optional</span>
              </div>
              <p className="text-[11px] text-ink-3 mt-0.5 mb-1.5">
                Nest this tag under an existing tag (e.g., Parent: "Customer", Sub-tag: "VIP")
              </p>
              <div className="relative">
                <select
                  value={tagForm.parent_id}
                  onChange={e => setTagForm(p => ({ ...p, parent_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">None (Top-level Tag)</option>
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
                <Label className="text-xs font-semibold text-ink-2">Category</Label>
                <button
                  type="button"
                  onClick={() => { setShowCreateTagModal(false); handleOpenCreateCategory(); }}
                  className="text-xs text-blue-400 hover:underline"
                >
                  + New category
                </button>
              </div>
              <div className="relative mt-1">
                <select
                  value={tagForm.category_id}
                  onChange={e => setTagForm(p => ({ ...p, category_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">No category</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">Description</Label>
              <Textarea
                placeholder="Add optional notes about this tag…"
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
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !tagForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                Create Tag
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* EDIT TAG MODAL (with Color & Hierarchy) */}
      <Dialog open={showEditTagModal} onOpenChange={setShowEditTagModal}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Edit Tag</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              Update tag color, name, parent hierarchy, and category.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdateTag} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">Tag name *</Label>
              <Input
                autoFocus
                placeholder="Tag name"
                value={tagForm.name}
                onChange={e => setTagForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            {/* Tag Color Picker & Live Preview */}
            <div>
              <Label className="text-xs font-semibold text-ink-2 block mb-1.5">Tag Color</Label>
              <TagColorPicker
                value={tagForm.color}
                onChange={c => setTagForm(p => ({ ...p, color: c }))}
                tagName={tagForm.name || "Tag Preview"}
                parentName={tags.find(t => t.id === tagForm.parent_id)?.name}
                showPreview={true}
              />
            </div>

            {/* Parent Tag (Hierarchy) */}
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-ink-2 flex items-center gap-1.5">
                  <GitFork aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                  Parent Tag (Nest Under Another Tag)
                </Label>
                <span className="text-[11px] text-ink-3">Optional</span>
              </div>
              <p className="text-[11px] text-ink-3 mt-0.5 mb-1.5">
                Change parent tag to move this tag under another or make it top-level.
              </p>
              <div className="relative">
                <select
                  value={tagForm.parent_id}
                  onChange={e => setTagForm(p => ({ ...p, parent_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">None (Top-level Tag)</option>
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
              <Label className="text-xs font-semibold text-ink-2">Category</Label>
              <div className="relative mt-1">
                <select
                  value={tagForm.category_id}
                  onChange={e => setTagForm(p => ({ ...p, category_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="">No category</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">Description</Label>
              <Textarea
                placeholder="Add optional notes about this tag…"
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
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !tagForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                Save changes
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
              Delete Tag
            </DialogTitle>
            <DialogDescription asChild>
              <div className="text-xs text-ink-3 mt-1 space-y-2">
              <p>
                Are you sure you want to delete the tag{" "}
                <span className="font-semibold text-ink">"{tagToDelete?.name}"</span>?
              </p>
              {tagToDelete?.contact_count > 0 && (
                <p className="text-amber-300 bg-amber-500/10 p-2 rounded-md border border-amber-500/30">
                  ⚠️ This tag is currently assigned to <strong>{tagToDelete.contact_count} contact(s)</strong>. It is taken off all of them on the server: closing this tab does not stop it.
                </p>
              )}
              {tagToDelete && (tagChildrenMap.get(tagToDelete.id) || []).length > 0 && (
                <p className="text-blue-300 bg-blue-500/10 p-2 rounded-md border border-blue-500/30">
                  ℹ️ This tag has <strong>{(tagChildrenMap.get(tagToDelete.id) || []).length} sub-tag(s)</strong>. They will automatically be converted to top-level tags so your sub-tags are preserved.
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
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeleteTag}
              disabled={isSubmitting}
              className="text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Delete Tag
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK COLOR CHANGE MODAL */}
      <Dialog open={showBulkColorModal} onOpenChange={setShowBulkColorModal}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Change Color in Bulk</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              Apply a color to {selectedTags.length} selected tag{selectedTags.length > 1 ? "s" : ""}.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <TagColorPicker
              value={bulkColor}
              onChange={setBulkColor}
              tagName={`${selectedTags.length} Selected Tags`}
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
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleBulkAssignColor}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Apply Color
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK PARENT CHANGE MODAL (Tag under another tag) */}
      <Dialog open={showBulkParentModal} onOpenChange={setShowBulkParentModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Change Parent Tag</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              Nest {selectedTags.length} selected tag(s) under a parent tag, or remove parent to make them top-level.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-ink-2">Parent Tag</Label>
            <div className="relative mt-1">
              <select
                value={bulkParentId}
                onChange={e => setBulkParentId(e.target.value)}
                className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
              >
                <option value="">None (Make Top-Level Tags)</option>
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
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleBulkAssignParent}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Update Hierarchy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK CATEGORY MODAL */}
      <Dialog open={showBulkCategoryModal} onOpenChange={setShowBulkCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Change Category</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              Select a category to apply to {selectedTags.length} selected tag{selectedTags.length > 1 ? "s" : ""}.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-ink-2">Category</Label>
            <div className="relative mt-1">
              <select
                value={bulkCategoryId}
                onChange={e => setBulkCategoryId(e.target.value)}
                className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
              >
                <option value="">No category</option>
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
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleBulkAssignCategory}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK DELETE CONFIRMATION */}
      <Dialog open={showBulkDeleteModal} onOpenChange={setShowBulkDeleteModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Delete Selected Tags</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              Are you sure you want to delete {selectedTags.length} selected tag{selectedTags.length > 1 ? "s" : ""}?
              They will be permanently removed from all contacts.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowBulkDeleteModal(false)}
              className="text-sm h-9"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleBulkDeleteTags}
              disabled={isSubmitting}
              className="text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Delete Tags
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* QUICK ASSIGN CATEGORY MODAL */}
      <Dialog open={showAssignCategoryModal} onOpenChange={setShowAssignCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Assign Category</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              Select a category for tag <span className="font-semibold text-ink">"{tagForQuickCategory?.name}"</span>.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-ink-2">Category</Label>
            <div className="relative mt-1">
              <select
                value={quickCategoryId}
                onChange={e => setQuickCategoryId(e.target.value)}
                className="w-full appearance-none h-9 border border-line-2 rounded-md px-3 py-1.5 text-sm bg-surface-1 text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
              >
                <option value="">No category</option>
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
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleSaveQuickCategory}
              disabled={isSubmitting}
              className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CREATE CATEGORY MODAL */}
      <Dialog open={showCreateCategoryModal} onOpenChange={setShowCreateCategoryModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Create category</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              Categories help organize and group your tags.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateCategory} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">Category name *</Label>
              <Input
                autoFocus
                placeholder="e.g. Lead Status, Marketing, Deal Stage"
                value={categoryForm.name}
                onChange={e => setCategoryForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">Description</Label>
              <Textarea
                placeholder="Add optional notes about this category…"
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
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !categoryForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                Create category
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* EDIT CATEGORY MODAL */}
      <Dialog open={showEditCategoryModal} onOpenChange={setShowEditCategoryModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Edit category</DialogTitle>
            <DialogDescription className="text-xs text-ink-3">
              Update category details.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdateCategory} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-ink-2">Category name *</Label>
              <Input
                autoFocus
                placeholder="Category name"
                value={categoryForm.name}
                onChange={e => setCategoryForm(p => ({ ...p, name: e.target.value }))}
                className="mt-1 h-9 text-sm"
                required
              />
            </div>

            <div>
              <Label className="text-xs font-semibold text-ink-2">Description</Label>
              <Textarea
                placeholder="Add optional notes about this category…"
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
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || !categoryForm.name.trim()}
                className="bg-primary hover:bg-blue-500 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
                Save changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* DELETE CATEGORY CONFIRMATION */}
      <Dialog open={showDeleteCategoryModal} onOpenChange={setShowDeleteCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">Delete Category</DialogTitle>
            <DialogDescription className="text-xs text-ink-3 mt-1">
              Are you sure you want to delete category{" "}
              <span className="font-semibold text-ink">"{categoryToDelete?.name}"</span>?
              Tags inside this category will not be deleted and will be moved to "No category".
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowDeleteCategoryModal(false)}
              className="text-sm h-9"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeleteCategory}
              disabled={isSubmitting}
              className="text-sm h-9"
            >
              {isSubmitting ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Delete category
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
