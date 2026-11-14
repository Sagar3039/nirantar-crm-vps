import { useState, useRef, useEffect } from "react";
import { Smile } from "lucide-react";
import { cn } from "@/lib/utils";

const EMOJI_GROUPS = [
  {
    name: "Smileys",
    emojis: ["😀", "😃", "😄", "😁", "😆", "😅", "😂", "🤣", "😊", "😇", "🙂", "🙃", "😉", "😌", "😍", "🥰", "😘", "😗", "😋", "😛", "😜", "🤪", "🤨", "🧐", "🤓", "😎", "🤩", "🥳"]
  },
  {
    name: "Gestures",
    emojis: ["👍", "👎", "👌", "✌️", "🤞", "🤟", "🤘", "🤙", "👈", "👉", "👆", "🖕", "👇", "☝️", "👋", "🤚", "🖐️", "✋", "🖖", "👏", "🙌", "👐", "🤲", "🤝", "🙏"]
  },
  {
    name: "Hearts & Objects",
    emojis: ["❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🤎", "💔", "❣️", "💕", "💞", "💓", "💗", "💖", "💘", "💝", "🔥", "✨", "⭐", "🌟", "💡", "🎉", "🎊", "🚀", "📞", "📱", "📧", "💼"]
  }
];

export default function EmojiPickerDropdown({ onSelect, className }) {
  const [open, setOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState(0);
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

  return (
    <div className={cn("relative inline-block", className)} ref={dropdownRef}>
      <button aria-label="Insert Emoji"
        type="button"
        onClick={() => setOpen(!open)}
        title="Insert Emoji"
        className={cn(
          "p-1.5 rounded hover:bg-surface-3 text-ink-2 transition-colors cursor-pointer",
          open && "bg-surface-3 text-blue-400"
        )}
      >
        <Smile aria-hidden="true" className="w-4 h-4" />
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1.5 w-64 bg-surface-1 rounded-xl shadow-xl border border-line z-50 overflow-hidden text-xs animate-in fade-in zoom-in-95 duration-100">
          <div className="flex border-b border-line bg-surface-2/50 px-2 py-1 gap-1">
            {EMOJI_GROUPS.map((g, idx) => (
              <button
                key={g.name}
                type="button"
                onClick={() => setActiveGroup(idx)}
                className={cn(
                  "px-2 py-1 text-[11px] font-medium rounded transition-colors",
                  activeGroup === idx
                    ? "bg-surface-1 text-blue-400 font-semibold"
                    : "text-ink-3 hover:text-ink-2"
                )}
              >
                {g.name}
              </button>
            ))}
          </div>

          <div className="p-2.5 max-h-48 overflow-y-auto grid grid-cols-7 gap-1">
            {EMOJI_GROUPS[activeGroup].emojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  onSelect(emoji);
                  setOpen(false);
                }}
                className="w-7 h-7 flex items-center justify-center text-lg hover:bg-surface-3 rounded transition-transform active:scale-90"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
