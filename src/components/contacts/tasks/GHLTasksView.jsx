import React, { useState, useEffect, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Plus, Search, SlidersHorizontal,
  ArrowUpDown, ArrowDown, Calendar, Check,
  User, Briefcase, Building2, Trash2,
  Edit2, Copy, CheckSquare, Download,
  RefreshCw, ChevronDown, X, RotateCcw, MoreHorizontal, Columns3, ChevronLeft, ChevronRight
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
import { vpsList, vpsAdd, vpsUpdate, vpsDelete } from "@/lib/vpsRecords";
import { vpsListAssignees } from "@/lib/crmVpsApi";
import { listScoped } from "@/lib/tenantScope";
import { loadAccountDeals, loadDealsForAccounts, seesEveryDeal } from "@/components/pipeline/forecast/dealReads";
import { viewTask } from "@/lib/taskFields";
import { loadTasks as loadAccountTasks } from "@/lib/accountStats";
import { loadScopedTasks } from "@/lib/scopedContacts";
import { pgTasksPage, pgTasksBatch } from "@/lib/tasksApi";
import { taskQueryParams, isTaskDone } from "@/lib/tasksApiModel";
import { EmptyState, StatusPill } from "@/components/app/kit";
import TaskDrawer from "./TaskDrawer";
import ManageFieldsModal from "./ManageFieldsModal";
import AddListModal from "./AddListModal";
import { confirmAction } from "@/components/app/confirm";

// Every task read / write goes to the VPS API (Firebase is sign-in only). The agency-wide view (no accountId) still
// reads through the shared agency-scope helpers (src/lib/tenantScope.js, scopedContacts.js): see docs/vps/PARITY_CRM.md.
const taskAdd = (data) => vpsAdd(data.sub_account_id, "Activity", data);
const taskUpdate = (coll, id, data, { accountId } = {}) => vpsUpdate(accountId || data.sub_account_id, coll, id, data);
const taskDelete = (coll, id, { accountId } = {}) => vpsDelete(accountId, coll, id);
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
  const [olderTasks, setOlderTasks] = useState(null); // set when there are more task activities than are loaded
  // A sub-account on the VPS: PostgreSQL filters, sorts and pages (server/src/records/tasks.js); nothing else is loaded.
  const serverMode = Boolean(accountId);
  const [serverTotal, setServerTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [teamMembers, setTeamMembers] = useState([]);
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

  // 1. Fetch auxiliary data (Team, Opportunities, Companies; the task window looks contacts up itself)
  useEffect(() => {
    let isMounted = true;

    async function loadAuxData() {
      // Team members of this sub-account (crmListAssignees -> [{ id: uid, name, email }])
      const myUid = user?.uid || user?.id || null;
      try {
        const list = accountId ? [...(await vpsListAssignees(accountId))] : [];
        if (user && myUid && !list.some(u => u.id === myUid || u.uid === myUid)) {
          list.unshift({
            id: myUid,
            name: user.name || user.email?.split("@")[0] || "You",
            email: user.email || "",
            role: user.role || "Owner"
          });
        }
        if (isMounted) setTeamMembers(list);
      } catch {
        if (isMounted && user && myUid) {
          setTeamMembers([{
            id: myUid,
            name: user.name || "You",
            email: user.email || ""
          }]);
        }
      }

      // Opportunities (staff limited to "only assigned data" read only the ones they own or follow)
      try {
        let res;
        if (accountId) res = await loadAccountDeals(user, accountId);
        else if (seesEveryDeal(user)) res = await listScoped("Deal");
        else res = (await loadDealsForAccounts(user, user?.assigned_subaccounts || [])).rows;
        if (isMounted) setOpportunitiesList(res || []);
      } catch (e) {
        console.warn("Could not load opportunities for tasks:", e);
      }

      // Companies
      try {
        const res = accountId
          ? await vpsList(accountId, "Company", { sub_account_id: accountId })
          : await listScoped("Company");
        if (isMounted) setCompaniesList(res || []);
      } catch (e) {
        console.warn("Could not load companies for tasks:", e);
      }
    }

    loadAuxData();
    return () => { isMounted = false; };
  }, [accountId, user]);

  // 2. Fetch Tasks (from Activity with type: 'task' and Task collections)
  const serverQuery = (page = currentPage, size = pageSize) => taskQueryParams({
    listTab: activeListTab, customLists, assignee: assigneeFilter, status: statusFilter, dueDate: dueDateFilter,
    objectType: objectTypeFilter, search: serverSearch, sort: sortOption, page, pageSize: size,
  }, { uid: user?.uid || user?.id || null, email: user?.email || null, members: teamMembers });

  const loadServerPage = async () => {
    setLoading(true);
    try {
      const { tasks: rows, total } = await pgTasksPage(accountId, serverQuery());
      setTasks(rows.map((item) => ({ ...item, collectionSource: "Activity", completed: isTaskDone(item), status: item.status || "pending" })));
      setServerTotal(total);
      setOlderTasks(null);
    } catch (err) {
      console.error("Error loading tasks:", err);
      toast.error("Failed to load tasks");
    } finally {
      setLoading(false);
    }
  };

  const loadTasks = async () => {
    if (serverMode) return loadServerPage();
    setLoading(true);
    try {
      // Task activities only (imports write one activity per contact): all of them, or the newest when there are thousands.
      const none = { tasks: [], total: 0, complete: true };
      const loaded = await (accountId ? loadAccountTasks(accountId) : loadScopedTasks()).catch((e) => {
        console.warn("Could not load task activities:", e?.code || e);
        return none;
      });
      const activities = loaded.tasks;
      const directTasks = accountId
        ? await vpsList(accountId, "Task", { sub_account_id: accountId }).catch(() => [])
        : await listScoped("Task").catch(() => []);
      setOlderTasks(loaded.complete ? null : { shown: loaded.tasks.length, total: loaded.total });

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

  // the search box asks the server once typing pauses
  const [serverSearch, setServerSearch] = useState("");
  useEffect(() => {
    if (!serverMode) return undefined;
    const t = setTimeout(() => setServerSearch(searchQuery), 300);
    return () => clearTimeout(t);
  }, [searchQuery, serverMode]);

  useEffect(() => {
    if (!serverMode) loadTasks();
  }, [accountId]);

  // VPS: every filter / sort / page change is a new server query
  const teamKey = teamMembers.map((m) => m.id || m.uid).join(",");
  useEffect(() => {
    if (serverMode) loadServerPage();
  }, [serverMode, accountId, activeListTab, customLists, assigneeFilter, statusFilter, dueDateFilter, objectTypeFilter, serverSearch, sortOption, currentPage, pageSize, teamKey]);

  // 3. Filtering & Sorting Logic
  const todayStr = useMemo(() => getDayBounds(new Date()), []);
  const tomorrowStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return getDayBounds(d);
  }, []);

  // Every list reads the normalized task: local due day / time and the assignee from whichever field was written.
  const viewTasks = useMemo(() => tasks.map((t) => viewTask(t, teamMembers)), [tasks, teamMembers]);

  const filteredTasks = useMemo(() => {
    if (serverMode) return viewTasks; // the server already filtered and sorted this page
    return viewTasks.filter(task => {
      const isCompleted = isTaskDone(task);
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
          const myId = user?.uid || user?.id || "me";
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
  }, [serverMode, viewTasks, activeListTab, customLists, assigneeFilter, statusFilter, dueDateFilter, objectTypeFilter, searchQuery, sortOption, todayStr, tomorrowStr, user]);

  // Paginated tasks
  const totalTasks = serverMode ? serverTotal : filteredTasks.length;
  const totalPages = Math.max(1, Math.ceil(totalTasks / pageSize));
  const paginatedTasks = useMemo(() => {
    if (serverMode) return filteredTasks;
    const start = (currentPage - 1) * pageSize;
    return filteredTasks.slice(start, start + pageSize);
  }, [serverMode, filteredTasks, currentPage, pageSize]);

  // Handle single task toggle
  const handleToggleTask = async (task, e) => {
    if (e) e.stopPropagation();
    const newCompleted = !isTaskDone(task);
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
      await taskUpdate(coll, task.id, payload, { accountId: task.sub_account_id || accountId });
      toast.success(newCompleted ? "Task marked completed" : "Task marked pending");
      // the list may no longer match the filters, and a repeating task's next occurrence was created
      if (serverMode) loadServerPage();
    } catch (err) {
      console.error(err);
      toast.error("Failed to update task status");
      loadTasks();
    }
  };

  // Handle delete task
  const handleDeleteTask = async (taskId, collSource, e) => {
    if (e) e.stopPropagation();
    if (!(await confirmAction({ title: "Delete this task?", description: "The task is permanently deleted.", confirmText: "Delete Task" }))) return;

    setTasks(prev => prev.filter(t => t.id !== taskId));
    setSelectedTaskIds(prev => prev.filter(id => id !== taskId));

    try {
      const coll = collSource || "Activity";
      await taskDelete(coll, taskId, { accountId: tasks.find((t) => t.id === taskId)?.sub_account_id || accountId });
      toast.success("Task deleted");
      if (serverMode) loadServerPage();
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

      const created = await taskAdd(copyData);
      setTasks(prev => [{ ...copyData, id: created.id, collectionSource: "Activity" }, ...prev]);
      toast.success("Task duplicated");
      if (serverMode) loadServerPage();
    } catch (err) {
      console.error(err);
      toast.error("Failed to duplicate task");
    }
  };

  // The sub-account of the contact / opportunity / company a new agency-page task is linked to.
  const linkedAccountOf = (data) => {
    const pools = [[data?.contact_id, propContacts], [data?.opportunity_id, opportunitiesList], [data?.company_id, companiesList]];
    for (const [id, list] of pools) {
      const hit = id && Array.isArray(list) ? list.find((x) => x?.id === id) : null;
      if (hit?.sub_account_id) return hit.sub_account_id;
    }
    return (data?.associated_objects || []).find((o) => o?.sub_account_id)?.sub_account_id || null;
  };

  // Save task from TaskDrawer
  const handleSaveTask = async (taskData, editingId, _andAddAnother) => {
    const nowIso = new Date().toISOString();
    const existing = editingId ? tasks.find(t => t.id === editingId) : null;
    const finalData = {
      ...taskData,
      type: "task",
      // agency page: the task stays in its own sub-account; a new one goes to the sub-account of what it is linked to
      sub_account_id: accountId || existing?.sub_account_id || linkedAccountOf(taskData) || null,
      updated_at: nowIso
    };

    if (editingId) {
      // Update existing (written to the backend of the task's own sub-account: Firestore or the VPS)
      const coll = existing?.collectionSource || "Activity";
      await taskUpdate(coll, editingId, finalData);
      setTasks(prev => prev.map(t => t.id === editingId ? { ...t, ...finalData } : t));
      toast.success("Task updated");
      if (serverMode) loadServerPage();
    } else {
      // Create new
      finalData.created_date = nowIso;
      finalData.created_at = nowIso;
      finalData.status = "pending";
      finalData.completed = false;

      const created = await taskAdd(finalData);
      setTasks(prev => [{ ...finalData, id: created.id, collectionSource: "Activity" }, ...prev]);
      toast.success("Task created");
      if (serverMode) loadServerPage();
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
    if (serverMode) {
      // one request for the whole selection (repeating tasks get their next occurrence on the server)
      try {
        await pgTasksBatch(accountId, isCompleted ? "complete" : "reopen", selectedTaskIds);
        toast.success(`Marked ${selectedTaskIds.length} tasks as ${targetStatus}`);
        setSelectedTaskIds([]);
      } catch {
        toast.error("Bulk update failed");
      }
      loadServerPage();
      return;
    }
    
    try {
      await Promise.all(
        selectedTaskIds.map(id => {
          const t = tasks.find(item => item.id === id);
          const coll = t?.collectionSource || "Activity";
          return taskUpdate(coll, id, {
            status: targetStatus,
            completed: isCompleted,
            updated_at: new Date().toISOString()
          }, { accountId: t?.sub_account_id || accountId });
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
    if (!(await confirmAction({ title: selectedTaskIds.length === 1 ? "Delete 1 task?" : `Delete ${selectedTaskIds.length} tasks?`, description: "The selected tasks are permanently deleted.", confirmText: "Delete Tasks" }))) return;
    const toDelete = [...selectedTaskIds];
    setTasks(prev => prev.filter(t => !toDelete.includes(t.id)));
    setSelectedTaskIds([]);
    if (serverMode) {
      try {
        await pgTasksBatch(accountId, "delete", toDelete);
        toast.success("Tasks deleted");
      } catch {
        toast.error("Bulk delete failed");
      }
      loadServerPage();
      return;
    }

    try {
      await Promise.all(
        toDelete.map(id => {
          const t = tasks.find(item => item.id === id);
          const coll = t?.collectionSource || "Activity";
          return taskDelete(coll, id, { accountId: t?.sub_account_id || accountId });
        })
      );
      toast.success("Tasks deleted");
    } catch {
      toast.error("Bulk delete failed");
      loadTasks();
    }
  };

  // Export to CSV
  const handleExportCsv = async () => {
    let source = viewTasks;
    if (serverMode) {
      // every task matching the filters, 500 at a time (at most 20,000)
      const all = [];
      try {
        for (let page = 1; all.length < 20000; page++) {
          const { tasks: rows, total } = await pgTasksPage(accountId, serverQuery(page, 500));
          all.push(...rows);
          if (!rows.length || all.length >= total) break;
        }
      } catch {
        return toast.error("Could not export the tasks");
      }
      source = all.map((t) => viewTask(t, teamMembers));
    }
    if (source.length === 0) return toast.info("No tasks to export");
    const headers = ["Title", "Status", "Due Date", "Due Time", "Assignee", "Associated Objects", "Description"];
    const rows = source.map(t => [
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

  const VIEW_CHIP = (on) => cn(
    "inline-flex h-7 items-center whitespace-nowrap rounded-lg border px-2.5 text-[12.5px] font-medium transition-colors",
    on ? "border-line-2 bg-surface-4 text-ink" : "border-transparent text-ink-3 hover:bg-surface-2 hover:text-ink-2"
  );
  const BUILT_IN_VIEWS = [
    { key: "all", label: "All Tasks" },
    { key: "due_today", label: "Due Today" },
    { key: "overdue", label: "Overdue" },
    { key: "upcoming", label: "Upcoming" },
  ];

  return (
    <div className="flex w-full flex-col gap-3 text-ink">

      {/* 1. Saved views + primary actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 overflow-x-auto" role="group" aria-label="Task views">
          {BUILT_IN_VIEWS.map(v => (
            <button
              key={v.key}
              type="button"
              aria-pressed={activeListTab === v.key}
              onClick={() => { setActiveListTab(v.key); setCurrentPage(1); }}
              className={VIEW_CHIP(activeListTab === v.key)}
            >
              {v.label}
            </button>
          ))}

          {/* Custom Lists */}
          {customLists.map(l => (
            <div key={l.id} className="group flex shrink-0 items-center">
              <button
                type="button"
                aria-pressed={activeListTab === l.id}
                onClick={() => { setActiveListTab(l.id); setCurrentPage(1); }}
                className={VIEW_CHIP(activeListTab === l.id)}
              >
                {l.name}
              </button>
              <button aria-label={`Remove list ${l.name}`}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  saveCustomLists(customLists.filter(x => x.id !== l.id));
                  if (activeListTab === l.id) setActiveListTab("all");
                }}
                className="ml-0.5 grid h-6 w-6 place-items-center rounded-md text-ink-4 opacity-0 transition-opacity hover:bg-surface-3 hover:text-red-300 focus-visible:opacity-100 group-hover:opacity-100"
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            </div>
          ))}

          <span aria-hidden="true" className="mx-1.5 h-4 w-px shrink-0 bg-line" />
          <button
            type="button"
            onClick={() => setAddListOpen(true)}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" /> New List
          </button>
        </div>

        <div className="flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More task actions" className="h-8 w-8">
                <MoreHorizontal aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48 p-1">
              <DropdownMenuItem onClick={handleExportCsv} className="flex cursor-pointer items-center gap-2 text-[13px]">
                <Download aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                <span>Export to CSV</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={loadTasks} className="flex cursor-pointer items-center gap-2 text-[13px]">
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                <span>Refresh Tasks</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {(loading || filteredTasks.length > 0 || tasks.length > 0) && (
            <Button size="sm" onClick={openNewTaskDrawer}>
              <Plus aria-hidden="true" /> Add Task
            </Button>
          )}
        </div>
      </div>

      <section className="panel flex min-h-[420px] flex-col overflow-hidden" aria-label="Tasks table">

      {/* 3. Filter Toolbar Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
        
        {/* Left Side: Filter Pill Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          
          {/* Assignee Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <User aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                <span>
                  {assigneeFilter === "any"
                    ? "Assignee: Any"
                    : assigneeFilter === "unassigned"
                    ? "Assignee: Unassigned"
                    : assigneeFilter === "me"
                    ? "Assignee: Me"
                    : `Assignee: ${teamMembers.find(m => m.id === assigneeFilter)?.name || "User"}`}
                </span>
                <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 ml-0.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48 bg-surface-1 p-1">
              <DropdownMenuItem onClick={() => setAssigneeFilter("any")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Any</span>
                {assigneeFilter === "any" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setAssigneeFilter("unassigned")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Unassigned</span>
                {assigneeFilter === "unassigned" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setAssigneeFilter("me")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Assigned to me</span>
                {assigneeFilter === "me" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] uppercase text-ink-3 font-semibold px-2 py-1">
                Team Members
              </DropdownMenuLabel>
              {teamMembers.map(m => (
                <DropdownMenuItem
                  key={m.id}
                  onClick={() => setAssigneeFilter(m.id)}
                  className="text-[13px] cursor-pointer flex justify-between"
                >
                  <span className="truncate">{m.name || m.email}</span>
                  {assigneeFilter === m.id && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Status Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <Check aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                <span>
                  {statusFilter === "all" ? "Status: All" : statusFilter === "pending" ? "Status: Incomplete" : "Status: Completed"}
                </span>
                <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 ml-0.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-40 bg-surface-1 p-1">
              <DropdownMenuItem onClick={() => setStatusFilter("all")} className="text-[13px] cursor-pointer flex justify-between">
                <span>All</span>
                {statusFilter === "all" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setStatusFilter("pending")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Incomplete</span>
                {statusFilter === "pending" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setStatusFilter("completed")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Completed</span>
                {statusFilter === "completed" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Due Date Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <Calendar aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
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
                <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 ml-0.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-44 bg-surface-1 p-1">
              <DropdownMenuItem onClick={() => setDueDateFilter("any")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Any date</span>
                {dueDateFilter === "any" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("today")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Today</span>
                {dueDateFilter === "today" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("tomorrow")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Tomorrow</span>
                {dueDateFilter === "tomorrow" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("this_week")} className="text-[13px] cursor-pointer flex justify-between">
                <span>This Week</span>
                {dueDateFilter === "this_week" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("next_week")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Next Week</span>
                {dueDateFilter === "next_week" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDueDateFilter("overdue")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Overdue</span>
                {dueDateFilter === "overdue" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* More Filters Popover */}
          <Popover open={filterPopoverOpen} onOpenChange={setFilterPopoverOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink",
                  activeExtraFiltersCount > 0 && "border-primary/40 text-blue-300"
                )}
              >
                <SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                <span>Filters {activeExtraFiltersCount > 0 ? `(${activeExtraFiltersCount})` : ""}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 p-3 bg-surface-1 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-line">
                <span className="text-[13px] font-semibold text-ink">More Filters</span>
                {activeExtraFiltersCount > 0 && (
                  <button
                    onClick={() => {
                      setObjectTypeFilter("all");
                      setFilterPopoverOpen(false);
                    }}
                    className="rounded-md px-1.5 py-0.5 text-[12px] font-medium text-blue-400 hover:bg-surface-3 hover:text-blue-300"
                  >
                    Reset
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="eyebrow block">Linked To</label>
                <select
                  value={objectTypeFilter}
                  onChange={e => setObjectTypeFilter(e.target.value)}
                  className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px] text-ink focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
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
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <ArrowUpDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" />
                <span>{sortLabel}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48 bg-surface-1 p-1">
              <DropdownMenuItem onClick={() => setSortOption("due_date_asc")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Due Date (Earliest)</span>
                {sortOption === "due_date_asc" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("due_date_desc")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Due Date (Latest)</span>
                {sortOption === "due_date_desc" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("title_asc")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Title (A - Z)</span>
                {sortOption === "title_asc" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("title_desc")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Title (Z - A)</span>
                {sortOption === "title_desc" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("newest")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Newest Created</span>
                {sortOption === "newest" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSortOption("oldest")} className="text-[13px] cursor-pointer flex justify-between">
                <span>Oldest Created</span>
                {sortOption === "oldest" && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

        </div>

        {/* Right Side: Search & Manage Fields */}
        <div className="flex items-center gap-2.5">
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <Input
              type="search"
              aria-label="Search tasks"
              autoComplete="off"
              placeholder="Search tasks…"
              value={searchQuery}
              onChange={e => { setSearchQuery(e.target.value); setCurrentPage(1); }}
              className="h-8 w-56 pl-8 pr-7 text-[13px] placeholder:text-ink-4"
            />
            {searchQuery && (
              <button aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                type="button"
                className="absolute right-1.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink"
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setManageFieldsOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <Columns3 aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" />
            <span>Columns</span>
          </button>
        </div>

      </div>

      {/* Selection bar */}
      {selectedTaskIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface-3 px-3 py-1.5" role="region" aria-label="Bulk actions for selected tasks">
          <span className="mr-1 text-[13px] font-medium tabular-nums text-ink">{selectedTaskIds.length} selected</span>
          <button type="button" onClick={() => setSelectedTaskIds([])} className="rounded-md px-1.5 py-1 text-[12.5px] font-medium text-ink-3 hover:bg-surface-4 hover:text-ink">Clear</button>
          <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-line-2" />
          <Button variant="ghost" size="sm" onClick={() => handleBulkStatus("completed")}><Check aria-hidden="true" className="!h-3.5 !w-3.5" /> Mark Complete</Button>
          <Button variant="ghost" size="sm" onClick={() => handleBulkStatus("pending")}>Mark Incomplete</Button>
          <Button variant="ghost" size="sm" onClick={handleBulkDelete} className="ml-auto text-red-300 hover:bg-red-500/10 hover:text-red-300"><Trash2 aria-hidden="true" className="!h-3.5 !w-3.5" /> Delete</Button>
        </div>
      )}

      {/* 4. Table Body / Empty State Container */}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        
        {loading ? (
          <div className="divide-y divide-line" aria-busy="true" aria-label="Loading tasks">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex h-11 items-center gap-4 px-4">
                <span className="h-3.5 w-3.5 rounded bg-surface-3" />
                <span className="h-2.5 w-48 animate-pulse rounded bg-surface-3" />
                <span className="h-2.5 w-24 animate-pulse rounded bg-surface-3" />
              </div>
            ))}
          </div>
        ) : filteredTasks.length === 0 ? (
          (searchQuery || tasks.length > 0) ? (
            <EmptyState
              icon={Search}
              title="No tasks in this view"
              body="Change the view or filters, or clear your search to see more tasks."
              action={searchQuery ? <Button variant="outline" size="sm" onClick={() => setSearchQuery("")}>Clear Search</Button> : null}
            />
          ) : (
            <EmptyState
              icon={CheckSquare}
              title="No tasks yet"
              body="Create a task to track follow-ups, then link it to a contact, deal or company."
              action={<Button size="sm" onClick={openNewTaskDrawer}><Plus aria-hidden="true" /> Add Task</Button>}
            />
          )
        ) : (

          /* Tasks Table */
          <div className="w-full overflow-x-auto">
            <table className="w-full border-separate border-spacing-0 text-left text-[13px]">
              <thead>
                <tr className="select-none text-[12px] font-medium text-ink-3 [&>th]:sticky [&>th]:top-0 [&>th]:z-10 [&>th]:h-9 [&>th]:border-b [&>th]:border-line [&>th]:bg-surface-1 [&>th]:py-0 [&>th]:font-medium">
                  {/* Select All Checkbox */}
                  <th className="w-10 px-4 py-3 text-center">
                    <Checkbox
                      checked={isAllPageSelected}
                      onCheckedChange={handleSelectAll}
                      className="border-line-2 data-[state=checked]:border-primary data-[state=checked]:bg-primary"
                    />
                  </th>

                  {visibleColumns.includes("status") && (
                    <th className="w-16 px-3 py-3">Status</th>
                  )}

                  {visibleColumns.includes("title") && (
                    <th
                      className="px-4 py-3 cursor-pointer hover:text-ink transition-colors"
                      onClick={() => setSortOption(sortOption === "title_asc" ? "title_desc" : "title_asc")}
                    >
                      <div className="flex items-center gap-1">
                        <span>Title</span>
                        <ArrowUpDown aria-hidden="true" className="w-3 h-3 text-ink-3" />
                      </div>
                    </th>
                  )}

                  {visibleColumns.includes("description") && (
                    <th className="px-4 py-3 min-w-[180px]">Description</th>
                  )}

                  {visibleColumns.includes("associated") && (
                    <th className="px-4 py-3 min-w-[160px]">Linked To</th>
                  )}

                  {visibleColumns.includes("assignee") && (
                    <th className="px-4 py-3 min-w-[140px]">Assignee</th>
                  )}

                  {visibleColumns.includes("due_date") && (
                    <th
                      className="px-4 py-3 cursor-pointer hover:text-ink transition-colors min-w-[150px]"
                      onClick={() => setSortOption(sortOption === "due_date_asc" ? "due_date_desc" : "due_date_asc")}
                    >
                      <div className="flex items-center gap-1">
                        <span>Due</span>
                        <ArrowDown aria-hidden="true" className="w-3 h-3 text-ink-3" />
                      </div>
                    </th>
                  )}

                  {visibleColumns.includes("actions") && (
                    <th className="w-14 px-4 py-3 text-right"><span className="sr-only">Actions</span></th>
                  )}
                </tr>
              </thead>

              <tbody className="[&>tr>td]:h-11 [&>tr>td]:border-b [&>tr>td]:border-line [&>tr>td]:py-0">
                {paginatedTasks.map(task => {
                  const isCompleted = isTaskDone(task);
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
                        "group cursor-pointer transition-colors",
                        isSelected ? "bg-primary/[0.07] hover:bg-primary/10" : "hover:bg-surface-2"
                      )}
                    >
                      {/* Checkbox */}
                      <td className="w-10 px-4 py-3 text-center" onClick={e => e.stopPropagation()}>
                        <Checkbox
                          checked={isSelected}
                          onCheckedChange={() => handleToggleSelectRow(task.id)}
                          className="border-line-2 data-[state=checked]:border-primary data-[state=checked]:bg-primary"
                        />
                      </td>

                      {/* Status Column */}
                      {visibleColumns.includes("status") && (
                        <td className="w-16 px-3 py-3" onClick={e => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => handleToggleTask(task, e)}
                            className={cn(
                              "w-5 h-5 rounded-full border flex items-center justify-center transition",
                              isCompleted
                                ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-300"
                                : "border-line-2 bg-surface-1 hover:border-ink-3"
                            )}
                            title={isCompleted ? "Mark incomplete" : "Mark complete"}
                            aria-label={isCompleted ? `Mark ${task.title} incomplete` : `Mark ${task.title} complete`}
                            aria-pressed={isCompleted}
                          >
                            {isCompleted && <Check aria-hidden="true" className="w-3 h-3 stroke-[3]" />}
                          </button>
                        </td>
                      )}

                      {/* Title Column */}
                      {visibleColumns.includes("title") && (
                        <td className="px-4 py-3 font-medium text-ink max-w-[280px]">
                          <div className="flex items-center gap-1.5">
                            <span className={cn("truncate", isCompleted && "line-through text-ink-3")}>
                              {task.title}
                            </span>
                            {task.is_recurring && (
                              <RotateCcw className="w-3 h-3 text-ink-3 shrink-0" title="Recurring task" />
                            )}
                          </div>
                        </td>
                      )}

                      {/* Description Column */}
                      {visibleColumns.includes("description") && (
                        <td className="px-4 py-3 text-ink-3 max-w-[240px]">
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
                                <span role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                                  key={i}
                                  onClick={() => {
                                    if (obj.type === "contact" && obj.id && accountId) {
                                      navigate(`/account/${accountId}/contacts`);
                                    }
                                  }}
                                  className={cn(
                                    "inline-flex h-5 items-center gap-1 rounded-md border px-1.5 text-[11.5px]",
                                    "border-line-2 bg-surface-3 text-ink-2",
                                    obj.type === "contact" && "cursor-pointer hover:bg-surface-4 hover:text-ink"
                                  )}
                                >
                                  {obj.type === "contact" && <User aria-hidden="true" className="w-3 h-3" />}
                                  {obj.type === "opportunity" && <Briefcase aria-hidden="true" className="w-3 h-3" />}
                                  {obj.type === "company" && <Building2 aria-hidden="true" className="w-3 h-3" />}
                                  <span className="truncate max-w-[120px]">{obj.name}</span>
                                </span>
                              ))}
                            </div>
                          ) : primaryContact ? (
                            <span className="inline-flex h-5 items-center gap-1 rounded-md border border-line-2 bg-surface-3 px-1.5 text-[11.5px] text-ink-2">
                              <User aria-hidden="true" className="w-3 h-3" />
                              <span className="truncate max-w-[120px]">{primaryContact.name}</span>
                            </span>
                          ) : (
                            <span className="text-ink-3">-</span>
                          )}
                        </td>
                      )}

                      {/* Assignee Column */}
                      {visibleColumns.includes("assignee") && (
                        <td className="px-4 py-3 text-ink-2">
                          {task.assignee_name && task.assignee_name !== "Unassigned" ? (
                            <div className="flex items-center gap-1.5">
                              <div aria-hidden="true" className="grid h-5 w-5 shrink-0 place-items-center rounded-full border border-line bg-surface-3 text-[11px] font-medium text-ink-2">
                                {task.assignee_name[0].toUpperCase()}
                              </div>
                              <span className="truncate max-w-[120px] text-ink-2">
                                {task.assignee_name}
                              </span>
                            </div>
                          ) : (
                            <span className="text-ink-4">Unassigned</span>
                          )}
                        </td>
                      )}

                      {/* Due Date Column */}
                      {visibleColumns.includes("due_date") && (
                        <td className="px-4 py-3 text-ink-2">
                          {task.due_date ? (
                            <div className="flex items-center gap-2">
                              <span className={cn(
                                "tabular-nums",
                                isOverdue && "text-red-300",
                                isDueToday && "text-amber-300"
                              )}>
                                {task.due_date} {task.due_time ? `• ${task.due_time}` : ""}
                              </span>
                              {isOverdue && (
                                <StatusPill tone="red" dot={false}>Overdue</StatusPill>
                              )}
                              {isDueToday && (
                                <StatusPill tone="amber" dot={false}>Due Today</StatusPill>
                              )}
                            </div>
                          ) : (
                            <span className="text-ink-3">-</span>
                          )}
                        </td>
                      )}

                      {/* Actions Column */}
                      {visibleColumns.includes("actions") && (
                        <td className="w-20 px-4 py-3 text-right" onClick={e => e.stopPropagation()}>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button aria-label="More actions"
                                type="button"
                                className="w-7 h-7 inline-flex items-center justify-center rounded-md hover:bg-surface-3 text-ink-3 hover:text-ink"
                              >
                                <MoreHorizontal aria-hidden="true" className="w-3.5 h-3.5" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-36 bg-surface-1 p-1">
                              <DropdownMenuItem
                                onClick={() => openEditDrawer(task)}
                                className="text-[13px] cursor-pointer flex items-center gap-2"
                              >
                                <Edit2 aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                <span>Edit</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={(e) => handleToggleTask(task, e)}
                                className="text-[13px] cursor-pointer flex items-center gap-2"
                              >
                                <CheckSquare aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                <span>{isCompleted ? "Mark pending" : "Mark complete"}</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={(e) => handleDuplicateTask(task, e)}
                                className="text-[13px] cursor-pointer flex items-center gap-2"
                              >
                                <Copy aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                                <span>Duplicate</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator className="my-1" />
                              <DropdownMenuItem
                                onClick={(e) => handleDeleteTask(task.id, task.collectionSource, e)}
                                className="text-[13px] cursor-pointer text-red-400 hover:bg-red-500/10 flex items-center gap-2"
                              >
                                <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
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

      {/* Pagination */}
      <div className="flex shrink-0 select-none items-center justify-between border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
        <span className="tabular-nums">
          {totalTasks.toLocaleString()} {totalTasks === 1 ? "task" : "tasks"}
          {olderTasks && ` · newest ${olderTasks.shown.toLocaleString()}${olderTasks.total ? ` of ${olderTasks.total.toLocaleString()}` : ""} loaded`}
        </span>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2">
            <span>Rows per page</span>
            <select
              value={pageSize}
              onChange={e => { setPageSize(Number(e.target.value)); setCurrentPage(1); }}
              className="h-7 cursor-pointer rounded-lg border border-line-2 bg-surface-1 px-1.5 tabular-nums text-ink-2 focus-visible:outline-none focus-visible:border-primary/70"
            >
              <option value="10">10</option>
              <option value="20">20</option>
              <option value="50">50</option>
              <option value="100">100</option>
            </select>
          </label>
          <span className="tabular-nums">Page {currentPage} of {totalPages}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous page"
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={currentPage <= 1}
              className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Next page"
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages}
              className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
      </section>

      {/* Task Drawer (Add/Edit) */}
      <TaskDrawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onSave={handleSaveTask}
        taskToEdit={editingTask}
        teamMembers={teamMembers}
        accountId={accountId}
        contactsList={propContacts}
        opportunitiesList={opportunitiesList}
        companiesList={companiesList}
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
