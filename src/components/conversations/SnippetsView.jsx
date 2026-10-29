import { useState, useEffect, useMemo, useRef } from "react";
import {
  Plus, FolderPlus, Search, Trash2, Copy, Edit, Folder as FolderIcon,
  X, ChevronDown, MessageSquare, Mail, MoreVertical, Filter, FolderInput,
  FolderOpen
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  collection, query, where, getDocs, doc, deleteDoc, updateDoc,
  addDoc, getDoc, onSnapshot, setDoc
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import CreateTextSnippetModal from "@/components/snippets/CreateTextSnippetModal";
import CreateEmailSnippetModal from "@/components/snippets/CreateEmailSnippetModal";
import { NewFolderModal, MoveToFolderModal } from "@/components/snippets/FolderManageModals";

export default function SnippetsView({ accountId }) {
  const [snippets, setSnippets] = useState([]);
  const [folders, setFolders] = useState([]);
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
    getDoc(doc(db, "SubAccount", accountId))
      .then((snap) => {
        if (snap.exists()) setSubAccount(snap.data());
      })
      .catch(() => {});
  }, [accountId]);

  // Real-time synchronization of Snippets for this subaccount
  useEffect(() => {
    if (!accountId) return;
    setLoading(true);

    const q = query(collection(db, "Snippet"), where("sub_account_id", "==", accountId));
    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        // Sort descending by updated_date / created_date
        list.sort((a, b) => {
          const dateA = new Date(a.updated_date || a.created_date || 0);
          const dateB = new Date(b.updated_date || b.created_date || 0);
          return dateB - dateA;
        });
        setSnippets(list);

        // Derive folders from snippets & explicit folders
        const derivedFolders = Array.from(
          new Set(list.map((s) => s.folder?.trim()).filter(Boolean))
        ).sort();
        setFolders(derivedFolders);
        setLoading(false);

        // One-time import of legacy SMS templates. Runs once per page visit (not on every snapshot), uses the
        // template's own id for the snippet (so a race can never create two copies) and flags the legacy doc so a
        // snippet you delete later does not come back.
        if (!migrationStarted.current) {
          migrationStarted.current = true;
          getDocs(query(collection(db, "SmsTemplate"), where("sub_account_id", "==", accountId)))
            .then((smsSnap) => {
              smsSnap.docs.forEach(async (docSnap) => {
                const legacy = docSnap.data();
                if (legacy.migrated_to_snippet || (!legacy.name && !legacy.body)) return;
                try {
                  const duplicate = list.some((existing) => existing.id === docSnap.id || (existing.name?.trim().toLowerCase() === (legacy.name || "").trim().toLowerCase() && (existing.body || "") === (legacy.body || "")));
                  if (!duplicate) {
                    await setDoc(doc(db, "Snippet", docSnap.id), {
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
                  await updateDoc(doc(db, "SmsTemplate", docSnap.id), { migrated_to_snippet: true });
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
      await updateDoc(doc(db, "Snippet", data.id), {
        name: data.name,
        body: data.body,
        subject: data.subject || "",
        folder: data.folder || "",
        type: data.type || "text",
        attachments: data.attachments || [],
        updated_date: now
      });
      toast.success("Snippet updated successfully");
    } else {
      // Create
      await addDoc(collection(db, "Snippet"), {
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
      toast.success("Snippet created successfully");
    }
  };

  const handleDeleteSnippet = async (id, name = "Snippet") => {
    if (!confirm(`Are you sure you want to delete '${name}'?`)) return;
    try {
      await deleteDoc(doc(db, "Snippet", id));
      setSelectedIds((prev) => prev.filter((x) => x !== id));
      toast.success("Snippet deleted");
    } catch (err) {
      console.error("Delete snippet error:", err);
      toast.error("Failed to delete snippet");
    }
  };

  const handleDuplicateSnippet = async (snippet) => {
    try {
      const now = new Date().toISOString();
      await addDoc(collection(db, "Snippet"), {
        name: `${snippet.name} (Copy)`,
        body: snippet.body || "",
        subject: snippet.subject || "",
        folder: snippet.folder || "",
        type: snippet.type || "text",
        attachments: snippet.attachments || [],
        sub_account_id: accountId,
        created_date: now,
        updated_date: now
      });
      toast.success(`Duplicated '${snippet.name}'`);
    } catch (err) {
      console.error("Duplicate snippet error:", err);
      toast.error("Failed to duplicate snippet");
    }
  };

  // Bulk actions
  const handleBulkDelete = async () => {
    if (!selectedIds.length) return;
    if (!confirm(`Delete ${selectedIds.length} selected snippet(s)?`)) return;

    toast.loading("Deleting snippets...", { id: "bulk-snippet-del" });
    try {
      await Promise.all(selectedIds.map((id) => deleteDoc(doc(db, "Snippet", id))));
      setSelectedIds([]);
      toast.success("Selected snippets deleted", { id: "bulk-snippet-del" });
    } catch (err) {
      console.error("Bulk delete error:", err);
      toast.error("Failed to delete snippets", { id: "bulk-snippet-del" });
    }
  };

  const handleMoveToFolder = async (folderName) => {
    const ids = movingSnippetIds;
    if (!ids.length) return;

    const now = new Date().toISOString();
    toast.loading(`Moving to ${folderName || "root"}...`, { id: "move-snippets" });
    try {
      await Promise.all(
        ids.map((id) =>
          updateDoc(doc(db, "Snippet", id), {
            folder: folderName,
            updated_date: now
          })
        )
      );
      toast.success("Moved successfully", { id: "move-snippets" });
      setMovingSnippetIds([]);
    } catch (err) {
      console.error("Move error:", err);
      toast.error("Failed to move snippets", { id: "move-snippets" });
    }
  };

  const handleCreateFolder = async (folderName) => {
    setFolders((prev) => Array.from(new Set([...prev, folderName])).sort());
    toast.success(`Folder '${folderName}' created`);
  };

  // Date formatter matching screenshot: "Oct 20, 2025 10:08 AM"
  const formatDate = (isoString) => {
    if (!isoString) return "—";
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;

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
      const tmp = document.createElement("div");
      tmp.innerHTML = snippet.body;
      return tmp.textContent || tmp.innerText || snippet.body;
    }
    return snippet.body;
  };

  return (
    <div className="flex-1 flex flex-col bg-slate-50 min-h-0 text-slate-800">
      <div className="max-w-7xl w-full mx-auto p-6 space-y-4">
        {/* Page Header (GoHighLevel exact layout) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Snippets</h1>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-normal">
              Reusable replies for conversations. A Text Snippet is also what the workflow “Send SMS” step sends; an Email Snippet is a short block for the email composer. Full emails for campaigns and workflows are Email Templates (Marketing → Emails → Templates).
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* New Folder Button */}
            <button
              type="button"
              onClick={() => setNewFolderModalOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 border border-blue-600 bg-white rounded-lg text-xs font-semibold text-blue-600 hover:bg-blue-50 transition-colors shadow-2xs cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              New Folder
            </button>

            {/* New Snippet Dropdown */}
            <div className="relative" ref={dropdownRef}>
              <button
                type="button"
                onClick={() => setShowNewSnippetDropdown(!showNewSnippetDropdown)}
                className="flex items-center gap-1.5 px-4 py-2 bg-[#002f6c] hover:bg-[#002250] text-white rounded-lg text-xs font-semibold transition-all shadow-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                New Snippet
                <ChevronDown className="w-3.5 h-3.5 ml-0.5 opacity-80" />
              </button>

              {showNewSnippetDropdown && (
                <div className="absolute right-0 top-full mt-1.5 w-48 bg-white rounded-xl shadow-xl border border-slate-200 z-50 py-1 text-xs animate-in fade-in zoom-in-95 duration-100">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSnippet(null);
                      setTextModalOpen(true);
                      setShowNewSnippetDropdown(false);
                    }}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 flex items-center gap-2 text-slate-700 font-medium transition-colors"
                  >
                    <MessageSquare className="w-4 h-4 text-slate-500" />
                    Add Text Snippet
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSnippet(null);
                      setEmailModalOpen(true);
                      setShowNewSnippetDropdown(false);
                    }}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 flex items-center gap-2 text-slate-700 font-medium transition-colors"
                  >
                    <Mail className="w-4 h-4 text-slate-500" />
                    Add Email Snippet
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Subtabs Bar: All Snippets / Folders */}
        <div className="flex items-center justify-between border-b border-slate-200 pt-1">
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => {
                setActiveSubTab("all");
                setSelectedFolderFilter(null);
                setPage(1);
              }}
              className={cn(
                "pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer",
                activeSubTab === "all" && !selectedFolderFilter
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              )}
            >
              All Snippets
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveSubTab("folders");
                setSelectedFolderFilter(null);
                setPage(1);
              }}
              className={cn(
                "pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer",
                activeSubTab === "folders"
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              )}
            >
              Folders
            </button>

            {selectedFolderFilter && (
              <div className="flex items-center gap-2 pb-2.5 text-xs font-semibold text-blue-600 border-b-2 border-blue-600">
                <FolderIcon className="w-3.5 h-3.5" />
                <span>{selectedFolderFilter}</span>
                <button
                  type="button"
                  onClick={() => setSelectedFolderFilter(null)}
                  className="hover:text-red-600 p-0.5"
                  title="Clear folder filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>

          {/* Search Bar on Right (Matching GHL position) */}
          <div className="relative w-64 pb-2">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 -mt-1" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search"
              className="w-full pl-8 pr-2.5 py-1 text-xs border border-slate-200 rounded-lg bg-white outline-none focus:border-blue-600 transition-colors shadow-2xs"
            />
          </div>
        </div>

        {/* Bulk Action Toolbar if rows are selected */}
        {selectedIds.length > 0 && (
          <div className="flex items-center justify-between px-4 py-2.5 bg-blue-50 border border-blue-200 rounded-xl animate-in fade-in duration-100">
            <div className="flex items-center gap-3">
              <span className="text-xs font-bold text-blue-800">
                {selectedIds.length} Selected
              </span>
              <div className="h-4 w-px bg-blue-200" />
              <button
                type="button"
                onClick={() => {
                  setMovingSnippetIds(selectedIds);
                  setMoveModalOpen(true);
                }}
                className="text-xs font-semibold text-blue-700 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <FolderInput className="w-3.5 h-3.5" />
                Move to Folder
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                className="text-xs font-semibold text-red-600 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            </div>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-xs text-blue-600 hover:underline cursor-pointer"
            >
              Clear selection
            </button>
          </div>
        )}

        {/* View Mode 1: FOLDERS TAB */}
        {activeSubTab === "folders" && !selectedFolderFilter && (
          <div className="space-y-4">
            {folders.length === 0 ? (
              <div className="p-12 text-center bg-white rounded-xl border border-slate-200">
                <FolderIcon className="w-10 h-10 text-slate-300 mx-auto mb-2 stroke-[1.5]" />
                <h3 className="text-sm font-bold text-slate-800">No Folders Created</h3>
                <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                  Organize your snippets into folders for faster access by team and topic.
                </p>
                <button
                  type="button"
                  onClick={() => setNewFolderModalOpen(true)}
                  className="mt-4 px-4 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 shadow-2xs"
                >
                  Create First Folder
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                {folders.map((fName) => {
                  const count = snippets.filter(
                    (s) => (s.folder || "").trim().toLowerCase() === fName.toLowerCase()
                  ).length;
                  return (
                    <div
                      key={fName}
                      onClick={() => {
                        setSelectedFolderFilter(fName);
                        setActiveSubTab("all");
                      }}
                      className="p-4 bg-white rounded-xl border border-slate-200 hover:border-blue-500 hover:shadow-md transition-all cursor-pointer group flex items-start justify-between"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 group-hover:bg-blue-600 group-hover:text-white transition-colors">
                          <FolderOpen className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900 group-hover:text-blue-600 transition-colors truncate max-w-[150px]">
                            {fName}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            {count} snippet{count !== 1 ? "s" : ""}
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
          <div className="border border-slate-200 rounded-xl bg-white shadow-2xs overflow-hidden">
            <div className="overflow-x-auto min-h-[360px]">
              <table className="w-full text-xs text-left">
                <thead className="bg-white border-b border-slate-200 text-slate-700 font-bold">
                  <tr>
                    {/* Checkbox column */}
                    <th className="w-10 px-4 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={allCurrentPageSelected}
                        onChange={toggleSelectAll}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
                      />
                    </th>

                    {/* Name */}
                    <th className="px-4 py-3 font-semibold text-slate-900">Name</th>

                    {/* Body */}
                    <th className="px-4 py-3 font-semibold text-slate-900">Body</th>

                    {/* Folder */}
                    <th className="px-4 py-3 font-semibold text-slate-900">Folder</th>

                    {/* Type with filter dropdown */}
                    <th className="px-4 py-3 font-semibold text-slate-900 relative">
                      <div className="flex items-center gap-1.5" ref={typeFilterRef}>
                        <span>Type</span>
                        <button
                          type="button"
                          onClick={() => setShowTypeFilterMenu(!showTypeFilterMenu)}
                          className={cn(
                            "p-0.5 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors",
                            typeFilter !== "all" && "text-blue-600"
                          )}
                          title="Filter by snippet type"
                        >
                          <Filter className="w-3 h-3" />
                        </button>

                        {showTypeFilterMenu && (
                          <div className="absolute left-4 top-full mt-1 w-32 bg-white rounded-lg shadow-xl border border-slate-200 z-50 py-1 text-xs">
                            {[
                              { key: "all", label: "All Types" },
                              { key: "text", label: "Text" },
                              { key: "email", label: "Email" }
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
                                  "w-full text-left px-3 py-1.5 hover:bg-slate-50 transition-colors",
                                  typeFilter === opt.key && "font-bold text-blue-600 bg-blue-50/50"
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
                    <th className="px-4 py-3 font-semibold text-slate-900">Date Updated</th>

                    {/* Actions Menu Header */}
                    <th className="w-12 px-4 py-3" />
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="text-center py-16 text-slate-400">
                        Loading snippets...
                      </td>
                    </tr>
                  ) : paginatedSnippets.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-20 text-center">
                        <p className="text-sm font-semibold text-slate-700">No snippets found</p>
                        <p className="text-xs text-slate-400 mt-1">
                          {search
                            ? "Try adjusting your search criteria"
                            : "Click '+ New Snippet' to create your first reusable template."}
                        </p>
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
                            "hover:bg-slate-50/70 transition-colors group",
                            isSelected && "bg-blue-50/40"
                          )}
                        >
                          {/* Row Checkbox */}
                          <td className="px-4 py-3.5 text-center">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectOne(s.id)}
                              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
                            />
                          </td>

                          {/* Name */}
                          <td className="px-4 py-3.5 font-medium text-slate-800 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSnippet(s);
                                if (isEmail) setEmailModalOpen(true);
                                else setTextModalOpen(true);
                              }}
                              className="hover:text-blue-600 hover:underline text-left cursor-pointer"
                            >
                              {s.name}
                            </button>
                          </td>

                          {/* Body */}
                          <td
                            className="px-4 py-3.5 text-slate-600 max-w-[340px] truncate"
                            title={bodyPreview}
                          >
                            {bodyPreview}
                          </td>

                          {/* Folder */}
                          <td className="px-4 py-3.5 text-slate-500 whitespace-nowrap">
                            {s.folder ? (
                              <span className="inline-flex items-center gap-1.5 text-slate-700">
                                <FolderIcon className="w-3 h-3 text-slate-400" />
                                {s.folder}
                              </span>
                            ) : (
                              ""
                            )}
                          </td>

                          {/* Type */}
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <span className="capitalize text-slate-700">
                              {isEmail ? "Email" : "Text"}
                            </span>
                          </td>

                          {/* Date Updated */}
                          <td className="px-4 py-3.5 text-slate-500 whitespace-nowrap">
                            {formatDate(s.updated_date || s.created_date)}
                          </td>

                          {/* Row Action Menu */}
                          <td className="px-4 py-3.5 text-right relative">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveMenuId(activeMenuId === s.id ? null : s.id);
                              }}
                              className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                              title="Snippet actions"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>

                            {/* Action Menu Dropdown */}
                            {activeMenuId === s.id && (
                              <div
                                onMouseLeave={() => setActiveMenuId(null)}
                                className="absolute right-4 top-8 w-36 bg-white rounded-xl shadow-xl border border-slate-200 z-50 py-1 text-xs text-left animate-in fade-in duration-75"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSnippet(s);
                                    if (isEmail) setEmailModalOpen(true);
                                    else setTextModalOpen(true);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                >
                                  <Edit className="w-3.5 h-3.5 text-slate-400" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMovingSnippetIds([s.id]);
                                    setMoveModalOpen(true);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                >
                                  <FolderInput className="w-3.5 h-3.5 text-slate-400" />
                                  Move to Folder
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleDuplicateSnippet(s);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                >
                                  <Copy className="w-3.5 h-3.5 text-slate-400" />
                                  Duplicate
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard.writeText(bodyPreview);
                                    toast.success("Snippet body copied");
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                >
                                  <Copy className="w-3.5 h-3.5 text-slate-400" />
                                  Copy Content
                                </button>
                                <div className="h-px bg-slate-100 my-1" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleDeleteSnippet(s.id, s.name);
                                    setActiveMenuId(null);
                                  }}
                                  className="w-full px-3 py-2 text-red-600 hover:bg-red-50 flex items-center gap-2 font-medium"
                                >
                                  <Trash2 className="w-3.5 h-3.5 text-red-500" />
                                  Delete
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
            <div className="flex items-center justify-end gap-5 px-6 py-3 border-t border-slate-200 text-xs text-slate-500 bg-white">
              {/* Rows per page */}
              <div className="flex items-center gap-2">
                <span>Rows per page</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="border border-slate-200 rounded px-1.5 py-0.5 bg-white text-slate-700 font-medium outline-none"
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
                  ? "0 of 0"
                  : `${(page - 1) * pageSize + 1} - ${Math.min(page * pageSize, totalItems)} of ${totalItems}`}
              </span>

              {/* Prev / Page / Next */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="px-2.5 py-1 border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors cursor-pointer"
                >
                  Previous
                </button>
                <span className="w-7 h-7 flex items-center justify-center border border-blue-600 rounded bg-blue-50 text-blue-600 font-bold">
                  {page}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages || totalItems === 0}
                  className="px-2.5 py-1 border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors cursor-pointer"
                >
                  Next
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