import { useState, useRef, useEffect } from "react";
import { Tag, Search, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

const MERGE_TAG_CATEGORIES = [
  {
    category: "Contact",
    tags: [
      { label: "First Name", tag: "{{contact.first_name}}" },
      { label: "Last Name", tag: "{{contact.last_name}}" },
      { label: "Full Name", tag: "{{contact.name}}" },
      { label: "Email", tag: "{{contact.email}}" },
      { label: "Phone", tag: "{{contact.phone}}" },
      { label: "Business Name", tag: "{{contact.company_name}}" },
      { label: "Address", tag: "{{contact.address}}" },
      { label: "City", tag: "{{contact.city}}" },
      { label: "State", tag: "{{contact.state}}" },
      { label: "Postal Code", tag: "{{contact.postal_code}}" }
    ]
  },
  {
    category: "User / Agent",
    tags: [
      { label: "User Full Name", tag: "{{user.name}}" },
      { label: "User First Name", tag: "{{user.first_name}}" },
      { label: "User Last Name", tag: "{{user.last_name}}" },
      { label: "User Email", tag: "{{user.email}}" },
      { label: "User Phone", tag: "{{user.phone}}" }
    ]
  },
  {
    category: "Account / Location",
    tags: [
      { label: "Location Name", tag: "{{location.name}}" },
      { label: "Location Email", tag: "{{location.email}}" },
      { label: "Location Phone", tag: "{{location.phone}}" },
      { label: "Location Address", tag: "{{location.address}}" },
      { label: "Location Website", tag: "{{location.website}}" }
    ]
  },
  {
    category: "Appointment",
    tags: [
      { label: "Start Date/Time", tag: "{{appointment.start_time}}" },
      { label: "Date", tag: "{{appointment.date}}" },
      { label: "Calendar Title", tag: "{{appointment.title}}" }
    ]
  },
  {
    category: "Date & Time",
    tags: [
      { label: "Current Date", tag: "{{right_now.date}}" },
      { label: "Current Time", tag: "{{right_now.time}}" },
      { label: "Current Year", tag: "{{right_now.year}}" }
    ]
  }
];

export default function CustomValuesDropdown({ onSelect, className }) {
  const [open, setOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState("Contact");
  const [search, setSearch] = useState("");
  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    if (open) {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [open]);

  const allTags = MERGE_TAG_CATEGORIES.flatMap((c) =>
    c.tags.map((t) => ({ ...t, category: c.category }))
  );

  const filteredTags = search.trim()
    ? allTags.filter(
        (t) =>
          t.label.toLowerCase().includes(search.toLowerCase()) ||
          t.tag.toLowerCase().includes(search.toLowerCase())
      )
    : MERGE_TAG_CATEGORIES.find((c) => c.category === activeCategory)?.tags || [];

  return (
    <div className={cn("relative inline-block", className)} ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        title="Insert Custom Value / Merge Tag"
        className={cn(
          "p-1.5 rounded hover:bg-slate-100 text-slate-600 transition-colors cursor-pointer",
          open && "bg-slate-100 text-blue-600"
        )}
      >
        <Tag className="w-4 h-4" />
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1.5 w-72 bg-white rounded-xl shadow-xl border border-slate-200 z-50 overflow-hidden text-xs animate-in fade-in zoom-in-95 duration-100">
          <div className="p-2 border-b border-slate-100 bg-slate-50/50">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search custom values..."
                className="w-full pl-8 pr-2 py-1 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                autoFocus
              />
            </div>
          </div>

          {!search.trim() && (
            <div className="flex border-b border-slate-100 bg-slate-50/30 overflow-x-auto scrollbar-none px-1">
              {MERGE_TAG_CATEGORIES.map((c) => (
                <button
                  key={c.category}
                  type="button"
                  onClick={() => setActiveCategory(c.category)}
                  className={cn(
                    "px-2.5 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors border-b-2",
                    activeCategory === c.category
                      ? "text-blue-600 border-blue-600 font-semibold"
                      : "text-slate-500 border-transparent hover:text-slate-700"
                  )}
                >
                  {c.category}
                </button>
              ))}
            </div>
          )}

          <div className="max-h-56 overflow-y-auto p-1 divide-y divide-slate-50">
            {filteredTags.length === 0 ? (
              <p className="p-4 text-center text-slate-400 text-xs">No matching values</p>
            ) : (
              filteredTags.map((item) => (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => {
                    onSelect(item.tag);
                    setOpen(false);
                    setSearch("");
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-blue-50 hover:text-blue-700 flex items-center justify-between group transition-colors"
                >
                  <div>
                    <p className="font-semibold text-slate-800 group-hover:text-blue-700">
                      {item.label}
                    </p>
                    <p className="text-[10px] text-slate-400 font-mono mt-0.5">{item.tag}</p>
                  </div>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-blue-500 opacity-0 group-hover:opacity-100 transition-opacity" />
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
