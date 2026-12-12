import { useState, useEffect, useMemo, useRef } from "react";
import {
  Plus, FolderPlus, Search, Trash2, Copy, Edit, Folder as FolderIcon,
  X, ChevronDown, MessageSquare, Mail, MoreVertical, Filter, FolderInput,
  FolderOpen, FileText
} from "lucide-react";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/app/kit";
import { SkeletonCards, SkeletonTableRows } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { getSubAccountDoc } from "@/lib/tenancyApi";
// Snippet / SnippetFolder / SmsTemplate: Firestore, or the VPS (account records) for a sub-account on the VPS
import { storeAdd, storeDelete, storeSet, storeUpdate, storeWatch } from "@/lib/accountStore";
import { scopedList } from "@/lib/accountDocs";
import CreateTextSnippetModal from "@/components/snippets/CreateTextSnippetModal";
import CreateEmailSnippetModal from "@/components/snippets/CreateEmailSnippetModal";
import { NewFolderModal, MoveToFolderModal } from "@/components/snippets/FolderManageModals";
import { confirmAction } from "@/components/app/confirm";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { htmlToText } from "@/lib/htmlText";

export default function SnippetsView({ accountId }) {
  const { t, i18n } = useTranslation("conversations");
  const [snippets, setSnippets] = useState([]);
  const [derivedFolders, setDerivedFolders] = useState([]); // folder names used by snippets
  const [savedFolders, setSavedFolders] = useState([]); // SnippetFolder docs (folders can exist before they hold snippets)
  const folders = useMemo(
    () => Array.from(new Set([...derivedFolders, ...savedFolders.map((f) => f.name)].filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [derivedFolders, savedFolders]
  );
  const [loading, setLoading] = useState(true);

  // Subaccount info for live mobile preview
  const [subAccount, setSubAccount] = useState(null);

  // Navigation & Subtabs
  const [activeSubTab, setActiveSubTab] = useState("all"); // "all" | "folders"
  const [selectedFolderFilter, setSelectedFolderFilter] = useState(null); // when drilling into a folder

  // Search & Type Filter
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all"); // "all" | "text" | "email"
  const [showTypeFilterMenu, setShowTypeFilterMenu] = useState(false);

  // Pagination
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Selection
  const [selectedIds, setSelectedIds] = useState([]);

  // Modals state
  const [showNewSnippetDropdown, setShowNewSnippetDropdown] = useState(false);
  const [textModalOpen, setTextModalOpen] = useState(false);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [editingSnippet, setEditingSnippet] = useState(null);

  const [newFolderModalOpen, setNewFolderModalOpen] = useState(false);
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [movingSnippetIds, setMovingSnippetIds] = useState([]);

  // Active action menu row ID
  const [activeMenuId, setActiveMenuId] = useState(null);

  const dropdownRef = useRef(null);
  const migrationStarted = useRef(false);
  const typeFilterRef = useRef(null);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setShowNewSnippetDropdown(false);
      }
      if (typeFilterRef.current && !typeFilterRef.current.contains(e.target)) {
        setShowTypeFilterMenu(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  // Fetch subaccount details
  useEffect(() => {
    if (!accountId) return;
    getSubAccountDoc(accountId)
      .then((sa) => {
        if (sa) setSubAccount(sa);
      })
      .catch(() => {});
  }, [accountId]);

  // Saved folders (SnippetFolder collection), so an empty folder survives a reload and is shared with the team.
  useEffect(() => {
    setSavedFolders([]);
    if (!accountId) return undefined;
    const unsub = storeWatch("SnippetFolder", accountId, {},
      (docs) => setSavedFolders(docs),
      (err) => console.warn("SnippetFolder listener error:", err?.message || err)
    );
    return () => unsub();
  }, [accountId]);

  // Real-time synchronization of Snippets for this subaccount
  useEffect(() => {
    if (!accountId) return;
    setLoading(true);

    const unsubscribe = storeWatch("Snippet", accountId, {},
      (docs) => {
        const list = [...docs];
        // Sort descending by updated_date / created_date
        list.sort((a, b) => {
          const dateA = new Date(a.updated_date || a.created_date || 0);
          const dateB = new Date(b.updated_date || b.created_date || 0);
          return dateB - dateA;
        });
        setSnippets(list);

        // Derive folders from snippets & explicit folders
        setDerivedFolders(Array.from(new Set(list.map((s) => s.folder?.trim()).filter(Boolean))));
        setLoading(false);

        // One-time import of legacy SMS templates. Runs once per page visit (not on every snapshot), uses the
        // template's own id for the snippet (so a race can never create two copies) and flags the legacy doc so a
        // snippet you delete later does not come back.
        if (!migrationStarted.current) {
          migrationStarted.current = true;
          scopedList("SmsTemplate", accountId)
            .then((smsDocs) => {
              smsDocs.forEach(async (docSnap) => {
                const legacy = docSnap;
                if (legacy.migrated_to_snippet || (!legacy.name && !legacy.body)) return;
                try {
                  const duplicate = list.some((existing) => existing.id === docSnap.id || (existing.name?.trim().toLowerCase() === (legacy.name || "").trim().toLowerCase() && (existing.body || "") === (legacy.body || "")));
                  if (!duplicate) {
                    await storeSet("Snippet", accountId, docSnap.id, {
                      sub_account_id: accountId,
                      name: legacy.name || "SMS Snippet",
                      body: legacy.body || "",
                      type: "text",
                      folder: "",
                      attachments: [],
                      migrated_from_sms_template: true,
                      created_date: legacy.created_at || new Date().toISOString(),
                      updated_date: legacy.updated_at || new Date().toISOString(),
                    });
                  }
                  await storeUpdate("SmsTemplate", accountId, docSnap.id, { migrated_to_snippet: true });
                } catch (e) {
                  console.warn("Failed to migrate legacy SmsTemplate:", e);
                }
              });
            })
            .catch(() => {});
        }
      },
      (err) => {
        console.warn("Snippet sync warning:", err);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [accountId]);

  // Filtered Snippets
  const filteredSnippets = useMemo(() => {
    return snippets.filter((s) => {
      // Folder drilldown
      if (selectedFolderFilter) {
        if ((s.folder || "").trim().toLowerCase() !== selectedFolderFilter.toLowerCase()) {
          return false;
        }
      }

      // Type filter
      if (typeFilter !== "all") {
        const itemType = (s.type || "text").toLowerCase();
        if (itemType !== typeFilter) return false;
      }

      // Search
      if (search.trim()) {
        const queryStr = search.trim().toLowerCase();
        const corpus = `${s.name || ""} ${s.body || ""} ${s.subject || ""} ${s.folder || ""}`.toLowerCase();
        if (!corpus.includes(queryStr)) return false;
      }

      return true;
    });
  }, [snippets, selectedFolderFilter, typeFilter, search]);

  // Pagination calculation
  const totalItems = filteredSnippets.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const paginatedSnippets = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredSnippets.slice(start, start + pageSize);
  }, [filteredSnippets, page, pageSize]);

  // Selection handlers
  const allCurrentPageSelected =
    paginatedSnippets.length > 0 &&
    paginatedSnippets.every((s) => selectedIds.includes(s.id));

  const toggleSelectAll = () => {
    if (allCurrentPageSelected) {
      const pageIds = new Set(paginatedSnippets.map((s) => s.id));
      setSelectedIds((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      const pageIds = paginatedSnippets.map((s) => s.id);
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const toggleSelectOne = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  // CRUD actions
  const handleSaveSnippet = async (data) => {
    const now = new Date().toISOString();
    if (data.id) {
      // Update
      await storeUpdate("Snippet", accountId, data.id, {
        name: data.name,
        body: data.body,
        subject: data.subject || "",
        folder: data.folder || "",
        type: data.type || "text",
        attachments: data.attachments || [],
        updated_date: now
      });
      toast.success(t("tools.snippets.updated"));
    } else {
      // Create
      await storeAdd("Snippet", accountId, {
        name: data.name,
        body: data.body,
        subject: data.subject || "",
        folder: data.folder || "",
        type: data.type || "text",
        attachments: data.attachments || [],
        sub_account_id: accountId,
        created_date: now,
        updated_date: now
      });
      toast.success(t("tools.snippets.created"));
    }
  };

  const handleDeleteSnippet = async (id, name = t("tools.snippets.default_name")) => {
    if (!(await confirmAction({ title: t("tools.snippets.delete_title", { name }), description: t("tools.snippets.delete_description"), confirmText: t("tools.snippets.delete_confirm") }))) return;
    try {
      await storeDelete("Snippet", accountId, id);
      setSelectedIds((prev) => prev.filter((x) => x !== id));
      toast.success(t("tools.snippets.deleted"));
    } catch (err) {
      console.error("Delete snippet error:", err);
      toast.error(t("tools.snippets.delete_failed"));
    }
  };

  const handleDuplicateSnippet = async (snippet) => {
    try {
      const now = new Date().toISOString();
      await storeAdd("Snippet", accountId, {
        name: `${snippet.name} (Copy)`, // the new snippet's name (data), i18n-ignore
        body: snippet.body || "",
        subject: snippet.subject || "",
        folder: snippet.folder || "",
        type: snippet.type || "text",
        attachments: snippet.attachments || [],
        sub_account_id: accountId,
        created_date: now,
        updated_date: now
      });
      toast.success(t("tools.snippets.duplicated", { name: snippet.name }));
    } catch (err) {
      console.error("Duplicate snippet error:", err);
      toast.error(t("tools.snippets.duplicate_failed"));
    }
  };

  // Bulk actions
  const handleBulkDelete = async () => {
    if (!selectedIds.length) return;
    if (!(await confirmAction({ title: t("tools.snippets.bulk_delete_title", { count: selectedIds.length }), description: t("tools.snippets.bulk_delete_description"), confirmText: t("tools.snippets.bulk_delete_confirm") }))) return;

    toast.loading(t("tools.snippets.deleting"), { id: "bulk-snippet-del" });
    try {
      await Promise.all(selectedIds.map((id) => storeDelete("Snippet", accountId, id)));
      setSelectedIds([]);
      toast.success(t("tools.snippets.bulk_deleted"), { id: "bulk-snippet-del" });
    } catch (err) {
      console.error("Bulk delete error:", err);
      toast.error(t("tools.snippets.bulk_delete_failed"), { id: "bulk-snippet-del" });
    }
  };

  const handleMoveToFolder = async (folderName) => {
    const ids = movingSnippetIds;
    if (!ids.length) return;

    const now = new Date().toISOString();
    toast.loading(folderName ? t("tools.snippets.moving_to", { folder: folderName }) : t("tools.snippets.moving_to_root"), { id: "move-snippets" });
    try {
      await Promise.all(
        ids.map((id) =>
          storeUpdate("Snippet", accountId, id, {
            folder: folderName,
            updated_date: now
          })
        )
      );
      toast.success(t("tools.snippets.moved"), { id: "move-snippets" });
      setMovingSnippetIds([]);
    } catch (err) {
      console.error("Move error:", err);
      toast.error(t("tools.snippets.move_failed"), { id: "move-snippets" });
    }
  };

  const handleCreateFolder = async (folderName) => {
    const name = folderName.trim().slice(0, 80);
    if (folders.some((f) => f.toLowerCase() === name.toLowerCase())) {
      toast.error(t("tools.snippets.folder_exists", { name }));
      return;
    }
    const now = new Date().toISOString();
    await storeAdd("SnippetFolder", accountId, { sub_account_id: accountId, name, created_date: now, updated_date: now });
    toast.success(t("tools.snippets.folder_created", { name }));
  };

  // Date formatter matching screenshot: "Oct 20, 2025 10:08 AM"
  const formatDate = (isoString) => {
    if (!isoString) return "—";
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    // English keeps its GoHighLevel look ("Oct 20, 2025 10:08 AM"); other languages use their own (Intl) format.
    if ((i18n.resolvedLanguage || i18n.language) !== "en") return formatDateTime(d, { dateStyle: "medium", timeStyle: "short" });

    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const month = monthNames[d.getMonth()];
    const day = d.getDate();
    const year = d.getFullYear();

    let hours = d.getHours();
    const minutes = d.getMinutes().toString().padStart(2, "0");
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12;
    const hoursStr = hours.toString().padStart(2, "0");

    return `${month} ${day}, ${year} ${hoursStr}:${minutes} ${ampm}`;
  };

  // Plain text stripper for snippet body preview
  const getBodyPreview = (snippet) => {
    if (!snippet?.body) return "—";
    if (snippet.type === "email") {
      // Never innerHTML: a stored body like <img onerror> would run (snippets also arrive through shared snapshots).
      return htmlToText(snippet.body) || "—";
    }
    return snippet.body;
  };

  return (
    <div className="flex-1 flex flex-col bg-canvas min-h-0 text-ink">
      <div className="max-w-[1360px] w-full mx-auto px-5 py-6 lg:px-8 space-y-5">
        {/* Page Header (GoHighLevel exact layout) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">{t("tools.snippets.title")}</h2>
            <p className="mt-1 max-w-[72ch] text-[13px] leading-5 text-ink-3">
              {t("tools.snippets.description")}
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* New Folder Button */}
            <button
              type="button"
              onClick={() => setNewFolderModalOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-3"
            >
              <FolderPlus aria-hidden="true" className="w-3.5 h-3.5" />
              {t("tools.snippets.create_folder")}
            </button>

            {/* New Snippet Dropdown */}
            <div className="relative" ref={dropdownRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={showNewSnippetDropdown}
                onClick={() => setShowNewSnippetDropdown(!showNewSnippetDropdown)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#3b76f6]"
              >
                <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                {t("tools.snippets.create_snippet")}
                <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 ml-0.5 opacity-80" />
              </button>

              {showNewSnippetDropdown && (
                <div role="menu" className="absolute right-0 top-full z-50 mt-1.5 w-48 rounded-xl border border-line-2 bg-surface-2 p-1 text-[13px] shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSnippet(null);
                      setTextModalOpen(true);
                      setShowNewSnippetDropdown(false);
                    }}
                    role="menuitem"
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <MessageSquare aria-hidden="true" className="w-4 h-4 text-ink-3" />
                    {t("tools.snippets.text_snippet")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSnippet(null);
                      setEmailModalOpen(true);
                      setShowNewSnippetDropdown(false);
                    }}
                    role="menuitem"
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <Mail aria-hidden="true" className="w-4 h-4 text-ink-3" />
                    {t("tools.snippets.email_snippet")}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Subtabs Bar: All Snippets / Folders */}
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line">
          <div role="tablist" className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setActiveSubTab("all");
                setSelectedFolderFilter(null);
                setPage(1);
              }}
              role="tab"
              aria-selected={activeSubTab === "all" && !selectedFolderFilter}
              className={cn(
                "-mb-px h-9 border-b-2 px-2.5 text-[13px] font-medium transition-colors",
                activeSubTab === "all" && !selectedFolderFilter
                  ? "border-primary text-ink"
                  : "border-transparent text-ink-3 hover:text-ink-2"
              )}
            >
              {t("tools.snippets.all_snippets")}
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveSubTab("folders");
                setSelectedFolderFilter(null);
                setPage(1);
              }}
              role="tab"
              aria-selected={activeSubTab === "folders"}
              className={cn(
                "-mb-px h-9 border-b-2 px-2.5 text-[13px] font-medium transition-colors",
                activeSubTab === "folders"
                  ? "border-primary text-ink"
                  : "border-transparent text-ink-3 hover:text-ink-2"
              )}
            >
              {t("tools.snippets.folders")}
            </button>

            {selectedFolderFilter && (
              <div className="-mb-px flex h-9 items-center gap-1.5 border-b-2 border-primary px-2.5 text-[13px] font-medium text-ink">
                <FolderIcon aria-hidden="true" className="w-3.5 h-3.5" />
                <span>{selectedFolderFilter}</span>
                <button aria-label={t("tools.snippets.clear_folder_filter")}
                  type="button"
                  onClick={() => setSelectedFolderFilter(null)}
                  className="grid h-5 w-5 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink"
                  title={t("tools.snippets.clear_folder_filter")}
                >
                  <X aria-hidden="true" className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>

          {/* Search Bar on Right (Matching GHL position) */}
          <div className="relative w-64 pb-2">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -mt-1 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <input
              type="search"
              aria-label={t("tools.snippets.search")}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={t("tools.snippets.search_placeholder")}
              className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-colors focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            />
          </div>
        </div>

        {/* Bulk Action Toolbar if rows are selected */}
        {selectedIds.length > 0 && (
          <div className="flex items-center justify-between rounded-xl border border-line-2 bg-surface-2 px-4 py-2">
            <div className="flex items-center gap-3">
              <span className="text-[13px] font-medium text-ink tabular-nums">
                {t("tools.snippets.selected", { count: selectedIds.length })}
              </span>
              <div className="h-4 w-px bg-line" />
              <button
                type="button"
                onClick={() => {
                  setMovingSnippetIds(selectedIds);
                  setMoveModalOpen(true);
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink"
              >
                <FolderInput aria-hidden="true" className="w-3.5 h-3.5" />
                {t("tools.snippets.move_to_folder")}
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-red-300 hover:bg-red-500/10"
              >
                <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                {t("common:actions.delete")}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="inline-flex h-7 items-center rounded-md px-2 text-[13px] text-ink-3 hover:bg-surface-3 hover:text-ink"
            >
              {t("tools.snippets.clear_selection")}
            </button>
          </div>
        )}

        {/* View Mode 1: FOLDERS TAB */}
        {activeSubTab === "folders" && !selectedFolderFilter && (
          <div className="space-y-4">
            {loading && folders.length === 0 ? (
              <SkeletonCards count={4} lines={1} grid="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4" label={t("tools.snippets.loading")} />
            ) : folders.length === 0 ? (
              <div className="panel">
                <EmptyState
                  icon={FolderIcon}
                  title={t("tools.snippets.no_folders_title")}
                  body={t("tools.snippets.no_folders_body")}
                  action={
                    <button
                      type="button"
                      onClick={() => setNewFolderModalOpen(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-3"
                    >
                      <FolderPlus aria-hidden="true" className="h-3.5 w-3.5" />
                      {t("tools.snippets.create_folder")}
                    </button>
                  }
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                {folders.map((fName) => {
                  const count = snippets.filter(
                    (s) => (s.folder || "").trim().toLowerCase() === fName.toLowerCase()
                  ).length;
                  return (
                    <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                      key={fName}
                      onClick={() => {
                        setSelectedFolderFilter(fName);
                        setActiveSubTab("all");
                      }}
                      className="panel panel-hover group flex cursor-pointer items-start justify-between p-4"
                    >
                      <div className="flex items-center gap-3">
                        <FolderOpen aria-hidden="true" className="h-5 w-5 shrink-0 text-ink-4" />
                        <div>
                          <p className="max-w-[150px] truncate text-[13px] font-medium text-ink">
                            {fName}
                          </p>
                          <p className="mt-0.5 text-[12px] text-ink-3 tabular-nums">
                            {t("tools.snippets.count", { count })}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* View Mode 2: ALL SNIPPETS TABLE (Matching Screenshot 2) */}
        {(activeSubTab === "all" || selectedFolderFilter) && (
          <div className="panel overflow-hidden">
            <div className="overflow-x-auto min-h-[360px]">
              <table className="w-full text-[13px] text-left">
                <thead className="border-b border-line text-[12px] text-ink-3">
                  <tr>
                    {/* Checkbox column */}
                    <th className="w-10 px-4 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={allCurrentPageSelected}
                        onChange={toggleSelectAll}
                        className="rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
                      />
                    </th>

                    {/* Name */}
                    <th className="px-4 py-2.5 font-medium">{t("tools.snippets.col_name")}</th>

                    {/* Body */}
                    <th className="px-4 py-2.5 font-medium">{t("tools.snippets.col_body")}</th>

                    {/* Folder */}
                    <th className="px-4 py-2.5 font-medium">{t("tools.snippets.col_folder")}</th>

                    {/* Type with filter dropdown */}
                    <th className="px-4 py-2.5 font-medium relative">
                      <div className="flex items-center gap-1.5" ref={typeFilterRef}>
                        <span>{t("tools.snippets.col_type")}</span>
                        <button aria-label={t("tools.snippets.filter_type")}
                          type="button"
                          onClick={() => setShowTypeFilterMenu(!showTypeFilterMenu)}
                          className={cn(
                            "p-0.5 rounded hover:bg-surface-3 text-ink-3 hover:text-ink-2 transition-colors",
                            typeFilter !== "all" && "text-blue-400"
                          )}
                          title={t("tools.snippets.filter_type")}
                        >
                          <Filter aria-hidden="true" className="w-3 h-3" />
                        </button>

                        {showTypeFilterMenu && (
                          <div className="absolute left-4 top-full mt-1 w-32 bg-surface-1 rounded-lg shadow-xl border border-line z-50 py-1 text-xs">
                            {[
                              { key: "all", label: t("tools.snippets.all_types") },
                              { key: "text", label: t("tools.snippets.type_text") },
                              { key: "email", label: t("tools.snippets.type_email") }
                            ].map((opt) => (
                              <button
                                key={opt.key}
                                type="button"
                                onClick={() => {
                                  setTypeFilter(opt.key);
                                  setShowTypeFilterMenu(false);
                                  setPage(1);
                                }}
                                className={cn(
                                  "w-full text-left px-3 py-1.5 hover:bg-surface-2 transition-colors",
                                  typeFilter === opt.key && "font-semibold text-blue-400 bg-blue-500/5"
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </th>

                    {/* Date Updated */}
                    <th className="px-4 py-2.5 font-medium whitespace-nowrap">{t("tools.snippets.col_updated")}</th>

                    {/* Actions Menu Header */}
                    <th className="w-12 px-4 py-3" />
                  </tr>
                </thead>

                <tbody className="divide-y divide-line">
                  {loading ? (
                    <SkeletonTableRows rows={7} cols={7} label={t("tools.snippets.loading")} />
                  ) : paginatedSnippets.length === 0 ? (
                    <tr>
                      <td colSpan={7}>
                        <EmptyState
                          icon={search ? Search : FileText}
                          title={search ? t("tools.snippets.no_match_title") : t("tools.snippets.empty_title")}
                          body={search ? t("tools.snippets.no_match_body") : t("tools.snippets.empty_body")}
                        />
                      </td>
                    </tr>
                  ) : (
                    paginatedSnippets.map((s) => {
                      const isSelected = selectedIds.includes(s.id);
                      const isEmail = (s.type || "text").toLowerCase() === "email";
                      const bodyPreview = getBodyPreview(s);

                      return (
                        <tr
                          key={s.id}
                          className={cn(
                            "hover:bg-surface-2 transition-colors group",
                            isSelected && "bg-surface-2"
                          )}
                        >
                          {/* Row Checkbox */}
                          <td className="px-4 py-3.5 text-center">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectOne(s.id)}
                              className="rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
                            />
                          </td>

                          {/* Name */}
                          <td className="px-4 py-3.5 font-medium text-ink whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSnippet(s);
                                if (isEmail) setEmailModalOpen(true);
                                else setTextModalOpen(true);
                              }}
                              className="hover:text-blue-400 hover:underline text-left cursor-pointer"
                            >
                              {s.name}
                            </button>
                          </td>

                          {/* Body */}
                          <td
                            className="px-4 py-3.5 text-ink-2 max-w-[340px] truncate"
                            title={bodyPreview}
                          >
                            {bodyPreview}
                          </td>

                          {/* Folder */}
                          <td className="px-4 py-3.5 text-ink-3 whitespace-nowrap">
                            {s.folder ? (
                              <span className="inline-flex items-center gap-1.5 text-ink-2">
                                <FolderIcon aria-hidden="true" className="w-3 h-3 text-ink-3" />
                                {s.folder}
                              </span>
                            ) : (
                              ""
                            )}
                          </td>

                          {/* Type */}
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <span className="capitalize text-ink-2">
                              {isEmail ? t("tools.snippets.type_email") : t("tools.snippets.type_text")}
                            </span>
                          </td>

                          {/* Date Updated */}
                          <td className="px-4 py-3.5 text-ink-3 whitespace-nowrap">
                            {formatDate(s.updated_date || s.created_date)}
                          </td>

                          {/* Row Action Menu */}
                          <td className="px-4 py-3.5 text-right relative">
                            <button aria-label={t("tools.snippets.row_actions")}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveMenuId(activeMenuId === s.id ? null : s.id);
                              }}
                              className="p-1 rounded text-ink-3 hover:text-ink-2 hover:bg-surface-3 transition-colors cursor-pointer"
                              title={t("tools.snippets.row_actions")}
                            >
                              <MoreVertical aria-hidden="true" className="w-4 h-4" />
                            </button>

                            {/* Action Menu Dropdown */}
                            {activeMenuId === s.id && (
                              <div
                                onMouseLeave={() => setActiveMenuId(null)}
                                className="absolute right-4 top-8 w-36 bg-surface-1 rounded-xl shadow-xl border border-line z-50 py-1 text-xs text-left animate-in fade-in duration-75"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSnippet(s);
                                    if (isEmail) setEmailModalOpen(true);
                                    else setTextModalOpen(true);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-ink-2 hover:bg-surface-2 flex items-center gap-2"
                                >
                                  <Edit aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                  {t("common:actions.edit")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMovingSnippetIds([s.id]);
                                    setMoveModalOpen(true);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-ink-2 hover:bg-surface-2 flex items-center gap-2"
                                >
                                  <FolderInput aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                  {t("tools.snippets.move_to_folder")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleDuplicateSnippet(s);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-ink-2 hover:bg-surface-2 flex items-center gap-2"
                                >
                                  <Copy aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                  {t("tools.snippets.duplicate")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard.writeText(bodyPreview);
                                    toast.success(t("tools.snippets.body_copied"));
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-ink-2 hover:bg-surface-2 flex items-center gap-2"
                                >
                                  <Copy aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                  {t("tools.snippets.copy_content")}
                                </button>
                                <div className="h-px bg-surface-3 my-1" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleDeleteSnippet(s.id, s.name);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-red-400 hover:bg-red-500/10 flex items-center gap-2 font-medium"
                                >
                                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5 text-red-500" />
                                  {t("common:actions.delete")}
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer (GoHighLevel exact layout) */}
            <div className="flex items-center justify-end gap-5 px-6 py-3 border-t border-line text-xs text-ink-3 bg-surface-1">
              {/* Rows per page */}
              <div className="flex items-center gap-2">
                <span>{t("tools.snippets.rows_per_page")}</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="border border-line rounded px-1.5 py-0.5 bg-surface-1 text-ink-2 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </div>

              {/* Range Count */}
              <span>
                {totalItems === 0
                  ? t("tools.snippets.range_empty")
                  : t("tools.snippets.range", { from: (page - 1) * pageSize + 1, to: Math.min(page * pageSize, totalItems), total: totalItems })}
              </span>

              {/* Prev / Page / Next */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="px-2.5 py-1 border border-line rounded text-ink-2 hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors cursor-pointer"
                >
                  {t("common:actions.previous")}
                </button>
                <span className="w-7 h-7 flex items-center justify-center border border-blue-600 rounded bg-blue-500/10 text-blue-400 font-semibold">
                  {page}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages || totalItems === 0}
                  className="px-2.5 py-1 border border-line rounded text-ink-2 hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors cursor-pointer"
                >
                  {t("common:actions.next")}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* MODAL 1: Create / Edit Text Snippet (Screenshot 1) */}
      <CreateTextSnippetModal
        open={textModalOpen}
        onClose={() => {
          setTextModalOpen(false);
          setEditingSnippet(null);
        }}
        snippet={editingSnippet}
        accountId={accountId}
        folders={folders}
        onSave={handleSaveSnippet}
      />

      {/* MODAL 2: Create / Edit Email Snippet (Screenshot 3) */}
      <CreateEmailSnippetModal
        open={emailModalOpen}
        onClose={() => {
          setEmailModalOpen(false);
          setEditingSnippet(null);
        }}
        snippet={editingSnippet}
        accountId={accountId}
        folders={folders}
        businessName={subAccount?.name || "Your Business"}
        businessEmail={subAccount?.email || "business@yourcompany.com"}
        onSave={handleSaveSnippet}
      />

      {/* MODAL 3: New Folder */}
      <NewFolderModal
        open={newFolderModalOpen}
        onClose={() => setNewFolderModalOpen(false)}
        onSave={handleCreateFolder}
      />

      {/* MODAL 4: Move to Folder */}
      <MoveToFolderModal
        open={moveModalOpen}
        onClose={() => {
          setMoveModalOpen(false);
          setMovingSnippetIds([]);
        }}
        folders={folders}
        snippetCount={movingSnippetIds.length}
        onMove={handleMoveToFolder}
      />
    </div>
  );
}