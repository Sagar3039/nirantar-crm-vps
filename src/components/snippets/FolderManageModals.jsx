import { useState } from "react";
import { X, Folder, FolderPlus } from "lucide-react";
import { toast } from "sonner";

export function NewFolderModal({ open, onClose, onSave }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!name.trim()) return toast.error("Folder name is required");
    setSaving(true);
    try {
      await onSave(name.trim());
      setName("");
      onClose();
    } catch (err) {
      console.error("Create folder error:", err);
      toast.error("Failed to create folder");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 animate-in fade-in duration-100">
      <div className="bg-surface-1 rounded-xl shadow-xl border border-line w-full max-w-md overflow-hidden">
        <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
          <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
            <FolderPlus aria-hidden="true" className="w-4 h-4 text-blue-400" />
            Create Folder
          </h3>
          <button aria-label="Close" type="button" onClick={onClose} className="p-1 rounded text-ink-3 hover:text-ink-2">
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-ink-2 mb-1">
              Folder Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Sales Follow-ups, Support Canned Replies"
              className="w-full px-3 py-2 text-sm border border-line-2 rounded-lg outline-none focus:border-blue-600"
              autoFocus
              required
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 border border-line-2 rounded-lg text-xs font-semibold text-ink-2 hover:bg-surface-2"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? "Creating…" : "Create Folder"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function MoveToFolderModal({ open, onClose, onMove, folders = [], snippetCount = 1 }) {
  const [selectedFolder, setSelectedFolder] = useState("");
  const [moving, setMoving] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e?.preventDefault();
    setMoving(true);
    try {
      await onMove(selectedFolder);
      onClose();
    } catch (err) {
      console.error("Move snippet error:", err);
      toast.error("Failed to move snippet");
    } finally {
      setMoving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 animate-in fade-in duration-100">
      <div className="bg-surface-1 rounded-xl shadow-xl border border-line w-full max-w-md overflow-hidden">
        <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
          <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
            <Folder aria-hidden="true" className="w-4 h-4 text-blue-400" />
            Move {snippetCount} Snippet{snippetCount > 1 ? "s" : ""} to Folder
          </h3>
          <button aria-label="Close" type="button" onClick={onClose} className="p-1 rounded text-ink-3 hover:text-ink-2">
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-ink-2 mb-1">Select Destination Folder</label>
            <select
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-line-2 rounded-lg outline-none focus:border-blue-600 bg-surface-1"
            >
              <option value="">No Folder (Root level)</option>
              {folders.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 border border-line-2 rounded-lg text-xs font-semibold text-ink-2 hover:bg-surface-2"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={moving}
              className="px-4 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
            >
              {moving ? "Moving…" : "Move"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
