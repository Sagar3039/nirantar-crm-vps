import React, { useState, useEffect, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Plus, MoreVertical, Search, Settings2, SlidersHorizontal,
  ArrowUpDown, ArrowDown, Calendar, Check,
  User, Briefcase, Building2, Trash2,
  Edit2, Copy, CheckSquare, ListTodo, Download,
  RefreshCw, ChevronDown, X, RotateCcw
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@/components/ui/popover";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { db } from "@/lib/firebase";
import {
  collection, query, where, getDocs, doc,
  deleteDoc, updateDoc, addDoc
} from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
import EmptyTasksGraphic from "./EmptyTasksGraphic";
import TaskDrawer from "./TaskDrawer";
import ManageFieldsModal from "./ManageFieldsModal";
import AddListModal from "./AddListModal";

// Helper functions for Firestore
const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined && v !== null) q = query(q, where(k, "==", v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};

const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};

const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};

// Date utilities for "Due today", "Overdue", "Upcoming"
function getDayBounds(dateObj = new Date()) {
  const yr = dateObj.getFullYear();
  const mo = String(dateObj.getMonth() + 1).padStart(2, "0");
  const da = String(dateObj.getDate()).padStart(2, "0");
  return `${yr}-${mo}-${da}`;
}

export default function GHLTasksView({ accountId: propAccountId, contacts: propContacts }) {
  const { user } = useAuth();
  const routeParams = useParams();
  const navigate = useNavigate();
  const accountId = propAccountId || routeParams.accountId || null;

  // Primary data states
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [teamMembers, setTeamMembers] = useState([]);
  const [contactsList, setContactsList] = useState(propContacts || []);
  const [opportunitiesList, setOpportunitiesList] = useState([]);
  const [companiesList, setCompaniesList] = useState([]);

  // Active list tab: 'all' | 'due_today' | 'overdue' | 'upcoming' | customListId
  const [activeListTab, setActiveListTab] = useState("all");
  const [customLists, setCustomLists] = useState(() => {
    try {
      const saved = localStorage.getItem("ghl_task_custom_lists");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Filter toolbar states
  const [assigneeFilter, setAssigneeFilter] = useState("any"); // 'any' | 'unassigned' | 'me' | userId
  const [statusFilter, setStatusFilter] = useState("all"); // 'all' | 'pending' | 'completed'
  const [dueDateFilter, setDueDateFilter] = useState("any"); // 'any' | 'today' | 'tomorrow' | 'this_week' | 'next_week' | 'overdue'
  const [objectTypeFilter, setObjectTypeFilter] = useState("all"); // 'all' | 'contact' | 'opportunity' | 'company'
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOption, setSortOption] = useState("due_date_asc"); // 'due_date_asc' | 'due_date_desc' | 'title_asc' | 'title_desc' | 'newest' | 'oldest'

  // Selection & Bulk actions
  const [selectedTaskIds, setSelectedTaskIds] = useState([]);

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Column management
  const [visibleColumns, setVisibleColumns] = useState(() => {
    try {
      const saved = localStorage.getItem("ghl_task_visible_cols");
      return saved ? JSON.parse(saved) : ["status", "title", "description", "associated", "assignee", "due_date", "actions"];
    } catch {
      return ["status", "title", "description", "associated", "assignee", "due_date", "actions"];
    }
  });

  // Modals & Drawers
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [manageFieldsOpen, setManageFieldsOpen] = useState(false);
  const [addListOpen, setAddListOpen] = useState(false);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);

  const saveVisibleColumns = (cols) => {
    setVisibleColumns(cols);
    try {
      localStorage.setItem("ghl_task_visible_cols", JSON.stringify(cols));
    } catch (e) {
      console.warn(e);
    }
  };

  const saveCustomLists = (lists) => {
    setCustomLists(lists);
    try {
      localStorage.setItem("ghl_task_custom_lists", JSON.stringify(lists));
    } catch (e) {
      console.warn(e);
    }
  };

  // 1. Fetch auxiliary data (Team, Contacts, Opportunities, Companies)
  useEffect(() => {
    let isMounted = true;

    async function loadAuxData() {
      // Team members
      try {
        const usersSnap = await getDocs(collection(db, "Users")).catch(() => ({ docs: [] }));
        const list = (usersSnap.docs || []).map(d => ({ id: d.id, ...d.data() }));
        if (user && !list.some(u => u.id === user.id || u.uid === user.id)) {
          list.unshift({
            id: user.id || "me",
            name: user.name || user.email?.split("@")[0] || "You",
            email: user.email || "",
            role: user.role || "Owner"
          });
        }
        if (isMounted) setTeamMembers(list);
      } catch {
        if (isMounted && user) {
          setTeamMembers([{
            id: user.id || "me",
            name: user.name || "You",
            email: user.email || ""
          }]);
        }
      }

      // Contacts
      if (!propContacts || propContacts.length === 0) {
        try {
          const res = accountId
            ? await _getDocs("Contact", { sub_account_id: accountId })
            : await listScoped("Contact");
          if (isMounted) setContactsList(res || []);
        } catch (e) {
          console.warn("Could not load contacts for tasks:", e);
        }
      }

      // Opportunities
      try {
        const res = accountId
          ? await _getDocs("Opportunity", { sub_account_id: accountId })
          : await listScoped("Opportunity");
        if (isMounted) setOpportunitiesList(res || []);
      } catch (e) {
        console.warn("Could not load opportunities for tasks:", e);
      }

      // Companies
      try {
        const res = accountId
          ? await _getDocs("Company", { sub_account_id: accountId })
          : await listScoped("Company");
        if (isMounted) setCompaniesList(res || []);
      } catch (e) {
        console.warn("Could not load companies for tasks:", e);
      }
    }

    loadAuxData();
    return () => { isMounted = false; };
  }, [accountId, propContacts, user]);

  // 2. Fetch Tasks (from Activity with type: 'task' and Task collections)
  const loadTasks = async () => {
    setLoading(true);
    try {
      let activities = [];
      let directTasks = [];

      if (accountId) {
        activities = await _getDocs("Activity", { sub_account_id: accountId, type: "task" }).catch(() => []);
        directTasks = await _getDocs("Task", { sub_account_id: accountId }).catch(() => []);
      } else {
        const allActs = await listScoped("Activity").catch(() => []);
        activities = (allActs || []).filter(a => a.type === "task");
        directTasks = await listScoped("Task").catch(() => []);
      }

      // Combine and deduplicate
      const map = new Map();
      activities.forEach(item => {
        map.set(item.id, {
          ...item,
          collectionSource: "Activity",
          completed: item.status === "completed" || item.completed === true,
          status: item.status || (item.completed ? "completed" : "pending")
        });
      });

      directTasks.forEach(item => {
        if (!map.has(item.id)) {
          map.set(item.id, {
            ...item,
            collectionSource: "Task",
            completed: item.status === "completed" || item.completed === true,
            status: item.status || (item.completed ? "completed" : "pending")
          });
        }
      });

      setTasks(Array.from(map.values()));
    } catch (err) {
      console.error("Error loading tasks:", err);
      toast.error("Failed to load tasks");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTasks();
  }, [accountId]);

  // 3. Filtering & Sorting Logic
  const todayStr = useMemo(() => getDayBounds(new Date()), []);
  const tomorrowStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return getDayBounds(d);
  }, []);

  const filteredTasks = useMemo(() => {
    return tasks.filter(task => {
      const isCompleted = task.status === "completed" || task.completed === true;
      const dueDate = task.due_date || "";

      // List Tab filters
      if (activeListTab === "due_today") {
        if (dueDate !== todayStr) return false;
      } else if (activeListTab === "overdue") {
        if (!dueDate || dueDate >= todayStr || isCompleted) return false;
      } else if (activeListTab === "upcoming") {
        if (!dueDate || dueDate <= todayStr || isCompleted) return false;
      } else if (activeListTab.startsWith("custom_")) {
        const custom = customLists.find(l => l.id === activeListTab);
        if (custom) {
          if (custom.status === "pending" && isCompleted) return false;
          if (custom.status === "completed" && !isCompleted) return false;
          if (custom.dueDate === "today" && dueDate !== todayStr) return false;
          if (custom.dueDate === "overdue" && (!dueDate || dueDate >= todayStr || isCompleted)) return false;
          if (custom.dueDate === "upcoming" && (!dueDate || dueDate <= todayStr || isCompleted)) return false;
        }
      }

      // Assignee Filter
      if (assigneeFilter !== "any") {
        if (assigneeFilter === "unassigned") {
          if (task.assignee_id) return false;
        } else if (assigneeFilter === "me") {
          const myId = user?.id || "me";
          if (task.assignee_id !== myId && task.assignee_name !== user?.name) return false;
        } else {
          if (task.assignee_id !== assigneeFilter) return false;
        }
      }

      // Status Filter
      if (statusFilter === "pending" && isCompleted) return false;
      if (statusFilter === "completed" && !isCompleted) return false;

      // Due Date Filter
      if (dueDateFilter === "today") {
        if (dueDate !== todayStr) return false;
      } else if (dueDateFilter === "tomorrow") {
        if (dueDate !== tomorrowStr) return false;
      } else if (dueDateFilter === "overdue") {
        if (!dueDate || dueDate >= todayStr || isCompleted) return false;
      } else if (dueDateFilter === "this_week") {
        const start = new Date();
        const end = new Date();
        end.setDate(end.getDate() + 7);
        const taskDate = dueDate ? new Date(dueDate) : null;
        if (!taskDate || taskDate < start || taskDate > end) return false;
      } else if (dueDateFilter === "next_week") {
        const start = new Date();
        start.setDate(start.getDate() + 7);
        const end = new Date();
        end.setDate(end.getDate() + 14);
        const taskDate = dueDate ? new Date(dueDate) : null;
        if (!taskDate || taskDate < start || taskDate > end) return false;
      }

      // Object type filter
      if (objectTypeFilter !== "all") {
        const hasMatch = (task.associated_objects || []).some(o => o.type === objectTypeFilter) ||
          (objectTypeFilter === "contact" && !!task.contact_id) ||
          (objectTypeFilter === "opportunity" && !!task.opportunity_id) ||
          (objectTypeFilter === "company" && !!task.company_id);
        if (!hasMatch) return false;
      }

      // Search query filter (matches title, description, or associated contact)
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const titleMatch = (task.title || "").toLowerCase().includes(q);
        const descMatch = (task.description || "").toLowerCase().includes(q);
        const contactMatch = (task.contact_name || "").toLowerCase().includes(q);
        const assigneeMatch = (task.assignee_name || "").toLowerCase().includes(q);
        if (!titleMatch && !descMatch && !contactMatch && !assigneeMatch) return false;
      }

      return true;
    }).sort((a, b) => {
      // Sort logic
      if (sortOption === "due_date_asc") {
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return a.due_date.localeCompare(b.due_date) || (a.due_time || "").localeCompare(b.due_time || "");
      }
      if (sortOption === "due_date_desc") {
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return b.due_date.localeCompare(a.due_date) || (b.due_time || "").localeCompare(a.due_time || "");
      }
      if (sortOption === "title_asc") {
        return (a.title || "").localeCompare(b.title || "");
      }
      if (sortOption === "title_desc") {
        return (b.title || "").localeCompare(a.title || "");
      }
      if (sortOption === "newest") {
        return new Date(b.created_date || b.created_at || 0) - new Date(a.created_date || a.created_at || 0);
      }
      if (sortOption === "oldest") {
        return new Date(a.created_date || a.created_at || 0) - new Date(b.created_date || b.created_at || 0);
      }
      return 0;
    });
  }, [tasks, activeListTab, customLists, assigneeFilter, statusFilter, dueDateFilter, objectTypeFilter, searchQuery, sortOption, todayStr, tomorrowStr, user]);

  // Paginated tasks
  const totalTasks = filteredTasks.length;
  const totalPages = Math.max(1, Math.ceil(totalTasks / pageSize));
  const paginatedTasks = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredTasks.slice(start, start + pageSize);
  }, [filteredTasks, currentPage, pageSize]);

  // Handle single task toggle
  const handleToggleTask = async (task, e) => {
    if (e) e.stopPropagation();
    const newCompleted = !(task.status === "completed" || task.completed === true);
    const newStatus = newCompleted ? "completed" : "pending";

    // Optimistic UI update
    setTasks(prev => prev.map(t => t.id === task.id ? { ...t, status: newStatus, completed: newCompleted } : t));

    try {
      const payload = {
        status: newStatus,
        completed: newCompleted,
        completed_at: newCompleted ? new Date().toISOString() : null,
        updated_at: new Date().toISOString()
      };
      const coll = task.collectionSource || "Activity";
      await _updateDoc(coll, task.id, payload);
      toast.success(newCompleted ? "Task marked completed" : "Task marked pending");
    } catch (err) {
      console.error(err);
      toast.error("Failed to update task status");
      loadTasks();
    }
  };

  // Handle delete task
  const handleDeleteTask = async (taskId, collSource, e) => {
    if (e) e.stopPropagation();
    if (!confirm("Are you sure you want to delete this task?")) return;

    setTasks(prev => prev.filter(t => t.id !== taskId));
    setSelectedTaskIds(prev => prev.filter(id => id !== taskId));

    try {
      const coll = collSource || "Activity";
      await _deleteDoc(coll, taskId);
      toast.success("Task deleted");
    } catch (err) {
      console.error(err);
      toast.error("Failed to delete task");
      loadTasks();
    }
  };

  // Handle duplicate task
  const handleDuplicateTask = async (task, e) => {
    if (e) e.stopPropagation();
    try {
      const copyData = {
        ...task,
        title: `(Copy) ${task.title}`,
        status: "pending",
        completed: false,
        created_date: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      delete copyData.id;
      delete copyData.collectionSource;

      const created = await _addDoc("Activity", copyData);
      setTasks(prev => [{ ...copyData, id: created.id, collectionSource: "Activity" }, ...prev]);
      toast.success("Task duplicated");
    } catch (err) {
      console.error(err);
      toast.error("Failed to duplicate task");
    }
  };

  // Save task from TaskDrawer
  const handleSaveTask = async (taskData, editingId, _andAddAnother) => {
    const nowIso = new Date().toISOString();
    const finalData = {
      ...taskData,
      type: "task",
      sub_account_id: accountId || null,
      updated_at: nowIso
    };

    if (editingId) {
      // Update existing
      const existing = tasks.find(t => t.id === editingId);
      const coll = existing?.collectionSource || "Activity";
      await _updateDoc(coll, editingId, finalData);
      setTasks(prev => prev.map(t => t.id === editingId ? { ...t, ...finalData } : t));
      toast.success("Task updated");
    } else {
      // Create new
      finalData.created_date = nowIso;
      finalData.created_at = nowIso;
      finalData.status = "pending";
      finalData.completed = false;

      const created = await _addDoc("Activity", finalData);
      setTasks(prev => [{ ...finalData, id: created.id, collectionSource: "Activity" }, ...prev]);
      toast.success("Task created");
    }
  };

  // Bulk actions
  const handleSelectAll = (checked) => {
    if (checked) {
      setSelectedTaskIds(paginatedTasks.map(t => t.id));
    } else {
      setSelectedTaskIds([]);
    }
  };

  const handleToggleSelectRow = (taskId) => {
    setSelectedTaskIds(prev =>
      prev.includes(taskId) ? prev.filter(id => id !== taskId) : [...prev, taskId]
    );
  };

  const handleBulkStatus = async (targetStatus) => {
    const isCompleted = targetStatus === "completed";
    setTasks(prev => prev.map(t => selectedTaskIds.includes(t.id) ? { ...t, status: targetStatus, completed: isCompleted } : t));
    
    try {
      await Promise.all(
        selectedTaskIds.map(id => {
          const t = tasks.find(item => item.id === id);
          const coll = t?.collectionSource || "Activity";
          return _updateDoc(coll, id, {
            status: targetStatus,
            completed: isCompleted,
            updated_at: new Date().toISOString()
          });
        })
      );
      toast.success(`Marked ${selectedTaskIds.length} tasks as ${targetStatus}`);
      setSelectedTaskIds([]);
    } catch {
      toast.error("Bulk update failed");
      loadTasks();
    }
  };

  const handleBulkDelete = async () => {
    if (!confirm(`Delete ${selectedTaskIds.length} selected tasks?`)) return;
    const toDelete = [...selectedTaskIds];
    setTasks(prev => prev.filter(t => !toDelete.includes(t.id)));
    setSelectedTaskIds([]);

    try {
      await Promise.all(
        toDelete.map(id => {
          const t = tasks.find(item => item.id === id);
          const coll = t?.collectionSource || "Activity";
          return _deleteDoc(coll, id);
        })
      );
      toast.success("Tasks deleted");
    } catch {
      toast.error("Bulk delete failed");
      loadTasks();
    }
  };

  // Export to CSV
  const handleExportCsv = () => {
    if (tasks.length === 0) return toast.info("No tasks to export");
    const headers = ["Title", "Status", "Due Date", "Due Time", "Assignee", "Associated Objects", "Description"];
    const rows = tasks.map(t => [
      `"${(t.title || "").replace(/"/g, '""')}"`,
      `"${t.status || "pending"}"`,
      `"${t.due_date || ""}"`,
      `"${t.due_time || ""}"`,
      `"${(t.assignee_name || "Unassigned").replace(/"/g, '""')}"`,
      `"${((t.associated_objects || []).map(o => o.name).join("; ") || t.contact_name || "").replace(/"/g, '""')}"`,
      `"${(t.description || "").replace(/"/g, '""')}"`
    ]);

    const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `tasks_export_${todayStr}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success("Tasks exported to CSV");
  };

  // Open Edit Task Drawer
  const openEditDrawer = (task) => {
    setEditingTask(task);
    setDrawerOpen(true);
  };

  // Open New Task Drawer
  const openNewTaskDrawer = () => {
    setEditingTask(null);
    setDrawerOpen(true);
  };

  const isAllPageSelected = paginatedTasks.length > 0 && paginatedTasks.every(t => selectedTaskIds.includes(t.id));

  // Determine active sort label
  const sortLabel = useMemo(() => {
    if (sortOption === "due_date_asc") return "Sort (Due Date)";
    if (sortOption === "due_date_desc") return "Sort (Due Date desc)";
    if (sortOption === "title_asc") return "Sort (Title A-Z)";
    if (sortOption === "title_desc") return "Sort (Title Z-A)";
    if (sortOption === "newest") return "Sort (Newest)";
    if (sortOption === "oldest") return "Sort (Oldest)";
    return "Sort (1)";
  }, [sortOption]);

  // Active filter count for Filters button
  const activeExtraFiltersCount = (objectTypeFilter !== "all" ? 1 : 0);

  return (
    <div className="flex flex-col h-full w-full bg-white text-slate-800">
      
      {/* 1. Header Row */}
      <div className="flex items-center justify-between px-6 py-4 flex-shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Tasks</h1>
          <span className="bg-blue-50 text-[#188bf6] border border-blue-100 font-semibold text-xs px-2.5 py-0.5 rounded-full">
            {filteredTasks.length} {filteredTasks.length === 1 ? "Task" : "Tasks"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={openNewTaskDrawer}
            className="h-9 px-4 bg-[#188bf6] hover:bg-blue-600 text-white font-medium rounded-md shadow-xs flex items-center gap-1.5 text-xs"
          >
            <Plus className="w-4 h-4" />
            <span>Add Task</span>
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="w-9 h-9 border border-slate-200 rounded-md flex items-center justify-center text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44 bg-white p-1">
              <DropdownMenuItem onClick={handleExportCsv} className="flex items-center gap-2 text-xs py-2 cursor-pointer">
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>Export to CSV</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={loadTasks} className="flex items-center gap-2 text-xs py-2 cursor-pointer">
                <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                <span>Refresh tasks</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* 2. List Tabs Sub-navigation */}
      <div className="flex items-center gap-1 px-6 border-b border-slate-200 overflow-x-auto select-none">
        <button
          onClick={() => { setActiveListTab("all"); setCurrentPage(1); }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all whitespace-nowrap",
            activeListTab === "all"
              ? "border-[#188bf6] text-[#188bf6]"
              : "border-transparent text-slate-600 hover:text-slate-900"
          )}
        >
          <ListTodo className="w-3.5 h-3.5" />
          <span>All</span>
        </button>

        <button
          onClick={() => { setActiveListTab("due_today"); setCurrentPage(1); }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all whitespace-nowrap",
            activeListTab === "due_today"
              ? "border-[#188bf6] text-[#188bf6]"
              : "border-transparent text-slate-600 hover:text-slate-900"
          )}
        >
          <ListTodo className="w-3.5 h-3.5" />
          <span>Due today</span>
        </button>

        <button
          onClick={() => { setActiveListTab("overdue"); setCurrentPage(1); }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all whitespace-nowrap",
            activeListTab === "overdue"
              ? "border-[#188bf6] text-[#188bf6]"
              : "border-transparent text-slate-600 hover:text-slate-900"
          )}
        >
          <ListTodo className="w-3.5 h-3.5" />
          <span>Overdue</span>
        </button>

        <button
          onClick={() => { setActiveListTab("upcoming"); setCurrentPage(1); }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all whitespace-nowrap",
            activeListTab === "upcoming"
              ? "border-[#188bf6] text-[#188bf6]"
              : "border-transparent text-slate-600 hover:text-slate-900"
          )}
        >
          <ListTodo className="w-3.5 h-3.5" />
          <span>Upcoming</span>
        </button>

        {/* Custom Lists */}
        {customLists.map(l => (
          <div
            key={l.id}
            className={cn(
              "flex items-center gap-1 px-3 py-2 text-xs font-semibold border-b-2 transition-all whitespace-nowrap group",
              activeListTab === l.id
                ? "border-[#188bf6] text-[#188bf6]"
                : "border-transparent text-slate-600 hover:text-slate-900"
            )}
          >
            <button
              onClick={() => { setActiveListTab(l.id); setCurrentPage(1); }}
              className="flex items-center gap-1.5"
            >
              <ListTodo className="w-3.5 h-3.5" />
              <span>{l.name}</span>
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                saveCustomLists(customLists.filter(x => x.id !== l.id));
                if (activeListTab === l.id) setActiveListTab("all");
              }}
              className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-red-500 rounded ml-1"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        ))}

        <button
          onClick={() => setAddListOpen(true)}
          className="flex items-center gap-1 px-3 py-2 text-xs font-semibold text-slate-500 hover:text-[#188bf6] border-b-2 border-transparent transition-all whitespace-nowrap ml-1"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>List</span>
        </button>
      </div>

      {/* 3. Filter Toolbar Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 border-b border-slate-200 bg-white">
        
        {/* Left Side: Filter Pill Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          
          {/* Assignee Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="h-8 px-3 border border-slate-200 rounded-md text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 flex items-center gap-1.5 shadow-2xs transition-colors"
              >
                <User className="w-3.5 h-3.5 text-slate-500" />
                <span>
                  {assigneeFilter === "any"
                    ? "Assignee: Any"
                    : assigneeFilter === "unassigned"
                    ? "Assignee: Unassigned"
                    : assigneeFilter === "me"
                    ? "Assignee: Me"
                    : `Assignee: ${teamMembers.find(m => m.id === assigneeFilter)?.name || "User"}`}
                </span>
                <ChevronDown className="w-3 h-3 text-slate-400 ml-0.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48 bg-white p-1">
              <DropdownMenuItem onClick={() => setAssigneeFilter("any")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Any</span>
                {assigneeFilter === "any" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setAssigneeFilter("unassigned")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Unassigned</span>
                {assigneeFilter === "unassigned" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setAssigneeFilter("me")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Assigned to me</span>
                {assigneeFilter === "me" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[10px] uppercase text-slate-400 font-semibold px-2 py-1">
                Team Members
              </DropdownMenuLabel>
              {teamMembers.map(m => (
                <DropdownMenuItem
                  key={m.id}
                  onClick={() => setAssigneeFilter(m.id)}
                  className="text-xs py-1.5 cursor-pointer flex justify-between"
                >
                  <span className="truncate">{m.name || m.email}</span>
                  {assigneeFilter === m.id && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Status Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="h-8 px-3 border border-slate-200 rounded-md text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 flex items-center gap-1.5 shadow-2xs transition-colors"
              >
                <Check className="w-3.5 h-3.5 text-slate-500" />
                <span>
                  {statusFilter === "all" ? "Status: All" : statusFilter === "pending" ? "Status: Incomplete" : "Status: Completed"}
                </span>
                <ChevronDown className="w-3 h-3 text-slate-400 ml-0.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-40 bg-white p-1">
              <DropdownMenuItem onClick={() => setStatusFilter("all")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>All</span>
                {statusFilter === "all" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setStatusFilter("pending")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Incomplete</span>
                {statusFilter === "pending" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setStatusFilter("completed")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Completed</span>
                {statusFilter === "completed" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Due Date Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="h-8 px-3 border border-slate-200 rounded-md text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 flex items-center gap-1.5 shadow-2xs transition-colors"
              >
                <Calendar className="w-3.5 h-3.5 text-slate-500" />
                <span>
                  {dueDateFilter === "any"
                    ? "Due Date: Any"
                    : dueDateFilter === "today"
                    ? "Due Date: Today"
                    : dueDateFilter === "tomorrow"
                    ? "Due Date: Tomorrow"
                    : dueDateFilter === "this_week"
                    ? "Due Date: This Week"
                    : dueDateFilter === "next_week"
                    ? "Due Date: Next Week"
                    : "Due Date: Overdue"}
                </span>
                <ChevronDown className="w-3 h-3 text-slate-400 ml-0.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-44 bg-white p-1">
              <DropdownMenuItem onClick={() => setDueDateFilter("any")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Any date</span>
                {dueDateFilter === "any" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("today")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Today</span>
                {dueDateFilter === "today" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("tomorrow")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Tomorrow</span>
                {dueDateFilter === "tomorrow" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("this_week")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>This Week</span>
                {dueDateFilter === "this_week" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("next_week")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Next Week</span>
                {dueDateFilter === "next_week" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("overdue")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Overdue</span>
                {dueDateFilter === "overdue" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* More Filters Popover */}
          <Popover open={filterPopoverOpen} onOpenChange={setFilterPopoverOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  "h-8 px-3 border rounded-md text-xs font-medium flex items-center gap-1.5 shadow-2xs transition-colors",
                  activeExtraFiltersCount > 0
                    ? "border-[#188bf6] text-[#188bf6] bg-blue-50/50"
                    : "border-slate-200 text-slate-700 bg-white hover:bg-slate-50"
                )}
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                <span>Filters {activeExtraFiltersCount > 0 ? `(${activeExtraFiltersCount})` : ""}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 p-3 bg-white space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-xs font-bold text-slate-800">Advanced Filters</span>
                {activeExtraFiltersCount > 0 && (
                  <button
                    onClick={() => {
                      setObjectTypeFilter("all");
                      setFilterPopoverOpen(false);
                    }}
                    className="text-[11px] text-[#188bf6] hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-600 uppercase">Associated Object</label>
                <select
                  value={objectTypeFilter}
                  onChange={e => setObjectTypeFilter(e.target.value)}
                  className="w-full h-8 border border-slate-200 rounded px-2 text-xs bg-white outline-none focus:border-[#188bf6]"
                >
                  <option value="all">All Objects</option>
                  <option value="contact">Contacts Only</option>
                  <option value="opportunity">Opportunities Only</option>
                  <option value="company">Companies Only</option>
                </select>
              </div>
            </PopoverContent>
          </Popover>

          {/* Sort Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="h-8 px-3 border border-slate-200 rounded-md text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 flex items-center gap-1.5 shadow-2xs transition-colors"
              >
                <ArrowUpDown className="w-3.5 h-3.5 text-[#188bf6]" />
                <span className="text-[#188bf6] font-semibold">{sortLabel}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48 bg-white p-1">
              <DropdownMenuItem onClick={() => setSortOption("due_date_asc")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Due Date (Earliest)</span>
                {sortOption === "due_date_asc" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("due_date_desc")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Due Date (Latest)</span>
                {sortOption === "due_date_desc" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("title_asc")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Title (A - Z)</span>
                {sortOption === "title_asc" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("title_desc")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Title (Z - A)</span>
                {sortOption === "title_desc" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("newest")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Newest Created</span>
                {sortOption === "newest" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("oldest")} className="text-xs py-1.5 cursor-pointer flex justify-between">
                <span>Oldest Created</span>
                {sortOption === "oldest" && <Check className="w-3.5 h-3.5 text-[#188bf6]" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

        </div>

        {/* Right Side: Search & Manage Fields */}
        <div className="flex items-center gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <Input
              type="text"
              placeholder="Search for task title"
              value={searchQuery}
              onChange={e => { setSearchQuery(e.target.value); setCurrentPage(1); }}
              className="h-8 pl-8 pr-7 text-xs w-60 border-slate-200 bg-white placeholder:text-slate-400 focus-visible:ring-1 focus-visible:ring-[#188bf6]"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setManageFieldsOpen(true)}
            className="h-8 px-2.5 border border-slate-200 rounded-md text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 flex items-center gap-1.5 shadow-2xs transition-colors"
          >
            <Settings2 className="w-3.5 h-3.5 text-slate-500" />
            <span>Manage fields</span>
          </button>
        </div>

      </div>

      {/* Floating Bulk Action Bar when rows are selected */}
      {selectedTaskIds.length > 0 && (
        <div className="mx-6 my-2 p-2.5 bg-blue-50 border border-blue-200 rounded-lg flex items-center justify-between text-xs animate-in fade-in duration-150">
          <div className="flex items-center gap-3">
            <span className="font-bold text-[#188bf6]">
              {selectedTaskIds.length} task{selectedTaskIds.length > 1 ? "s" : ""} selected
            </span>
            <div className="h-4 w-[1px] bg-blue-200" />
            <button
              onClick={() => handleBulkStatus("completed")}
              className="px-2.5 py-1 bg-white border border-blue-200 text-slate-700 hover:text-blue-600 rounded font-semibold transition-colors"
            >
              Mark Completed
            </button>
            <button
              onClick={() => handleBulkStatus("pending")}
              className="px-2.5 py-1 bg-white border border-blue-200 text-slate-700 hover:text-blue-600 rounded font-semibold transition-colors"
            >
              Mark Incomplete
            </button>
            <button
              onClick={handleBulkDelete}
              className="px-2.5 py-1 bg-white border border-red-200 text-red-600 hover:bg-red-50 rounded font-semibold transition-colors"
            >
              Delete
            </button>
          </div>
          <button
            onClick={() => setSelectedTaskIds([])}
            className="text-slate-500 hover:text-slate-800 text-xs font-medium"
          >
            Deselect all
          </button>
        </div>
      )}

      {/* 4. Table Body / Empty State Container */}
      <div className="flex-1 overflow-auto flex flex-col justify-between">
        
        {loading ? (
          <div className="flex flex-col items-center justify-center py-28 text-slate-400 gap-2">
            <div className="w-8 h-8 border-3 border-blue-100 border-t-[#188bf6] rounded-full animate-spin" />
            <p className="text-xs font-medium">Loading tasks...</p>
          </div>
        ) : filteredTasks.length === 0 ? (
          
          /* Empty State Exact to Image 1 */
          <div className="flex-1 flex flex-col items-center justify-center py-20 px-4 text-center">
            <EmptyTasksGraphic className="w-72 h-52 mb-3" />
            <h2 className="text-base font-bold text-slate-800 tracking-tight">
              No Tasks yet
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              No Tasks in sight! Ready to create a fresh one?
            </p>
            <Button
              onClick={openNewTaskDrawer}
              className="mt-4 h-9 px-4 bg-[#188bf6] hover:bg-blue-600 text-white font-medium text-xs rounded-md shadow-xs flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Task</span>
            </Button>
          </div>

        ) : (
          
          /* Tasks Table */
          <div className="w-full overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider select-none">
                  {/* Select All Checkbox */}
                  <th className="w-10 px-4 py-3 text-center">
                    <Checkbox
                      checked={isAllPageSelected}
                      onCheckedChange={handleSelectAll}
                      className="data-[state=checked]:bg-[#188bf6]"
                    />
                  </th>

                  {visibleColumns.includes("status") && (
                    <th className="w-16 px-3 py-3">Status</th>
                  )}

                  {visibleColumns.includes("title") && (
                    <th
                      className="px-4 py-3 cursor-pointer hover:text-slate-800 transition-colors"
                      onClick={() => setSortOption(sortOption === "title_asc" ? "title_desc" : "title_asc")}
                    >
                      <div className="flex items-center gap-1">
                        <span>Title</span>
                        <ArrowUpDown className="w-3 h-3 text-slate-400" />
                      </div>
                    </th>
                  )}

                  {visibleColumns.includes("description") && (
                    <th className="px-4 py-3 min-w-[180px]">Description</th>
                  )}

                  {visibleColumns.includes("associated") && (
                    <th className="px-4 py-3 min-w-[160px]">Associated Contacts</th>
                  )}

                  {visibleColumns.includes("assignee") && (
                    <th className="px-4 py-3 min-w-[140px]">Assignee</th>
                  )}

                  {visibleColumns.includes("due_date") && (
                    <th
                      className="px-4 py-3 cursor-pointer hover:text-slate-800 transition-colors min-w-[150px]"
                      onClick={() => setSortOption(sortOption === "due_date_asc" ? "due_date_desc" : "due_date_asc")}
                    >
                      <div className="flex items-center gap-1">
                        <span>Due Date ( EDT )</span>
                        <ArrowDown className="w-3 h-3 text-[#188bf6]" />
                      </div>
                    </th>
                  )}

                  {visibleColumns.includes("actions") && (
                    <th className="w-20 px-4 py-3 text-right">Actions</th>
                  )}
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100 bg-white">
                {paginatedTasks.map(task => {
                  const isCompleted = task.status === "completed" || task.completed === true;
                  const isSelected = selectedTaskIds.includes(task.id);
                  const isOverdue = task.due_date && task.due_date < todayStr && !isCompleted;
                  const isDueToday = task.due_date && task.due_date === todayStr && !isCompleted;

                  // Associated primary contact or objects
                  const objects = task.associated_objects || [];
                  const primaryContact = objects.find(o => o.type === "contact") ||
                    (task.contact_name ? { type: "contact", id: task.contact_id, name: task.contact_name } : null);

                  return (
                    <tr
                      key={task.id}
                      onClick={() => openEditDrawer(task)}
                      className={cn(
                        "hover:bg-slate-50/80 transition-colors cursor-pointer group",
                        isSelected && "bg-blue-50/30"
                      )}
                    >
                      {/* Checkbox */}
                      <td className="w-10 px-4 py-3 text-center" onClick={e => e.stopPropagation()}>
                        <Checkbox
                          checked={isSelected}
                          onCheckedChange={() => handleToggleSelectRow(task.id)}
                          className="data-[state=checked]:bg-[#188bf6]"
                        />
                      </td>

                      {/* Status Column */}
                      {visibleColumns.includes("status") && (
                        <td className="w-16 px-3 py-3" onClick={e => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => handleToggleTask(task, e)}
                            className={cn(
                              "w-5 h-5 rounded-full border flex items-center justify-center transition-all",
                              isCompleted
                                ? "bg-emerald-500 border-emerald-500 text-white"
                                : "border-slate-300 hover:border-slate-400 bg-white"
                            )}
                            title={isCompleted ? "Mark incomplete" : "Mark complete"}
                          >
                            {isCompleted && <Check className="w-3 h-3 stroke-[3]" />}
                          </button>
                        </td>
                      )}

                      {/* Title Column */}
                      {visibleColumns.includes("title") && (
                        <td className="px-4 py-3 font-semibold text-slate-800 max-w-[280px]">
                          <div className="flex items-center gap-1.5">
                            <span className={cn("truncate", isCompleted && "line-through text-slate-400")}>
                              {task.title}
                            </span>
                            {task.is_recurring && (
                              <RotateCcw className="w-3 h-3 text-slate-400 shrink-0" title="Recurring task" />
                            )}
                          </div>
                        </td>
                      )}

                      {/* Description Column */}
                      {visibleColumns.includes("description") && (
                        <td className="px-4 py-3 text-slate-500 max-w-[240px]">
                          <span className="truncate block">
                            {task.description ? task.description.replace(/<[^>]*>?/gm, "") : "-"}
                          </span>
                        </td>
                      )}

                      {/* Associated Contacts Column */}
                      {visibleColumns.includes("associated") && (
                        <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                          {objects.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {objects.map((obj, i) => (
                                <span
                                  key={i}
                                  onClick={() => {
                                    if (obj.type === "contact" && obj.id && accountId) {
                                      navigate(`/account/${accountId}/contacts`);
                                    }
                                  }}
                                  className={cn(
                                    "inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border",
                                    obj.type === "contact" ? "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 cursor-pointer" :
                                    obj.type === "opportunity" ? "bg-emerald-50 text-emerald-700 border-emerald-200" :
                                    "bg-purple-50 text-purple-700 border-purple-200"
                                  )}
                                >
                                  {obj.type === "contact" && <User className="w-3 h-3" />}
                                  {obj.type === "opportunity" && <Briefcase className="w-3 h-3" />}
                                  {obj.type === "company" && <Building2 className="w-3 h-3" />}
                                  <span className="truncate max-w-[120px]">{obj.name}</span>
                                </span>
                              ))}
                            </div>
                          ) : primaryContact ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-200">
                              <User className="w-3 h-3" />
                              <span className="truncate max-w-[120px]">{primaryContact.name}</span>
                            </span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>
                      )}

                      {/* Assignee Column */}
                      {visibleColumns.includes("assignee") && (
                        <td className="px-4 py-3 text-slate-700">
                          {task.assignee_name && task.assignee_name !== "Unassigned" ? (
                            <div className="flex items-center gap-1.5">
                              <div className="w-5 h-5 rounded-full bg-blue-50 border border-blue-200 text-[#188bf6] text-[10px] font-bold flex items-center justify-center shrink-0">
                                {task.assignee_name[0].toUpperCase()}
                              </div>
                              <span className="truncate max-w-[120px] font-medium text-slate-800">
                                {task.assignee_name}
                              </span>
                            </div>
                          ) : (
                            <span className="text-slate-400 italic">Unassigned</span>
                          )}
                        </td>
                      )}

                      {/* Due Date Column */}
                      {visibleColumns.includes("due_date") && (
                        <td className="px-4 py-3 text-slate-700">
                          {task.due_date ? (
                            <div className="flex flex-col">
                              <span className={cn(
                                "font-medium",
                                isOverdue && "text-red-600 font-bold",
                                isDueToday && "text-amber-600 font-bold"
                              )}>
                                {task.due_date} {task.due_time ? `• ${task.due_time}` : ""}
                              </span>
                              {isOverdue && (
                                <span className="text-[10px] text-red-500 font-semibold">Overdue</span>
                              )}
                              {isDueToday && (
                                <span className="text-[10px] text-amber-500 font-semibold">Due today</span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>
                      )}

                      {/* Actions Column */}
                      {visibleColumns.includes("actions") && (
                        <td className="w-20 px-4 py-3 text-right" onClick={e => e.stopPropagation()}>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700"
                              >
                                <MoreVertical className="w-3.5 h-3.5" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-36 bg-white p-1">
                              <DropdownMenuItem
                                onClick={() => openEditDrawer(task)}
                                className="text-xs py-1.5 cursor-pointer flex items-center gap-2"
                              >
                                <Edit2 className="w-3.5 h-3.5 text-slate-500" />
                                <span>Edit</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={(e) => handleToggleTask(task, e)}
                                className="text-xs py-1.5 cursor-pointer flex items-center gap-2"
                              >
                                <CheckSquare className="w-3.5 h-3.5 text-slate-500" />
                                <span>{isCompleted ? "Mark pending" : "Mark complete"}</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={(e) => handleDuplicateTask(task, e)}
                                className="text-xs py-1.5 cursor-pointer flex items-center gap-2"
                              >
                                <Copy className="w-3.5 h-3.5 text-slate-500" />
                                <span>Duplicate</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator className="my-1" />
                              <DropdownMenuItem
                                onClick={(e) => handleDeleteTask(task.id, task.collectionSource, e)}
                                className="text-xs py-1.5 cursor-pointer text-red-600 hover:bg-red-50 flex items-center gap-2"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

      </div>

      {/* 5. Pagination & Footer Exactly like Image 1 */}
      <div className="flex items-center justify-between px-6 py-3 border-t border-slate-200 bg-white text-xs text-slate-600 flex-shrink-0 select-none">
        <div>
          Page {currentPage} of {totalPages}
        </div>

        <div className="flex items-center gap-2">
          {/* Page size dropdown */}
          <select
            value={pageSize}
            onChange={e => { setPageSize(Number(e.target.value)); setCurrentPage(1); }}
            className="h-7 px-2 border border-slate-200 rounded text-xs text-slate-700 bg-white outline-none cursor-pointer focus:border-[#188bf6]"
          >
            <option value="10">10</option>
            <option value="20">20</option>
            <option value="50">50</option>
            <option value="100">100</option>
          </select>

          {/* Prev */}
          <button
            type="button"
            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
            disabled={currentPage <= 1}
            className="h-7 px-2.5 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Prev
          </button>

          {/* Current Page button */}
          <button
            type="button"
            className="h-7 w-7 border border-[#188bf6] bg-blue-50 text-[#188bf6] font-bold rounded text-xs flex items-center justify-center"
          >
            {currentPage}
          </button>

          {/* Next */}
          <button
            type="button"
            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            disabled={currentPage >= totalPages}
            className="h-7 px-2.5 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Next
          </button>
        </div>
      </div>

      {/* Task Drawer (Add/Edit) */}
      <TaskDrawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onSave={handleSaveTask}
        taskToEdit={editingTask}
        teamMembers={teamMembers}
        contactsList={contactsList}
        opportunitiesList={opportunitiesList}
        companiesList={companiesList}
        timezone="EDT"
      />

      {/* Manage Fields Modal */}
      <ManageFieldsModal
        isOpen={manageFieldsOpen}
        onClose={() => setManageFieldsOpen(false)}
        visibleColumns={visibleColumns}
        onChangeVisibleColumns={saveVisibleColumns}
      />

      {/* Add Custom List Modal */}
      <AddListModal
        isOpen={addListOpen}
        onClose={() => setAddListOpen(false)}
        onAddList={(newList) => {
          saveCustomLists([...customLists, newList]);
          setActiveListTab(newList.id);
        }}
      />

    </div>
  );
}
