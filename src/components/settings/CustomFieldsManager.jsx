/**
 * Settings > Custom Fields: the fields and field folders of a sub-account.
 *
 * No duplicates (src/lib/customFieldNames.js says what one is): the name is checked against the loaded list while it is
 * typed, and again by the server when it is saved (src/lib/customSchema.js, functions/src/customSchema), which is also
 * the only way to create or rename a field or folder. Fields that were duplicates before can still be edited and deleted.
 */
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useParams } from "react-router-dom";
import { PageHeader, PageTabs, Pagination, Segmented } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  saveCustomField, saveFieldFolder, seedFieldDefaults, isDuplicateError, isGoneError, isDeniedError,
  listSchemaRecords, updateFieldRecord, deleteFieldRecord, deleteFolderRecord,
} from "@/lib/customSchema";
import { customFieldKey, fieldName, findFieldDuplicate, findFolderDuplicate, isFieldFolder, objectOf, sameName } from "@/lib/customFieldNames";
import { userErrorMessage } from "@/lib/errorMessage";
import UniqueNameField from "@/components/settings/UniqueNameField";
import useRefusedName from "@/components/settings/useRefusedName";
import {
  Plus, Search, Copy, Trash2, ChevronDown,
  X, Check, Edit2, Folder as FolderIcon, MoreVertical, Lock, Columns,
  Filter, FolderPlus, ArrowUpDown, ArrowUp, ArrowDown, Download
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { confirmAction, promptText } from "@/components/app/confirm";
import { toCsv } from "@/lib/csv";
import { downloadCsvFile } from "@/utils/csvHelper";
import { browserTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";
import { CUSTOM_FIELD_TYPE_LABELS, cleanFieldConfig, optionsKindOf, settingsOf } from "@/lib/customFieldTypes";
import CustomFieldControl from "@/components/customFields/CustomFieldControl";
import { useTranslation } from "@/i18n/react";
import { formatDate as i18nDate, formatTime as i18nTime } from "@/i18n/format";

// Object types are stored values ("Contact"...); their labels are settings:customFields.objects.<lower-case>.
const OBJECT_TYPES = ["All", "Contact", "Opportunity", "Business"];
// GoHighLevel's field types, in its order (src/lib/customFieldTypes.js).
const FIELD_TYPE_LABELS = CUSTOM_FIELD_TYPE_LABELS;
const FIELD_TYPES = Object.keys(FIELD_TYPE_LABELS);

const SYSTEM_FIELDS = new Set([
  "First Name", "Last Name", "Email", "Phone", "Business Name",
  "Country", "Postal Code", "Date Of Birth"
]);

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const EMPTY_FIELD_FORM = {
  field_name: "", object_type: "Contact", folder: "", field_type: "text", options: [],
  description: "", placeholder: "", default_value: null, required: false, currency: "", accept: "", max_files: 1,
};
/** A field record -> the form (settings it never had start empty). */
const formOf = (f) => ({
  ...EMPTY_FIELD_FORM,
  field_name: fieldName(f), object_type: objectOf(f), folder: f.folder || "", field_type: f.field_type || "text",
  options: (f.options || []).map(o => (o && typeof o === "object" ? String(o.value ?? o.label ?? "") : String(o))).filter(Boolean),
  description: f.description || "", placeholder: f.placeholder || "", default_value: f.default_value ?? null, required: f.required === true,
  currency: f.currency || "", accept: f.accept || "", max_files: f.max_files || 1,
});
const MAX_HELP = 200;

function formatDate(str) {
  if (!str) return "";
  const d = new Date(str);
  if (isNaN(d.getTime())) return "";
  return i18nDate(d, { month: "short", day: "2-digit", year: "numeric" }) +
    " " + i18nTime(d, { hour: "2-digit", minute: "2-digit" });
}

export default function CustomFieldsManager({ accountId: propAccountId, initialObjectType = "All" } = {}) {
  const { t } = useTranslation("settings");
  // Dates below are formatted in the viewer's own time zone; name it in the column headers.
  const CREATED_LABEL = t("customFields.created_label", { tz: timeZoneAbbr(browserTimeZone()) });
  const objectLabel = (o) => t(`customFields.objects.${String(o).toLowerCase()}`, { defaultValue: o });
  const typeLabel = (v) => t(`customFields.types.${v}`, { defaultValue: FIELD_TYPE_LABELS[v] || v });
  const params = useParams();
  const accountId = propAccountId || params.accountId;

  const [fields, setFields] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);

  const [objectTab, setObjectTab] = useState(initialObjectType);
  const [viewMode, setViewMode] = useState("fields");

  const [search, setSearch] = useState("");
  const [filterFieldType, setFilterFieldType] = useState("all");
  const [filterCreated, setFilterCreated] = useState("all");
  const [filterFolder, setFilterFolder] = useState("all");
  const [filterSource, setFilterSource] = useState("all"); // all | system | custom

  const [sortField, setSortField] = useState("created_date");
  const [sortDir, setSortDir] = useState("desc");

  const [selected, setSelected] = useState([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [columns, setColumns] = useState({ fieldType: true, folder: true, key: true, created: true });
  const [showColumnsMenu, setShowColumnsMenu] = useState(false);

  const [showFieldModal, setShowFieldModal] = useState(false);
  const [editingField, setEditingField] = useState(null);
  const [form, setForm] = useState(EMPTY_FIELD_FORM);
  const [newOption, setNewOption] = useState("");
  const [previewValue, setPreviewValue] = useState(null);
  useEffect(() => { setPreviewValue(null); }, [form.field_type, showFieldModal]);
  const [savingField, setSavingField] = useState(false);
  const fieldNameRef = useRef(null);
  const refusedField = useRefusedName();

  const [showFolderModal, setShowFolderModal] = useState(false);
  const [folderForm, setFolderForm] = useState({ name: "", object_type: "Contact" });
  const [editingFolderId, setEditingFolderId] = useState(null);
  const [savingFolder, setSavingFolder] = useState(false);
  const folderNameRef = useRef(null);
  const refusedFolder = useRefusedName();

  const [copied, setCopied] = useState(null);

  /** What the sub-account has now: { fields, folders, anyFolder }. Workflow folders share the collection. */
  const loadRecords = useCallback(async () => {
    const own = (list) => (list || []).filter(d => !d.sub_account_id || d.sub_account_id === accountId);
    const { fields: allFields, folders: allFolders, anyFolder } = await listSchemaRecords(accountId);
    const folderDocs = own(allFolders);
    return { fields: own(allFields), folders: folderDocs.filter(isFieldFolder), anyFolder: anyFolder ?? folderDocs.length > 0 };
  }, [accountId]);

  // Load + seed
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        let records = await loadRecords();
        // First visit: the server adds the default fields and folders, once (two tabs, or a list that failed to load,
        // never add a second set). Staff without the permission are refused and see the list as it is.
        if (!cancelled && (records.fields.length === 0 || !records.anyFolder)) {
          try {
            const seeded = await seedFieldDefaults(accountId);
            if (seeded.fields || seeded.folders || records.fields.length === 0) records = await loadRecords();
          } catch (err) {
            if (!isDeniedError(err)) {
              console.error("Default custom fields could not be added:", err);
              if (records.fields.length === 0) toast.error(t("customFields.toasts.seed_failed"));
            }
          }
        }
        if (!cancelled) {
          setFields(records.fields);
          setFolders(records.folders);
        }
      } catch (err) {
        console.error("Failed to load custom fields:", err);
        toast.error(t("customFields.toasts.load_failed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [accountId, loadRecords]);

  /** Re-reads the list (a teammate or another tab may have added something). A failed read keeps what is shown. */
  const refresh = useCallback(async () => {
    try {
      const records = await loadRecords();
      if (records.fields.length) setFields(records.fields);
      if (records.folders.length) setFolders(records.folders);
    } catch (err) {
      console.warn("Custom fields could not be refreshed:", err?.code || err);
    }
  }, [loadRecords]);

  // The error under the name while it is typed: a duplicate in the list, or the one the server refused.
  const fieldClash = useMemo(
    () => (showFieldModal
      ? findFieldDuplicate({ fields, id: editingField?.id || null, name: form.field_name, object: form.object_type, previous: editingField })
      : null),
    [showFieldModal, fields, editingField, form.field_name, form.object_type]
  );
  const fieldError = fieldClash?.message || refusedField.messageFor(form.field_name, form.object_type);
  const editingFolder = useMemo(() => folders.find(f => f.id === editingFolderId) || null, [folders, editingFolderId]);
  const folderClash = useMemo(
    () => (showFolderModal
      ? findFolderDuplicate({ folders, id: editingFolderId, name: folderForm.name, object: folderForm.object_type, previous: editingFolder })
      : null),
    [showFolderModal, folders, editingFolderId, editingFolder, folderForm.name, folderForm.object_type]
  );
  const folderError = folderClash?.message || refusedFolder.messageFor(folderForm.name, folderForm.object_type);

  // Counts per object type
  const counts = useMemo(() => {
    const c = { All: fields.length, Contact: 0, Opportunity: 0, Business: 0 };
    fields.forEach(f => {
      const t = objectOf(f);
      if (c[t] !== undefined) c[t]++;
    });
    return c;
  }, [fields]);

  const folderCounts = useMemo(() => {
    const c = { All: folders.length, Contact: 0, Opportunity: 0, Business: 0 };
    folders.forEach(f => {
      const t = objectOf(f);
      if (c[t] !== undefined) c[t]++;
    });
    return c;
  }, [folders]);

  // Fields filtered
  const filteredFields = useMemo(() => {
    return fields.filter(f => {
      if (objectTab !== "All" && objectOf(f) !== objectTab) return false;
      if (filterFieldType !== "all" && (f.field_type || "text") !== filterFieldType) return false;
      if (filterSource !== "all" && (filterSource === "system") !== SYSTEM_FIELDS.has(f.field_name)) return false;
      if (filterFolder !== "all" && (f.folder || "") !== filterFolder) return false;
      if (filterCreated !== "all") {
        const d = new Date(f.created_date || f.created_at);
        const now = new Date();
        const diffDays = (now - d) / 86400000;
        if (filterCreated === "today" && diffDays > 1) return false;
        if (filterCreated === "7d" && diffDays > 7) return false;
        if (filterCreated === "30d" && diffDays > 30) return false;
      }
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${fieldName(f)} ${f.folder || ""} ${f.unique_key || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [fields, objectTab, filterFieldType, filterFolder, filterCreated, filterSource, search]);

  const sortedFields = useMemo(() => {
    return [...filteredFields].sort((a, b) => {
      let va = a[sortField] ?? "";
      let vb = b[sortField] ?? "";
      if (sortField === "field_name") { va = (va || "").toLowerCase(); vb = (vb || "").toLowerCase(); }
      else if (sortField === "created_date") { va = new Date(a.created_date || a.created_at || 0).getTime(); vb = new Date(b.created_date || b.created_at || 0).getTime(); }
      else if (typeof va === "string") va = va.toLowerCase();
      if (va < vb) return sortDir === "asc" ? -1 : 1;
      if (va > vb) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
  }, [filteredFields, sortField, sortDir]);

  const paginatedFields = sortedFields.slice((page - 1) * pageSize, page * pageSize);

  // Folders filtered
  const filteredFolders = useMemo(() => {
    return folders.filter(f => {
      if (objectTab !== "All" && objectOf(f) !== objectTab) return false;
      if (search.trim()) {
        if (!f.name?.toLowerCase().includes(search.toLowerCase())) return false;
      }
      return true;
    });
  }, [folders, objectTab, search]);

  const paginatedFolders = filteredFolders.slice((page - 1) * pageSize, page * pageSize);

  // Reset page on filter change
  useEffect(() => { setPage(1); setSelected([]); }, [objectTab, viewMode, search, filterFieldType, filterFolder, filterCreated, filterSource, pageSize]);

  const toggleAll = () => {
    if (selected.length === paginatedFields.length) setSelected([]);
    else setSelected(paginatedFields.map(f => f.id));
  };
  const toggleOne = (id) => setSelected(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  const copyKey = (key, id) => {
    navigator.clipboard.writeText(key);
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  };

  const handleSort = (col) => {
    if (sortField === col) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortField(col); setSortDir("asc"); }
  };

  // Field CRUD
  const openCreateField = () => {
    setEditingField(null);
    setForm({ ...EMPTY_FIELD_FORM, object_type: objectTab === "All" ? "Contact" : objectTab });
    refusedField.clear();
    setShowFieldModal(true);
    refresh();
  };
  const openEditField = (f) => {
    setEditingField(f);
    setForm(formOf(f));
    refusedField.clear();
    setShowFieldModal(true);
    refresh();
  };
  const closeFieldModal = () => {
    setShowFieldModal(false);
    setEditingField(null);
    setForm(EMPTY_FIELD_FORM);
    refusedField.clear();
  };
  const saveField = async () => {
    if (savingField) return;
    if (!form.field_name.trim()) {
      refusedField.refuse(t("customFields.errors.name_required"), form.field_name, form.object_type);
      fieldNameRef.current?.focus();
      return;
    }
    if (fieldError) { fieldNameRef.current?.focus(); return; }
    setSavingField(true);
    try {
      let record = await saveCustomField({ accountId, id: editingField?.id || null, data: form });
      // The VPS saves the other settings with the field; the Firebase function keeps only name / type / options, so
      // they follow as a plain update there (not identity keys, so firestore.rules allow it).
      const extras = cleanFieldConfig(form);
      if (record?.id && Object.entries(extras).some(([k, v]) => JSON.stringify(record[k] ?? null) !== JSON.stringify(v ?? null))) {
        await updateFieldRecord(accountId, record.id, extras);
        record = { ...record, ...extras };
      }
      if (editingField) {
        setFields(p => p.map(f => f.id === record.id ? { ...f, ...record } : f));
        toast.success(t("customFields.toasts.updated"));
      } else {
        setFields(p => [record, ...p.filter(f => f.id !== record.id)]);
        toast.success(t("customFields.toasts.created"));
      }
      closeFieldModal();
    } catch (err) {
      if (isDuplicateError(err)) {
        refusedField.refuse(err.message, form.field_name, form.object_type);
        fieldNameRef.current?.focus();
        refresh();
      } else {
        console.error(err);
        toast.error(userErrorMessage(err, t("customFields.toasts.save_failed")));
        if (isGoneError(err)) refresh();
      }
    } finally {
      setSavingField(false);
    }
  };
  const deleteField = async (f) => {
    if (SYSTEM_FIELDS.has(f.field_name)) { toast.error(t("customFields.toasts.system_locked")); return; }
    if (!(await confirmAction({ title: t("customFields.delete.title", { name: fieldName(f) }), description: t("customFields.delete.body"), confirmText: t("customFields.delete.confirm_single") }))) return;
    try {
      await deleteFieldRecord(accountId, f.id);
      setFields(p => p.filter(x => x.id !== f.id));
      toast.success(t("customFields.toasts.deleted"));
    } catch (err) {
      toast.error(t("customFields.toasts.delete_failed"));
    }
  };
  const moveField = async (f) => {
    const typed = await promptText({ title: t("customFields.move.title", { name: fieldName(f) || t("customFields.move.field") }), label: t("customFields.move.folder"), description: t("customFields.move.body"), defaultValue: f.folder || "", required: false, confirmText: t("customFields.move.confirm") });
    if (typed === null) return;
    // A folder spelled a little differently is the one that exists, not a second one.
    const existing = folders.find(x => objectOf(x) === objectOf(f) && sameName(x.name, typed));
    try {
      const updated = await updateFieldRecord(accountId, f.id, { folder: existing ? existing.name : typed.trim() });
      setFields(p => p.map(x => x.id === f.id ? { ...x, ...updated } : x));
      toast.success(t("customFields.toasts.moved"));
    } catch (err) {
      toast.error(t("customFields.toasts.move_failed"));
    }
  };

  // "More options": export the fields (the selected ones, else everything the filters show) and delete the selected
  // ones. System fields are never deleted.
  const selectedFields = fields.filter(f => selected.includes(f.id));
  const deletableSelected = selectedFields.filter(f => !SYSTEM_FIELDS.has(f.field_name));
  const exportFields = () => {
    const list = selectedFields.length > 0 ? selectedFields : sortedFields;
    if (list.length === 0) { toast.error(t("customFields.toasts.nothing_to_export")); return; }
    const rows = [
      [t("customFields.csv.name"), t("customFields.csv.object"), t("customFields.csv.type"), t("customFields.csv.folder"), t("customFields.csv.key"), t("customFields.csv.options"), CREATED_LABEL],
      ...list.map(f => [
        fieldName(f),
        objectLabel(objectOf(f)),
        (FIELD_TYPE_LABELS[f.field_type || "text"] ? typeLabel(f.field_type || "text") : f.field_type) || "",
        f.folder || "",
        f.unique_key || "",
        (Array.isArray(f.options) ? f.options : []).join("; "),
        formatDate(f.created_date || f.created_at),
      ]),
    ];
    downloadCsvFile(toCsv(rows), "custom-fields.csv");
    toast.success(t("customFields.toasts.exported", { count: list.length }));
  };
  const deleteSelectedFields = async () => {
    const targets = deletableSelected;
    if (targets.length === 0) return;
    const skipped = selectedFields.length - targets.length;
    const ok = await confirmAction({
      title: t("customFields.bulk_delete.title", { count: targets.length }),
      description: skipped
        ? `${t("customFields.bulk_delete.body")} ${t("customFields.bulk_delete.system_kept", { count: skipped })}`
        : t("customFields.bulk_delete.body"),
      confirmText: targets.length === 1 ? t("customFields.delete.confirm_single") : t("customFields.delete.confirm_multiple"),
    });
    if (!ok) return;
    setBulkDeleting(true);
    const results = await Promise.allSettled(targets.map(f => deleteFieldRecord(accountId, f.id)));
    const deletedIds = targets.filter((_, i) => results[i].status === "fulfilled").map(f => f.id);
    setFields(p => p.filter(x => !deletedIds.includes(x.id)));
    setSelected(p => p.filter(id => !deletedIds.includes(id)));
    setBulkDeleting(false);
    const failed = targets.length - deletedIds.length;
    if (failed === 0) toast.success(t("customFields.toasts.bulk_deleted", { count: deletedIds.length }));
    else toast.error(deletedIds.length
      ? t("customFields.toasts.bulk_failed_some", { count: failed, deleted: deletedIds.length })
      : t("customFields.toasts.bulk_failed", { count: failed }));
  };

  const addOption = () => {
    if (newOption.trim()) {
      setForm(p => ((p.options || []).includes(newOption.trim()) ? p : { ...p, options: [...(p.options || []), newOption.trim()] }));
      setNewOption("");
    }
  };
  const removeOption = (idx) => setForm(p => ({ ...p, options: p.options.filter((_, i) => i !== idx) }));

  // Folder CRUD
  const openCreateFolder = () => {
    setEditingFolderId(null);
    setFolderForm({ name: "", object_type: objectTab === "All" ? "Contact" : objectTab });
    refusedFolder.clear();
    setShowFolderModal(true);
    refresh();
  };
  const openEditFolder = (f) => {
    setEditingFolderId(f.id);
    setFolderForm({ name: f.name || "", object_type: objectOf(f) });
    refusedFolder.clear();
    setShowFolderModal(true);
    refresh();
  };
  const closeFolderModal = () => {
    setShowFolderModal(false);
    setEditingFolderId(null);
    setFolderForm({ name: "", object_type: "Contact" });
    refusedFolder.clear();
  };
  const saveFolder = async () => {
    if (savingFolder) return;
    if (!folderForm.name.trim()) {
      refusedFolder.refuse(t("customFields.errors.folder_required"), folderForm.name, folderForm.object_type);
      folderNameRef.current?.focus();
      return;
    }
    if (folderError) { folderNameRef.current?.focus(); return; }
    setSavingFolder(true);
    try {
      const record = await saveFieldFolder({ accountId, id: editingFolderId, data: folderForm });
      if (editingFolderId) {
        setFolders(p => p.map(f => f.id === record.id ? { ...f, ...record } : f));
        toast.success(t("customFields.toasts.folder_updated"));
      } else {
        setFolders(p => [record, ...p.filter(f => f.id !== record.id)]);
        toast.success(t("customFields.toasts.folder_created"));
      }
      closeFolderModal();
    } catch (err) {
      if (isDuplicateError(err)) {
        refusedFolder.refuse(err.message, folderForm.name, folderForm.object_type);
        folderNameRef.current?.focus();
        refresh();
      } else {
        console.error(err);
        toast.error(userErrorMessage(err, t("customFields.toasts.folder_save_failed")));
        if (isGoneError(err)) refresh();
      }
    } finally {
      setSavingFolder(false);
    }
  };
  const deleteFolder = async (f) => {
    const count = fields.filter(x => (x.folder || "") === f.name && objectOf(x) === objectOf(f)).length;
    if (count > 0) {
      toast.error(t("customFields.toasts.folder_not_empty", { count }));
      return;
    }
    if (!(await confirmAction({ title: t("customFields.delete_folder.title", { name: f.name }), description: t("customFields.delete_folder.body"), confirmText: t("customFields.delete_folder.confirm") }))) return;
    try {
      await deleteFolderRecord(accountId, f.id);
      setFolders(p => p.filter(x => x.id !== f.id));
      toast.success(t("customFields.toasts.folder_deleted"));
    } catch (err) {
      toast.error(t("customFields.toasts.folder_delete_failed"));
    }
  };

  const folderOptions = folders
    .filter(f => objectTab === "All" || objectOf(f) === objectTab)
    .map(f => f.name);

  // The key the field will have: a field keeps its key until its name or object changes.
  const storedKey = editingField?.unique_key || editingField?.field_key;
  const formKey = storedKey && sameName(fieldName(editingField), form.field_name) && objectOf(editingField) === form.object_type
    ? storedKey
    : form.field_name.trim() ? customFieldKey(form.field_name, form.object_type) : "—";

  const visibleColCount = 3 + Object.values(columns).filter(Boolean).length; // checkbox + name + actions fixed + optional
  const totalColCount = 7;

  return (
    <div className="flex flex-col h-full min-h-0">
      <PageHeader
        className="pb-6"
        title={t("customFields.title")}
        description={t("customFields.description")}
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={openCreateFolder}>
              <FolderPlus aria-hidden="true" className="w-4 h-4" /> {t("customFields.actions.create_folder")}
            </Button>
            <Button type="button" size="sm" onClick={openCreateField}>
              <Plus aria-hidden="true" className="w-4 h-4" /> {t("customFields.actions.create_field")}
            </Button>
          </>
        }
      >
        <PageTabs
          value={objectTab}
          onChange={setObjectTab}
          items={OBJECT_TYPES.map(o => ({ key: o, label: objectLabel(o), count: o === "All" ? counts.All : counts[o] }))}
        />
      </PageHeader>

      {/* Main White Card */}
      <div className="flex-1 flex flex-col panel min-h-0 overflow-hidden">

        {/* View toggle + controls */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-4 py-3 border-b border-line gap-3 flex-shrink-0">
          <Segmented
            value={viewMode}
            onChange={setViewMode}
            items={[
              { key: "fields", label: <span className="inline-flex items-center gap-1.5">{t("customFields.view.fields")} <span className="tabular-nums text-ink-3">{counts[objectTab] ?? counts.All}</span></span> },
              { key: "folders", label: <span className="inline-flex items-center gap-1.5">{t("customFields.view.folders")} <span className="tabular-nums text-ink-3">{folderCounts[objectTab] ?? folderCounts.All}</span></span> },
            ]}
          />
          <div className="flex items-center flex-wrap gap-2">
            {selectedFields.length > 0 && viewMode === "fields" && (
              <span className="text-[12.5px] tabular-nums text-ink-3">{t("customFields.selected", { count: selectedFields.length })}</span>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button aria-label={t("customFields.more_options")} type="button" className="grid h-8 w-8 place-items-center border border-line rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink" title={t("customFields.more_options")}>
                  <MoreVertical aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuItem onSelect={exportFields} disabled={sortedFields.length === 0 && selectedFields.length === 0} className="cursor-pointer gap-2">
                  <Download aria-hidden="true" className="h-4 w-4 text-ink-3" />
                  {selectedFields.length > 0 ? t("customFields.export_selected", { count: selectedFields.length }) : t("customFields.export_all", { count: sortedFields.length })}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={deleteSelectedFields}
                  disabled={deletableSelected.length === 0 || bulkDeleting}
                  className="cursor-pointer gap-2 text-red-300 focus:text-red-300"
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                  {deletableSelected.length > 0 ? t("customFields.delete_selected", { count: deletableSelected.length }) : t("customFields.delete_selected_none")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Filters row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between px-4 py-2.5 border-b border-line gap-2 flex-shrink-0">
          <div className="flex items-center flex-wrap gap-2">
            {viewMode === "fields" ? (
              <>
                <FilterSelect
                  label={t("customFields.filters.field_type")} value={filterFieldType} onChange={setFilterFieldType}
                  options={[{ value: "all", label: t("customFields.filters.all") }, ...FIELD_TYPES.map(v => ({ value: v, label: typeLabel(v) }))]}
                />
                <FilterSelect
                  label={CREATED_LABEL} value={filterCreated} onChange={setFilterCreated}
                  options={[{ value: "all", label: t("customFields.filters.all") }, { value: "today", label: t("customFields.filters.today") }, { value: "7d", label: t("customFields.filters.last_7") }, { value: "30d", label: t("customFields.filters.last_30") }]}
                />
                <FilterSelect
                  label={t("customFields.filters.folder")} value={filterFolder} onChange={setFilterFolder}
                  options={[{ value: "all", label: t("customFields.filters.all") }, ...folderOptions.map(f => ({ value: f, label: f }))]}
                />
                <FilterSelect
                  label={t("customFields.filters.source")} value={filterSource} onChange={setFilterSource}
                  options={[{ value: "all", label: t("customFields.filters.all") }, { value: "system", label: t("customFields.filters.source_system") }, { value: "custom", label: t("customFields.filters.source_custom") }]}
                />
              </>
            ) : (
              <FilterSelect
                label={CREATED_LABEL} value={filterCreated} onChange={setFilterCreated}
                options={[{ value: "all", label: t("customFields.filters.all") }, { value: "today", label: t("customFields.filters.today") }, { value: "7d", label: t("customFields.filters.last_7") }, { value: "30d", label: t("customFields.filters.last_30") }]}
              />
            )}

            {/* Columns toggle */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowColumnsMenu(o => !o)}
                className="flex items-center gap-1.5 h-8 px-2.5 border border-line rounded-lg text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                title={t("customFields.columns.toggle")}
              >
                <Columns aria-hidden="true" className="w-3.5 h-3.5" />
                {t("customFields.columns.count", { visible: visibleColCount, total: totalColCount })}
              </button>
              {showColumnsMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowColumnsMenu(false)} />
                  <div className="absolute top-9 left-0 z-50 w-44 bg-surface-1 border border-line rounded-xl shadow-xl py-1.5">
                    <p className="px-3 py-1 text-[10px] font-semibold text-ink-3 uppercase">{t("customFields.columns.toggle")}</p>
                    {[
                      { key: "fieldType", label: t("customFields.columns.field_type") },
                      { key: "folder", label: t("customFields.columns.folder_name") },
                      { key: "key", label: t("customFields.columns.key") },
                      { key: "created", label: t("customFields.columns.created") },
                    ].map(col => (
                      <label key={col.key} className="flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-surface-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={columns[col.key]}
                          onChange={e => setColumns(p => ({ ...p, [col.key]: e.target.checked }))}
                          className="rounded text-primary h-3.5 w-3.5"
                        />
                        {col.label}
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 h-8 border border-line rounded-lg px-3 bg-surface-1 w-full sm:w-56 transition-colors hover:border-line-2 focus-within:ring-2 focus-within:ring-primary/60">
            <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 flex-shrink-0" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={viewMode === "fields" ? t("customFields.search.fields") : t("customFields.search.folders")}
              type="search" aria-label={t("common:actions.search")} className="text-[13px] text-ink outline-none bg-transparent flex-1 placeholder:text-ink-4"
            />
            {search && (
              <button aria-label={t("customFields.search.clear")} type="button" onClick={() => setSearch("")} className="text-ink-3 hover:text-ink">
                <X aria-hidden="true" className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Table area */}
        <div className="flex-1 overflow-auto min-h-0">
          {viewMode === "fields" ? (
            <table className="w-full text-[13px] border-collapse">
              <thead className="bg-surface-1 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="w-10 px-4 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={paginatedFields.length > 0 && selected.length === paginatedFields.length}
                      onChange={toggleAll}
                      className="rounded accent-primary h-4 w-4"
                    />
                  </th>
                  <SortHeader label={t("customFields.columns.field_name")} col="field_name" sortField={sortField} sortDir={sortDir} onSort={handleSort} />
                  {columns.fieldType && <SortHeader label={t("customFields.columns.field_type")} col="field_type" sortField={sortField} sortDir={sortDir} onSort={handleSort} />}
                  {columns.folder && <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{t("customFields.columns.folder_name")}</th>}
                  {columns.key && <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{t("customFields.columns.key")}</th>}
                  {columns.created && <SortHeader label={CREATED_LABEL} col="created_date" sortField={sortField} sortDir={sortDir} onSort={handleSort} />}
                  <th className="text-right px-4 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{t("customFields.columns.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  <tr><td colSpan={totalColCount} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2">
                      <div aria-hidden="true" className="w-5 h-5 border-2 border-ink-4 border-t-transparent rounded-full animate-spin" />
                      <p className="text-xs text-ink-3">{t("customFields.loading_fields")}</p>
                    </div>
                  </td></tr>
                ) : paginatedFields.length === 0 ? (
                  <tr><td colSpan={totalColCount} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2 text-ink-3">
                      <div className="mb-1 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><FolderIcon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" /></div>
                      <p className="text-[14px] font-semibold text-ink">{t("customFields.empty.fields_title")}</p>
                      <p className="text-[13px] text-ink-3">{t("customFields.empty.fields_body")}</p>
                    </div>
                  </td></tr>
                ) : paginatedFields.map(f => {
                  const isSystem = SYSTEM_FIELDS.has(f.field_name);
                  return (
                    <tr key={f.id} className="hover:bg-surface-2 transition-colors group">
                      <td className="px-4 py-2.5 text-center">
                        <input type="checkbox" checked={selected.includes(f.id)} onChange={() => toggleOne(f.id)} className="rounded accent-primary h-4 w-4" />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[13px] font-medium text-ink">{fieldName(f)}</span>
                          {isSystem && <Lock className="w-3 h-3 text-ink-3" title={t("customFields.system_field")} />}
                        </div>
                      </td>
                      {columns.fieldType && (
                        <td className="px-3 py-2.5 text-xs text-ink-3 whitespace-nowrap">
                          {FIELD_TYPE_LABELS[f.field_type || "text"] ? typeLabel(f.field_type || "text") : f.field_type}
                        </td>
                      )}
                      {columns.folder && (
                        <td className="px-3 py-2.5">
                          {f.folder ? (
                            <span className="inline-flex items-center gap-1 text-[11.5px] bg-surface-3 text-ink-2 border border-line-2 px-2 py-0.5 rounded-full font-medium">
                              <FolderIcon aria-hidden="true" className="w-3 h-3" /> {f.folder}
                            </span>
                          ) : <span className="text-ink-4 text-xs">—</span>}
                        </td>
                      )}
                      {columns.key && (
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <code className="text-[12px] font-mono text-ink-3 truncate max-w-[200px]">{f.unique_key}</code>
                            <button type="button" onClick={() => copyKey(f.unique_key, f.id)} className="p-1 rounded hover:bg-surface-3 text-ink-3 hover:text-ink" title={t("customFields.copy_key")}>
                              {copied === f.id ? <Check aria-hidden="true" className="w-3 h-3 text-emerald-400" /> : <Copy aria-hidden="true" className="w-3 h-3" />}
                            </button>
                          </div>
                        </td>
                      )}
                      {columns.created && (
                        <td className="px-3 py-2.5 text-xs text-ink-3 whitespace-nowrap">{formatDate(f.created_date || f.created_at)}</td>
                      )}
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button aria-label={t("common:actions.edit")} type="button" onClick={() => openEditField(f)} className="p-1.5 rounded text-ink-3 hover:text-primary hover:bg-surface-3" title={t("common:actions.edit")}>
                            <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                          <button aria-label={t("customFields.move.label")} type="button" onClick={() => moveField(f)} className="p-1.5 rounded text-ink-3 hover:text-primary hover:bg-surface-3" title={t("customFields.move.label")}>
                            <FolderIcon aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                          <button aria-label={isSystem ? t("customFields.system_field") : t("common:actions.delete")} type="button" onClick={() => deleteField(f)} disabled={isSystem} className="p-1.5 rounded text-ink-3 hover:text-red-400 hover:bg-red-500/10 disabled:opacity-30 disabled:cursor-not-allowed" title={isSystem ? t("customFields.system_field") : t("common:actions.delete")}>
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-[13px] border-collapse">
              <thead className="bg-surface-1 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="text-left px-4 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{t("customFields.columns.folder_name")}</th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{t("customFields.columns.field_count")}</th>
                  <th className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{CREATED_LABEL}</th>
                  <th className="text-right px-4 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap">{t("customFields.columns.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  <tr><td colSpan={4} className="text-center py-16 text-xs text-ink-3">{t("customFields.loading_folders")}</td></tr>
                ) : paginatedFolders.length === 0 ? (
                  <tr><td colSpan={4} className="text-center py-16">
                    <div className="flex flex-col items-center gap-2 text-ink-3">
                      <div className="mb-1 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><FolderIcon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" /></div>
                      <p className="text-sm font-medium text-ink">{t("customFields.empty.folders_title")}</p>
                      <p className="text-xs">{t("customFields.empty.folders_body")}</p>
                    </div>
                  </td></tr>
                ) : paginatedFolders.map(f => {
                  const count = fields.filter(x => (x.folder || "") === f.name && objectOf(x) === objectOf(f)).length;
                  return (
                    <tr key={f.id} className="hover:bg-blue-500/5 transition-colors">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-blue-500/10 text-blue-400">
                            <FolderIcon aria-hidden="true" className="w-3.5 h-3.5" />
                          </span>
                          <span className="text-[13px] font-medium text-ink">{f.name}</span>
                          <span className="text-[10px] text-ink-3 bg-surface-3 px-1.5 py-0.5 rounded-full">{objectLabel(objectOf(f))}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-sm text-ink font-medium">{count}</td>
                      <td className="px-3 py-2.5 text-xs text-ink-3 whitespace-nowrap">{formatDate(f.created_date || f.created_at)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button aria-label={t("common:actions.edit")} type="button" onClick={() => openEditFolder(f)} className="p-1.5 rounded text-ink-3 hover:text-primary hover:bg-surface-3" title={t("common:actions.edit")}>
                            <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                          <button aria-label={t("common:actions.delete")} type="button" onClick={() => deleteFolder(f)} className="p-1.5 rounded text-ink-3 hover:text-red-400 hover:bg-red-500/10" title={t("common:actions.delete")}>
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer pagination */}
        <Pagination
          className="flex-shrink-0"
          page={page}
          pageSize={pageSize}
          total={viewMode === "fields" ? sortedFields.length : filteredFolders.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          pageSizes={PAGE_SIZE_OPTIONS}
        />
      </div>

      {/* Field Modal */}
      {showFieldModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-md md:max-w-3xl shadow-lg border border-line max-h-[90vh] flex flex-col animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <h2 className="text-[13.5px] font-semibold text-ink">{editingField ? t("customFields.field_modal.edit_title") : t("customFields.field_modal.create_title")}</h2>
              <button aria-label={t("common:actions.close")} type="button" onClick={closeFieldModal} className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)]">
            <div className="px-5 py-4 space-y-3.5">
              <UniqueNameField
                ref={fieldNameRef}
                label={t("customFields.columns.field_name")}
                placeholder={t("customFields.field_modal.name_placeholder")}
                value={form.field_name}
                onChange={v => setForm(p => ({ ...p, field_name: v }))}
                error={fieldError}
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold mb-1 block text-ink">{t("customFields.field_modal.object")}</label>
                  <select
                    value={form.object_type}
                    onChange={e => setForm(p => ({ ...p, object_type: e.target.value, folder: "" }))}
                    className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                  >
                    {["Contact", "Opportunity", "Business"].map(o => <option key={o} value={o}>{objectLabel(o)}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold mb-1 block text-ink">{t("customFields.columns.field_type")}</label>
                  <select
                    value={form.field_type}
                    onChange={e => setForm(p => ({ ...p, field_type: e.target.value }))}
                    className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                  >
                    {FIELD_TYPES.map(v => <option key={v} value={v}>{typeLabel(v)}</option>)}
                  </select>
                </div>
              </div>

              {optionsKindOf(form.field_type) && (
                <div className="space-y-2">
                  <label htmlFor="cf-new-option" className="text-xs font-semibold block text-ink">{optionsKindOf(form.field_type) === "labels" ? t("customFields.field_modal.text_boxes") : t("customFields.field_modal.options")}</label>
                  <div className="flex gap-2">
                    <input
                      id="cf-new-option"
                      placeholder={optionsKindOf(form.field_type) === "labels" ? t("customFields.field_modal.add_box") : t("customFields.field_modal.add_option")}
                      value={newOption}
                      onChange={e => setNewOption(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && (e.preventDefault(), addOption())}
                      className="flex-1 border border-input rounded-lg px-3 py-1.5 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary"
                    />
                    <button type="button" onClick={addOption} className="px-3 py-1.5 bg-secondary text-secondary-foreground text-xs font-medium rounded-lg border border-line hover:bg-surface-3">{t("common:actions.add")}</button>
                  </div>
                  <div className="space-y-1">
                    {(form.options || []).map((opt, idx) => (
                      <div key={idx} className="flex items-center justify-between bg-surface-2 px-3 py-1.5 rounded-lg border border-line text-sm">
                        <span>{opt}</span>
                        <button aria-label={t("customFields.field_modal.remove_option", { option: opt })} type="button" onClick={() => removeOption(idx)} className="text-ink-3 hover:text-red-500"><X aria-hidden="true" className="w-3.5 h-3.5" /></button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">{t("customFields.filters.folder")}</label>
                <select
                  value={form.folder}
                  onChange={e => setForm(p => ({ ...p, folder: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                >
                  <option value="">{t("customFields.field_modal.no_folder")}</option>
                  {folders
                    .filter(f => objectOf(f) === form.object_type)
                    .map(f => <option key={f.id} value={f.name}>{f.name}</option>)}
                </select>
              </div>

              <div className="bg-surface-2 rounded-lg px-3 py-2 text-xs text-ink-3">
                <span className="font-semibold">{t("customFields.field_modal.key")}</span>{" "}
                <code className="text-ink">{formKey}</code>
              </div>

              <div>
                <label htmlFor="cf-description" className="text-xs font-semibold mb-1 block text-ink">{t("customFields.field_modal.description")}</label>
                <textarea
                  id="cf-description"
                  rows={2}
                  maxLength={MAX_HELP}
                  value={form.description}
                  onChange={e => setForm(p => ({ ...p, description: e.target.value.slice(0, MAX_HELP) }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1 resize-none"
                />
                <p className="mt-0.5 text-right text-[11px] tabular-nums text-ink-4">{form.description.length}/{MAX_HELP}</p>
              </div>

              {settingsOf(form.field_type).placeholder && (
                <div>
                  <label htmlFor="cf-placeholder" className="text-xs font-semibold mb-1 block text-ink">{t("customFields.field_modal.placeholder")}</label>
                  <input
                    id="cf-placeholder"
                    maxLength={MAX_HELP}
                    value={form.placeholder}
                    onChange={e => setForm(p => ({ ...p, placeholder: e.target.value }))}
                    className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                  />
                </div>
              )}

              {settingsOf(form.field_type).currency && (
                <div>
                  <label htmlFor="cf-currency" className="text-xs font-semibold mb-1 block text-ink">{t("customFields.field_modal.currency")}</label>
                  <input
                    id="cf-currency"
                    maxLength={3}
                    placeholder="INR"
                    value={form.currency}
                    onChange={e => setForm(p => ({ ...p, currency: e.target.value.toUpperCase() }))}
                    className="w-28 border border-input rounded-lg px-3 py-2 text-sm uppercase outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                  />
                </div>
              )}

              {settingsOf(form.field_type).files && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="cf-accept" className="text-xs font-semibold mb-1 block text-ink">{t("customFields.field_modal.accept")}</label>
                    {/* i18n-ignore: sample file extensions */}
                    <input id="cf-accept" placeholder=".pdf,.jpg" value={form.accept} onChange={e => setForm(p => ({ ...p, accept: e.target.value }))} className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1" />
                  </div>
                  <div>
                    <label htmlFor="cf-max-files" className="text-xs font-semibold mb-1 block text-ink">{t("customFields.field_modal.max_files")}</label>
                    <input id="cf-max-files" type="number" min={1} max={10} value={form.max_files} onChange={e => setForm(p => ({ ...p, max_files: e.target.value }))} className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1" />
                  </div>
                </div>
              )}

              {settingsOf(form.field_type).defaultValue && (
                <div>
                  <span id="cf-default-label" className="text-xs font-semibold mb-1 block text-ink">{t("customFields.field_modal.default_value")}</span>
                  <div aria-labelledby="cf-default-label">
                    <CustomFieldControl
                      id="cf-default"
                      cf={{ ...form, field_name: t("customFields.field_modal.default_value_name"), placeholder: "" }}
                      value={form.default_value ?? ""}
                      inputClassName="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                      onDraft={v => setForm(p => ({ ...p, default_value: v }))}
                      onCommit={v => setForm(p => ({ ...p, default_value: v }))}
                    />
                  </div>
                </div>
              )}

              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-2">
                <input type="checkbox" checked={form.required} onChange={e => setForm(p => ({ ...p, required: e.target.checked }))} className="h-4 w-4 accent-[#2563eb]" />
                {t("customFields.field_modal.required")}
              </label>
            </div>

            <aside aria-label={t("customFields.field_modal.preview")} className="border-t md:border-t-0 md:border-l border-line bg-surface-2/50 px-5 py-4">
              <p className="eyebrow mb-3">{t("customFields.field_modal.preview")}</p>
              <div className="rounded-lg border border-line bg-surface-1 p-3 space-y-1.5">
                <span className="block text-[13px] font-medium text-ink">
                  {form.field_name || t("customFields.columns.field_name")}{form.required && <span className="text-red-500"> *</span>}
                </span>
                <CustomFieldControl
                  id="cf-preview"
                  cf={form}
                  value={previewValue ?? form.default_value ?? ""}
                  inputClassName="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none bg-surface-1"
                  onDraft={setPreviewValue}
                  onCommit={setPreviewValue}
                />
                {form.description && <p className="text-[12px] text-ink-4">{form.description}</p>}
              </div>
              <p className="mt-3 text-[12px] text-ink-4">{t("customFields.field_modal.merge_tag")} <code className="text-ink">{formKey}</code></p>
            </aside>
            </div>
            <div className="px-5 py-3 border-t border-line flex items-center justify-end gap-2">
              <button type="button" onClick={closeFieldModal} className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3">{t("common:actions.cancel")}</button>
              <button type="button" onClick={saveField} disabled={savingField || Boolean(fieldError)} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed">{savingField ? t("common:status.saving") : editingField ? t("customFields.save_changes") : t("customFields.field_modal.create_title")}</button>
            </div>
          </div>
        </div>
      )}

      {/* Folder Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface-1 rounded-xl w-full max-w-sm shadow-lg border border-line animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <h2 className="text-[13.5px] font-semibold text-ink">{editingFolderId ? t("customFields.folder_modal.edit_title") : t("customFields.folder_modal.create_title")}</h2>
              <button aria-label={t("common:actions.close")} type="button" onClick={closeFolderModal} className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3.5">
              <UniqueNameField
                ref={folderNameRef}
                label={t("customFields.columns.folder_name")}
                placeholder={t("customFields.folder_modal.name_placeholder")}
                value={folderForm.name}
                onChange={v => setFolderForm(p => ({ ...p, name: v }))}
                error={folderError}
              />
              <div>
                <label className="text-xs font-semibold mb-1 block text-ink">{t("customFields.folder_modal.object_type")}</label>
                <select
                  value={folderForm.object_type}
                  onChange={e => setFolderForm(p => ({ ...p, object_type: e.target.value }))}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary bg-surface-1"
                >
                  {["Contact", "Opportunity", "Business"].map(o => <option key={o} value={o}>{objectLabel(o)}</option>)}
                </select>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-line flex items-center justify-end gap-2">
              <button type="button" onClick={closeFolderModal} className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3">{t("common:actions.cancel")}</button>
              <button type="button" onClick={saveFolder} disabled={savingFolder || Boolean(folderError)} className="px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed">{savingFolder ? t("common:status.saving") : editingFolderId ? t("customFields.save_changes") : t("customFields.folder_modal.create_title")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SortHeader({ label, col, sortField, sortDir, onSort }) {
  return (
    <th
      onClick={() => onSort(col)}
      className="text-left px-3 py-2.5 text-[12px] font-medium text-ink-3 whitespace-nowrap cursor-pointer hover:bg-surface-2 transition-colors select-none"
    >
      <div className="flex items-center gap-1.5">
        <span className={sortField === col ? "text-primary" : ""}>{label}</span>
        {sortField === col ? (
          sortDir === "asc" ? <ArrowUp aria-hidden="true" className="w-3 h-3 text-primary" /> : <ArrowDown aria-hidden="true" className="w-3 h-3 text-primary" />
        ) : (
          <ArrowUpDown aria-hidden="true" className="w-3 h-3 opacity-30" />
        )}
      </div>
    </th>
  );
}

function FilterSelect({ label, value, onChange, options }) {
  return (
    <div className="relative">
      <div className="flex items-center gap-1 h-8 border border-line rounded-lg pl-2.5 pr-7 bg-surface-1 text-[12.5px] transition-colors hover:border-line-2 focus-within:ring-2 focus-within:ring-primary/60">
        <Filter aria-hidden="true" className="w-3 h-3 text-ink-3" />
        <span className="text-ink-3">{label}:</span>
        <select
          value={value}
          onChange={e => onChange(e.target.value)}
          aria-label={label} className="outline-none bg-transparent font-medium text-ink cursor-pointer appearance-none"
        >
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
    </div>
  );
}