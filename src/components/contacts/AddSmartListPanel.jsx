import { useState } from "react";
import { X, Pencil, SlidersHorizontal, ArrowUpDown, LayoutGrid, Copy, Upload, Share2, Trash2, ChevronRight } from "lucide-react";

const DISABLED_ROWS = [
  { label: "Duplicate", icon: Copy },
  { label: "Export", icon: Upload },
  { label: "Sharing & permissions", icon: Share2 },
  { label: "Delete list", icon: Trash2 },
];

export default function AddSmartListPanel({ name, setName, status, setStatus, onSave, onClose }) {
  const [openSection, setOpenSection] = useState(null);

  const toggle = (key) => setOpenSection(prev => (prev === key ? null : key));

  return (
    <div className="fixed inset-0 z-50 flex animate-in fade-in duration-200">
      <div onClick={onClose} className="flex-1 bg-black/40 backdrop-blur-[2px]" />
      <div className="w-[340px] bg-white h-full shadow-2xl flex flex-col border-l border-border animate-in slide-in-from-right duration-300">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="text-lg font-semibold text-foreground">Add smart list</h2>
          <button type="button" onClick={onClose} className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-1">
          <div className="flex items-center gap-2 border-2 border-primary rounded-lg px-3 py-2.5 mb-3">
            <Pencil className="w-4 h-4 text-muted-foreground flex-shrink-0" />
            <input
              autoFocus
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="New smart list"
              className="flex-1 text-sm outline-none bg-transparent placeholder:text-muted-foreground"
            />
          </div>

          <div>
            <button
              type="button"
              onClick={() => toggle("filters")}
              className="w-full flex items-center gap-3 px-2 py-3 rounded-lg hover:bg-muted transition-colors"
            >
              <SlidersHorizontal className="w-4 h-4 text-muted-foreground" />
              <span className="text-sm font-medium text-foreground">Filters</span>
              <ChevronRight className="w-4 h-4 text-muted-foreground ml-auto" />
            </button>
            {openSection === "filters" && (
              <div className="px-2 pb-3">
                <label className="text-xs font-semibold mb-1 block text-muted-foreground">Contact status</label>
                <select
                  value={status}
                  onChange={e => setStatus(e.target.value)}
                  className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
                >
                  <option value="all">All Statuses</option>
                  <option value="lead">Leads Only</option>
                  <option value="prospect">Prospects Only</option>
                  <option value="customer">Customers Only</option>
                  <option value="churned">Churned Only</option>
                </select>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 px-2 py-3 rounded-lg opacity-40 cursor-not-allowed">
            <ArrowUpDown className="w-4 h-4 text-muted-foreground" />
            <span className="text-sm font-medium text-foreground">Sort by</span>
            <ChevronRight className="w-4 h-4 text-muted-foreground ml-auto" />
          </div>

          <div className="flex items-center gap-3 px-2 py-3 rounded-lg opacity-40 cursor-not-allowed">
            <LayoutGrid className="w-4 h-4 text-muted-foreground" />
            <span className="text-sm font-medium text-foreground">Fields</span>
            <ChevronRight className="w-4 h-4 text-muted-foreground ml-auto" />
          </div>

          <div className="pt-2 mt-2 border-t border-border space-y-1">
            {DISABLED_ROWS.map(({ label, icon: Icon }) => (
              <div key={label} className="flex items-center gap-3 px-2 py-3 rounded-lg opacity-40 cursor-not-allowed">
                <Icon className="w-4 h-4 text-muted-foreground" />
                <span className="text-sm font-medium text-foreground">{label}</span>
                <ChevronRight className="w-4 h-4 text-muted-foreground ml-auto" />
              </div>
            ))}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium border border-border rounded-lg hover:bg-muted"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onSave}
            className="px-5 py-2 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90"
          >
            Create
          </button>
        </div>
      </div>
    </div>
  );
}