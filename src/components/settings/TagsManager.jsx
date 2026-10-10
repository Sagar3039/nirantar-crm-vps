import { useState, useEffect, useMemo, useRef } from "react";
import {
  Search, Plus, Pencil, Trash2, X, ChevronDown, ChevronRight, ArrowDown, ArrowUp,
  Loader2, FolderPlus, Tag as TagIcon, Palette, GitFork, CornerDownRight,
  ListTree, List, Download, Layers, ShieldAlert, Check
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  collection, query, where, getDocs, doc,
  updateDoc, getDoc, writeBatch
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { captureSnapshot } from "@/utils/versionHistory";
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
import { TAG_COLOR_PALETTES, DEFAULT_TAG_COLOR, getTagColorStyle } from "@/utils/tagColors";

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

        // 2. Fetch all Contacts for this sub-account to extract actual tag counts
        const contactTagsMap = new Map();
        try {
          const contactQuery = query(collection(db, "Contact"), where("sub_account_id", "==", accountId));
          const contactSnap = await getDocs(contactQuery);

          contactSnap.docs.forEach(d => {
            const c = d.data();
            const cTags = c.tags || [];
            const cCreated = c.created_date || c.created_at;
            const cUpdated = c.updated_date || c.updated_at || cCreated;

            cTags.forEach(rawTag => {
              if (!rawTag || typeof rawTag !== "string") return;
              const trimmed = rawTag.trim();
              if (!trimmed) return;
              const lower = trimmed.toLowerCase();

              if (!contactTagsMap.has(lower)) {
                contactTagsMap.set(lower, {
                  name: trimmed,
                  count: 1,
                  earliestDate: cCreated,
                  latestDate: cUpdated
                });
              } else {
                const existing = contactTagsMap.get(lower);
                existing.count++;
                if (cCreated && (!existing.earliestDate || new Date(cCreated) < new Date(existing.earliestDate))) {
                  existing.earliestDate = cCreated;
                }
                if (cUpdated && (!existing.latestDate || new Date(cUpdated) > new Date(existing.latestDate))) {
                  existing.latestDate = cUpdated;
                }
              }
            });
          });
        } catch (cErr) {
          console.warn("Could not query contacts:", cErr);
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
            console.warn("Could not sync cleaned tags to SubAccount:", syncErr);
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
    try {
      const tagNames = newTags.map(t => t.name);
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
  };

  // Contacts helper: rename or remove tag across all contacts in this sub-account
  const updateContactsTag = async (oldTagName, newTagName = null) => {
    try {
      const q = query(collection(db, "Contact"), where("sub_account_id", "==", accountId));
      const snap = await getDocs(q);
      const batch = writeBatch(db);
      let count = 0;

      snap.docs.forEach(d => {
        const data = d.data();
        const contactTags = data.tags || [];
        const hasTag = contactTags.some(t => t.toLowerCase() === oldTagName.toLowerCase());

        if (hasTag) {
          let updatedTags;
          if (newTagName) {
            updatedTags = contactTags.map(t => t.toLowerCase() === oldTagName.toLowerCase() ? newTagName : t);
          } else {
            updatedTags = contactTags.filter(t => t.toLowerCase() !== oldTagName.toLowerCase());
          }
          batch.update(d.ref, { tags: updatedTags });
          count++;
        }
      });

      if (count > 0) {
        await batch.commit();
      }
    } catch (err) {
      console.warn("Failed to update contacts tag:", err);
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
        await updateContactsTag(tagToEdit.name, trimmed);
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
      await updateContactsTag(tagToDelete.name, null);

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

      for (const t of tagsToDeleteList) {
        await updateContactsTag(t.name, null);
      }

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
      t.contact_count || 0,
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
    <div className="flex flex-col h-full space-y-4">
      {/* Top Header matching GoHighLevel */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Tags</h1>
            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
              GHL Advanced
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Organize contacts with customizable colors and nested sub-tags just like GoHighLevel
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            onClick={handleExportCsv}
            className="border-slate-200 text-slate-700 hover:bg-slate-50 font-medium text-xs sm:text-sm h-9 px-3 rounded-lg shadow-xs bg-white"
            title="Export tags to CSV"
          >
            <Download className="w-3.5 h-3.5 mr-1.5 text-slate-500" />
            Export CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleOpenCreateCategory}
            className="border-slate-300 text-slate-700 hover:bg-slate-50 font-medium text-xs sm:text-sm h-9 px-3.5 rounded-lg shadow-xs bg-white"
          >
            <FolderPlus className="w-4 h-4 mr-1.5 text-slate-500" />
            Create category
          </Button>
          <Button
            type="button"
            onClick={() => handleOpenCreateTag()}
            className="bg-[#1877F2] hover:bg-blue-600 text-white font-medium text-xs sm:text-sm h-9 px-4 rounded-lg shadow-sm"
          >
            <Plus className="w-4 h-4 mr-1 text-white" />
            Create tag
          </Button>
        </div>
      </div>

      {/* Quick Summary Stats Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200/80 rounded-xl p-3 shadow-2xs">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Tags</div>
          <div className="text-xl font-bold text-slate-800 mt-0.5">{stats.total}</div>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-xl p-3 shadow-2xs">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Top-Level Tags</div>
          <div className="text-xl font-bold text-blue-600 mt-0.5">{stats.roots}</div>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-xl p-3 shadow-2xs">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Sub-Tags (Nested)</div>
          <div className="text-xl font-bold text-purple-600 mt-0.5">{stats.subTags}</div>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-xl p-3 shadow-2xs">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Categories</div>
          <div className="text-xl font-bold text-slate-700 mt-0.5">{stats.categories}</div>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-xl p-3 shadow-2xs col-span-2 sm:col-span-1">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Contacts Tagged</div>
          <div className="text-xl font-bold text-emerald-600 mt-0.5">{stats.contacts}</div>
        </div>
      </div>

      {/* Tabs & View Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-2">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => { setActiveTab("tags"); setFilterCategory("all"); }}
            className={cn(
              "text-sm font-semibold pb-1.5 transition-all relative outline-none",
              activeTab === "tags"
                ? "text-[#1877F2] border-b-2 border-[#1877F2]"
                : "text-slate-600 hover:text-slate-900 border-b-2 border-transparent"
            )}
          >
            Tags ({tags.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("categories")}
            className={cn(
              "text-sm font-semibold pb-1.5 transition-all relative outline-none",
              activeTab === "categories"
                ? "text-[#1877F2] border-b-2 border-[#1877F2]"
                : "text-slate-600 hover:text-slate-900 border-b-2 border-transparent"
            )}
          >
            Categories ({categories.length})
          </button>
        </div>

        {/* View Mode Toggle (Hierarchy Tree vs Flat) */}
        {activeTab === "tags" && (
          <div className="flex items-center gap-2">
            <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setViewMode("hierarchy")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all flex items-center gap-1.5",
                  viewMode === "hierarchy"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                )}
                title="View parent tags with nested sub-tags"
              >
                <ListTree className="w-3.5 h-3.5 text-blue-600" />
                <span>Tree View</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("flat")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all flex items-center gap-1.5",
                  viewMode === "flat"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                )}
                title="View all tags in a flat list"
              >
                <List className="w-3.5 h-3.5 text-slate-600" />
                <span>Flat View</span>
              </button>
            </div>

            {viewMode === "hierarchy" && (
              <div className="flex items-center gap-1 text-xs text-slate-500">
                <button
                  type="button"
                  onClick={expandAll}
                  className="px-2 py-1 hover:text-slate-800 hover:bg-slate-100 rounded"
                >
                  Expand all
                </button>
                <span>·</span>
                <button
                  type="button"
                  onClick={collapseAll}
                  className="px-2 py-1 hover:text-slate-800 hover:bg-slate-100 rounded"
                >
                  Collapse all
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Card Container */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col flex-1 min-h-[480px]">
        {/* Card Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between px-4 py-3 border-b border-slate-200 gap-3 bg-white">
          {/* Left: Bulk Actions or Filters */}
          <div className="flex items-center flex-wrap gap-2.5">
            {activeTab === "tags" && selectedTags.length > 0 ? (
              <div className="flex items-center flex-wrap gap-2">
                <span className="text-xs font-semibold text-slate-700 bg-slate-100 px-2.5 py-1 rounded-md border border-slate-200">
                  {selectedTags.length} selected
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkColorModal(true)}
                  className="h-8 text-xs border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  <Palette className="w-3.5 h-3.5 mr-1 text-slate-500" />
                  Change Color
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkParentModal(true)}
                  className="h-8 text-xs border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  <GitFork className="w-3.5 h-3.5 mr-1 text-slate-500" />
                  Change Parent
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkCategoryModal(true)}
                  className="h-8 text-xs border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  <FolderPlus className="w-3.5 h-3.5 mr-1 text-slate-500" />
                  Category
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowBulkDeleteModal(true)}
                  className="h-8 text-xs border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300"
                >
                  <Trash2 className="w-3.5 h-3.5 mr-1" />
                  Delete
                </Button>
                <button
                  type="button"
                  onClick={() => setSelectedTags([])}
                  className="text-xs text-slate-500 hover:text-slate-800 ml-1 underline"
                >
                  Deselect all
                </button>
              </div>
            ) : activeTab === "categories" && selectedCategories.length > 0 ? (
              <div className="flex items-center gap-2.5">
                <span className="text-xs font-medium text-slate-700 bg-slate-100 px-2.5 py-1 rounded-md border border-slate-200">
                  {selectedCategories.length} selected
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedCategories([])}
                  className="text-xs text-slate-500 hover:text-slate-800 ml-1 underline"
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
                    value={filterCategory}
                    onChange={e => setFilterCategory(e.target.value)}
                    className="appearance-none border border-slate-200 rounded-lg pl-3 pr-7 py-1.5 text-xs text-slate-700 bg-slate-50/50 hover:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer font-medium"
                  >
                    <option value="all">All Categories</option>
                    <option value="none">No category</option>
                    {categories.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {/* Hierarchy Filter */}
                <div className="relative">
                  <select
                    value={filterHierarchy}
                    onChange={e => setFilterHierarchy(e.target.value)}
                    className="appearance-none border border-slate-200 rounded-lg pl-3 pr-7 py-1.5 text-xs text-slate-700 bg-slate-50/50 hover:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer font-medium"
                  >
                    <option value="all">All Hierarchy</option>
                    <option value="root_only">Top-Level Tags Only</option>
                    <option value="subs_only">Sub-Tags Only</option>
                    {rootTags.map(rt => (
                      <option key={rt.id} value={rt.id}>Under: {rt.name}</option>
                    ))}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {(filterCategory !== "all" || filterHierarchy !== "all") && (
                  <button
                    type="button"
                    onClick={() => { setFilterCategory("all"); setFilterHierarchy("all"); }}
                    className="text-xs text-blue-600 hover:text-blue-800 flex items-center gap-1 font-medium px-2 py-1 rounded hover:bg-blue-50"
                  >
                    <X className="w-3 h-3" /> Clear filters
                  </button>
                )}
              </div>
            ) : null}
          </div>

          {/* Right: Search Input */}
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search tags, categories, parents..."
              className="w-full pl-9 pr-8 py-1.5 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 placeholder:text-slate-400 transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Table View */}
        <div className="flex-1 overflow-x-auto min-h-[380px]">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-24 gap-3">
              <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
              <p className="text-xs text-slate-500">Loading sub-account tags & hierarchy...</p>
            </div>
          ) : activeTab === "tags" ? (
            /* TAGS TABLE (Tree or Flat View) */
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-700">
                  <th className="w-12 px-4 py-3 text-center border-r border-slate-200">
                    <input
                      type="checkbox"
                      checked={paginatedItems.length > 0 && paginatedItems.every(t => selectedTags.includes(t.id))}
                      onChange={toggleSelectAllTags}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-4 w-4 cursor-pointer"
                    />
                  </th>
                  <th
                    onClick={() => handleSort("name")}
                    className="w-[28%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70"
                  >
                    <div className="flex items-center justify-between">
                      <span>Tag Name {viewMode === "hierarchy" ? "(Hierarchy)" : ""}</span>
                      {sortField === "name" && (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      )}
                    </div>
                  </th>
                  <th className="w-14 px-2 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 text-center">
                    Color
                  </th>
                  <th
                    onClick={() => handleSort("category_name")}
                    className="w-[16%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70"
                  >
                    <div className="flex items-center justify-between">
                      <span>Category</span>
                      {sortField === "category_name" && (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("contact_count")}
                    className="w-[12%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70 text-center"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>Contacts</span>
                      {sortField === "contact_count" && (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("updated_at")}
                    className="w-[16%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70"
                  >
                    <div className="flex items-center justify-between">
                      <span>Updated</span>
                      {sortField === "updated_at" ? (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      ) : (
                        <ArrowDown className="w-3.5 h-3.5 text-slate-400 opacity-40" />
                      )}
                    </div>
                  </th>
                  <th className="w-24 px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 text-center">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {paginatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-16 text-slate-500">
                      <div className="flex flex-col items-center gap-2">
                        <TagIcon className="w-9 h-9 text-slate-300" />
                        <p className="font-semibold text-slate-700 text-sm">No tags found</p>
                        <p className="text-xs text-slate-400 max-w-sm">
                          {search ? "No tags match your search query." : "Create your first tag or nest sub-tags under parent tags."}
                        </p>
                        <Button
                          type="button"
                          onClick={() => handleOpenCreateTag()}
                          className="mt-2 text-xs bg-[#1877F2] text-white h-8"
                        >
                          <Plus className="w-3.5 h-3.5 mr-1" />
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
                          "transition-colors hover:bg-slate-50/70",
                          isChecked && "bg-blue-50/25",
                          isTreeMode && isSubTag && "bg-slate-50/40"
                        )}
                      >
                        {/* Checkbox */}
                        <td className="px-4 py-3 text-center border-r border-slate-200">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectTag(tag.id)}
                            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-4 w-4 cursor-pointer"
                          />
                        </td>

                        {/* Tag Name & Hierarchy Indentation */}
                        <td className="px-4 py-3 border-r border-slate-200">
                          <div className="flex items-center gap-2">
                            {/* Tree View connectors */}
                            {isTreeMode && (
                              <>
                                {tag.isRoot ? (
                                  tag.hasChildren ? (
                                    <button
                                      type="button"
                                      onClick={() => toggleExpand(tag.id)}
                                      className="p-1 -ml-1 text-slate-500 hover:text-slate-800 rounded hover:bg-slate-100 transition-colors"
                                      title={tag.isExpanded ? "Collapse sub-tags" : "Expand sub-tags"}
                                    >
                                      {tag.isExpanded ? (
                                        <ChevronDown className="w-4 h-4 text-blue-600" />
                                      ) : (
                                        <ChevronRight className="w-4 h-4 text-slate-400" />
                                      )}
                                    </button>
                                  ) : (
                                    <span className="w-4" />
                                  )
                                ) : (
                                  <div className="flex items-center text-slate-300 pl-4 mr-1">
                                    <CornerDownRight className="w-4 h-4 text-slate-400" />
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
                                <span
                                  onClick={() => toggleExpand(tag.id)}
                                  className="text-[10px] font-medium text-slate-500 bg-slate-100 hover:bg-slate-200 border border-slate-200 px-1.5 py-0.5 rounded cursor-pointer transition-colors"
                                >
                                  {tag.subCount} sub-tag{tag.subCount > 1 ? "s" : ""}
                                </span>
                              )}

                              {/* Description tooltip hint if present */}
                              {tag.description && (
                                <span className="text-[11px] text-slate-400 truncate max-w-[140px]" title={tag.description}>
                                  · {tag.description}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Quick Color Picker Trigger */}
                        <td className="px-2 py-3 border-r border-slate-200 text-center">
                          <Popover>
                            <PopoverTrigger asChild>
                              <button
                                type="button"
                                title={`Change color for "${tag.name}"`}
                                className="w-6 h-6 rounded-full border border-slate-300 shadow-2xs inline-flex items-center justify-center hover:scale-110 transition-transform cursor-pointer"
                                style={{ backgroundColor: tag.color || DEFAULT_TAG_COLOR }}
                              >
                                <Palette className="w-2.5 h-2.5 text-white drop-shadow mix-blend-difference" />
                              </button>
                            </PopoverTrigger>
                            <PopoverContent className="w-64 p-3 bg-white shadow-xl rounded-xl border border-slate-200" align="center">
                              <div className="text-xs font-semibold text-slate-800 mb-2">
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
                        <td className="px-4 py-3 border-r border-slate-200">
                          <button
                            type="button"
                            onClick={() => handleOpenQuickCategory(tag)}
                            className="text-[#1877F2] font-normal hover:underline text-left text-xs sm:text-sm"
                          >
                            {tag.category_name || "No category"}
                          </button>
                        </td>

                        {/* Contact Count */}
                        <td className="px-4 py-3 border-r border-slate-200 text-center">
                          {tag.contact_count > 0 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              {tag.contact_count} contact{tag.contact_count > 1 ? "s" : ""}
                            </span>
                          ) : (
                            <span className="text-slate-400 text-xs">—</span>
                          )}
                        </td>

                        {/* Updated Date */}
                        <td className="px-4 py-3 border-r border-slate-200 text-slate-600 text-xs whitespace-nowrap">
                          {formatGhlDate(tag.updated_at)}
                        </td>

                        {/* Row Actions */}
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            {/* Direct "+ Sub-tag" button */}
                            <button
                              type="button"
                              onClick={() => handleOpenCreateTag(tag.id)}
                              title={`Add sub-tag under "${tag.name}"`}
                              className="text-slate-500 hover:text-blue-600 transition-colors p-1.5 rounded-md hover:bg-blue-50"
                            >
                              <GitFork className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenEditTag(tag)}
                              title="Edit tag"
                              className="text-slate-500 hover:text-slate-900 transition-colors p-1.5 rounded-md hover:bg-slate-100"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenDeleteTag(tag)}
                              title="Delete tag"
                              className="text-slate-500 hover:text-red-600 transition-colors p-1.5 rounded-md hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-700">
                  <th className="w-12 px-4 py-3 text-center border-r border-slate-200">
                    <input
                      type="checkbox"
                      checked={paginatedItems.length > 0 && selectedCategories.length === paginatedItems.length}
                      onChange={toggleSelectAllCategories}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-4 w-4 cursor-pointer"
                    />
                  </th>
                  <th
                    onClick={() => handleSort("name")}
                    className="w-[28%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70"
                  >
                    <div className="flex items-center justify-between">
                      <span>Category name</span>
                      {sortField === "name" && (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("description")}
                    className="w-[24%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70"
                  >
                    <div className="flex items-center justify-between">
                      <span>Description</span>
                      {sortField === "description" && (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("tag_count")}
                    className="w-[14%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70"
                  >
                    <div className="flex items-center justify-between">
                      <span>Tags</span>
                      {sortField === "tag_count" && (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort("updated_at")}
                    className="w-[18%] px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 border-r border-slate-200 cursor-pointer select-none hover:bg-slate-100/70"
                  >
                    <div className="flex items-center justify-between">
                      <span>Updated</span>
                      {sortField === "updated_at" ? (
                        sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-blue-600" /> : <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                      ) : (
                        <ArrowDown className="w-3.5 h-3.5 text-slate-400 opacity-40" />
                      )}
                    </div>
                  </th>
                  <th className="w-20 px-4 py-3 font-semibold text-xs uppercase tracking-wider text-slate-600 text-center">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {paginatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-16 text-slate-500">
                      <div className="flex flex-col items-center gap-2">
                        <FolderPlus className="w-8 h-8 text-slate-300" />
                        <p className="font-semibold text-slate-700 text-sm">No categories found</p>
                        <p className="text-xs text-slate-400">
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
                          "transition-colors hover:bg-slate-50/70",
                          isChecked && "bg-blue-50/25"
                        )}
                      >
                        <td className="px-4 py-3 text-center border-r border-slate-200">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectCategory(cat.id)}
                            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-4 w-4 cursor-pointer"
                          />
                        </td>
                        <td className="px-4 py-3 border-r border-slate-200 font-medium text-slate-800">
                          {cat.name}
                        </td>
                        <td className="px-4 py-3 border-r border-slate-200 text-slate-600 text-xs">
                          {cat.description || <span className="text-slate-300">—</span>}
                        </td>
                        <td className="px-4 py-3 border-r border-slate-200">
                          <button
                            type="button"
                            onClick={() => viewTagsInCategory(cat.id)}
                            className="text-[#1877F2] font-normal hover:underline text-xs sm:text-sm"
                          >
                            {count} tag{count === 1 ? "" : "s"}
                          </button>
                        </td>
                        <td className="px-4 py-3 border-r border-slate-200 text-slate-600 text-xs whitespace-nowrap">
                          {formatGhlDate(cat.updated_at)}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenEditCategory(cat)}
                              title="Edit category"
                              className="text-slate-500 hover:text-slate-900 transition-colors p-1.5 rounded hover:bg-slate-100"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenDeleteCategory(cat)}
                              title="Delete category"
                              className="text-slate-500 hover:text-red-600 transition-colors p-1.5 rounded hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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
        <div className="flex flex-col sm:flex-row items-center justify-end gap-5 px-5 py-3 border-t border-slate-200 bg-white">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span>Rows per page</span>
            <div className="relative inline-block">
              <select
                value={pageSize}
                onChange={e => setPageSize(Number(e.target.value))}
                className="appearance-none border border-slate-200 rounded pl-2.5 pr-6 py-1 text-xs text-slate-700 bg-white font-normal outline-none focus:border-blue-500 cursor-pointer"
              >
                {PAGE_SIZE_OPTIONS.map(size => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          <div className="text-xs text-slate-600 font-normal">
            {currentItems.length === 0
              ? "0 - 0 of 0"
              : `${(page - 1) * pageSize + 1} - ${Math.min(page * pageSize, currentItems.length)} of ${currentItems.length}`}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page === 1}
              onClick={() => setPage(p => Math.max(1, p - 1))}
              className="px-2.5 py-1 text-xs border border-slate-200 rounded text-slate-600 disabled:text-slate-300 disabled:cursor-not-allowed hover:not-disabled:bg-slate-50 transition-colors bg-white"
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
                        ? "border-slate-300 font-semibold text-slate-900 bg-white shadow-2xs"
                        : "border-transparent text-slate-600 hover:bg-slate-50"
                    )}
                  >
                    {p}
                  </button>
                );
              }
              if (p === 2 && page > 3) {
                return <span key="dots-1" className="text-xs text-slate-400 px-1">...</span>;
              }
              if (p === totalPages - 1 && page < totalPages - 2) {
                return <span key="dots-2" className="text-xs text-slate-400 px-1">...</span>;
              }
              return null;
            })}

            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 text-xs border border-slate-200 rounded text-slate-600 disabled:text-slate-300 disabled:cursor-not-allowed hover:not-disabled:bg-slate-50 transition-colors bg-white"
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
            <DialogTitle className="text-lg font-bold text-slate-900">Create Tag</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Add a tag with custom color and nest it under a parent tag if desired.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateTag} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-slate-700">Tag name *</Label>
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
              <Label className="text-xs font-semibold text-slate-700 block mb-1.5">Tag Color</Label>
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
                <Label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <GitFork className="w-3.5 h-3.5 text-blue-600" />
                  Parent Tag (Nest Under Another Tag)
                </Label>
                <span className="text-[11px] text-slate-400">Optional</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 mb-1.5">
                Nest this tag under an existing tag (e.g., Parent: "Customer", Sub-tag: "VIP")
              </p>
              <div className="relative">
                <select
                  value={tagForm.parent_id}
                  onChange={e => setTagForm(p => ({ ...p, parent_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">None (Top-level Tag)</option>
                  {rootTags.map(rt => (
                    <option key={rt.id} value={rt.id}>
                      {rt.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* Category */}
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-slate-700">Category</Label>
                <button
                  type="button"
                  onClick={() => { setShowCreateTagModal(false); handleOpenCreateCategory(); }}
                  className="text-xs text-[#1877F2] hover:underline"
                >
                  + New category
                </button>
              </div>
              <div className="relative mt-1">
                <select
                  value={tagForm.category_id}
                  onChange={e => setTagForm(p => ({ ...p, category_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">No category</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-slate-700">Description</Label>
              <Textarea
                placeholder="Add optional notes about this tag..."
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
                className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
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
            <DialogTitle className="text-lg font-bold text-slate-900">Edit Tag</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Update tag color, name, parent hierarchy, and category.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdateTag} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-slate-700">Tag name *</Label>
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
              <Label className="text-xs font-semibold text-slate-700 block mb-1.5">Tag Color</Label>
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
                <Label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <GitFork className="w-3.5 h-3.5 text-blue-600" />
                  Parent Tag (Nest Under Another Tag)
                </Label>
                <span className="text-[11px] text-slate-400">Optional</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 mb-1.5">
                Change parent tag to move this tag under another or make it top-level.
              </p>
              <div className="relative">
                <select
                  value={tagForm.parent_id}
                  onChange={e => setTagForm(p => ({ ...p, parent_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">None (Top-level Tag)</option>
                  {availableParentsForEdit.map(pt => (
                    <option key={pt.id} value={pt.id}>
                      {pt.name} {pt.parent_name ? `(${pt.parent_name} / ${pt.name})` : ""}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-slate-700">Category</Label>
              <div className="relative mt-1">
                <select
                  value={tagForm.category_id}
                  onChange={e => setTagForm(p => ({ ...p, category_id: e.target.value }))}
                  className="w-full appearance-none h-9 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">No category</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold text-slate-700">Description</Label>
              <Textarea
                placeholder="Add optional notes about this tag..."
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
                className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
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
            <DialogTitle className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-red-500" />
              Delete Tag
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1 space-y-2">
              <p>
                Are you sure you want to delete the tag{" "}
                <span className="font-semibold text-slate-800">"{tagToDelete?.name}"</span>?
              </p>
              {tagToDelete?.contact_count > 0 && (
                <p className="text-amber-700 bg-amber-50 p-2 rounded-md border border-amber-200">
                  ⚠️ This tag is currently assigned to <strong>{tagToDelete.contact_count} contact(s)</strong>. It will be removed from all of them.
                </p>
              )}
              {tagToDelete && (tagChildrenMap.get(tagToDelete.id) || []).length > 0 && (
                <p className="text-blue-700 bg-blue-50 p-2 rounded-md border border-blue-200">
                  ℹ️ This tag has <strong>{(tagChildrenMap.get(tagToDelete.id) || []).length} sub-tag(s)</strong>. They will automatically be converted to top-level tags so your sub-tags are preserved.
                </p>
              )}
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
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Delete Tag
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK COLOR CHANGE MODAL */}
      <Dialog open={showBulkColorModal} onOpenChange={setShowBulkColorModal}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">Change Color in Bulk</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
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
              className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Apply Color
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK PARENT CHANGE MODAL (Tag under another tag) */}
      <Dialog open={showBulkParentModal} onOpenChange={setShowBulkParentModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">Change Parent Tag</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Nest {selectedTags.length} selected tag(s) under a parent tag, or remove parent to make them top-level.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-slate-700">Parent Tag</Label>
            <div className="relative mt-1">
              <select
                value={bulkParentId}
                onChange={e => setBulkParentId(e.target.value)}
                className="w-full appearance-none h-9 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value="">None (Make Top-Level Tags)</option>
                {rootTags
                  .filter(rt => !selectedTags.includes(rt.id))
                  .map(rt => (
                    <option key={rt.id} value={rt.id}>{rt.name}</option>
                  ))}
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
              className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Update Hierarchy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK CATEGORY MODAL */}
      <Dialog open={showBulkCategoryModal} onOpenChange={setShowBulkCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">Change Category</DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Select a category to apply to {selectedTags.length} selected tag{selectedTags.length > 1 ? "s" : ""}.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-slate-700">Category</Label>
            <div className="relative mt-1">
              <select
                value={bulkCategoryId}
                onChange={e => setBulkCategoryId(e.target.value)}
                className="w-full appearance-none h-9 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value="">No category</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
              className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BULK DELETE CONFIRMATION */}
      <Dialog open={showBulkDeleteModal} onOpenChange={setShowBulkDeleteModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">Delete Selected Tags</DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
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
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Delete Tags
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* QUICK ASSIGN CATEGORY MODAL */}
      <Dialog open={showAssignCategoryModal} onOpenChange={setShowAssignCategoryModal}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">Assign Category</DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Select a category for tag <span className="font-semibold text-slate-800">"{tagForQuickCategory?.name}"</span>.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-xs font-semibold text-slate-700">Category</Label>
            <div className="relative mt-1">
              <select
                value={quickCategoryId}
                onChange={e => setQuickCategoryId(e.target.value)}
                className="w-full appearance-none h-9 border border-slate-300 rounded-md px-3 py-1.5 text-sm bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value="">No category</option>
                {categories.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
              className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
            >
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CREATE CATEGORY MODAL */}
      <Dialog open={showCreateCategoryModal} onOpenChange={setShowCreateCategoryModal}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-slate-900">Create category</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Categories help organize and group your tags.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateCategory} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-slate-700">Category name *</Label>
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
              <Label className="text-xs font-semibold text-slate-700">Description</Label>
              <Textarea
                placeholder="Add optional notes about this category..."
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
                className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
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
            <DialogTitle className="text-lg font-bold text-slate-900">Edit category</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Update category details.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdateCategory} className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-semibold text-slate-700">Category name *</Label>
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
              <Label className="text-xs font-semibold text-slate-700">Description</Label>
              <Textarea
                placeholder="Add optional notes about this category..."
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
                className="bg-[#1877F2] hover:bg-blue-600 text-white text-sm h-9"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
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
            <DialogTitle className="text-lg font-bold text-slate-900">Delete Category</DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Are you sure you want to delete category{" "}
              <span className="font-semibold text-slate-800">"{categoryToDelete?.name}"</span>?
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
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Delete category
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
