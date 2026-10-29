import { Plus, Download } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function EmptyOpportunitiesState({
  onAddOpportunity,
  onImport
}) {
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 max-w-xl mx-auto text-center select-none animate-in fade-in duration-300">
      {/* SVG Illustration exactly matching GoHighLevel's cat at desk illustration */}
      <div className="w-72 h-48 sm:w-80 sm:h-52 mb-6 relative">
        <svg
          viewBox="0 0 360 220"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="w-full h-full"
        >
          {/* Bulletin Board on Wall */}
          <rect
            x="145"
            y="25"
            width="85"
            height="62"
            rx="4"
            fill="#F8FAFC"
            stroke="#CBD5E1"
            strokeWidth="1.5"
          />
          {/* Note 1 with text lines */}
          <rect x="151" y="31" width="16" height="20" rx="1" fill="#FFFFFF" stroke="#94A3B8" strokeWidth="1" />
          <line x1="154" y1="36" x2="164" y2="36" stroke="#94A3B8" strokeWidth="1" strokeLinecap="round" />
          <line x1="154" y1="40" x2="164" y2="40" stroke="#94A3B8" strokeWidth="1" strokeLinecap="round" />
          <line x1="154" y1="44" x2="160" y2="44" stroke="#94A3B8" strokeWidth="1" strokeLinecap="round" />

          {/* Yellow sticky note */}
          <rect x="171" y="32" width="13" height="13" rx="1" fill="#FEF08A" stroke="#FACC15" strokeWidth="1" />

          {/* Large orange note */}
          <rect x="188" y="33" width="18" height="18" rx="1" fill="#FED7AA" stroke="#FB923C" strokeWidth="1" />

          {/* Blue chart / list lines */}
          <line x1="151" y1="58" x2="178" y2="58" stroke="#93C5FD" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="151" y1="65" x2="174" y2="65" stroke="#93C5FD" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="151" y1="72" x2="182" y2="72" stroke="#93C5FD" strokeWidth="2.5" strokeLinecap="round" />

          {/* Small card with photo/badge */}
          <rect x="190" y="58" width="14" height="22" rx="1.5" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1" />
          <rect x="193" y="61" width="8" height="5" rx="0.5" fill="#93C5FD" />
          <line x1="193" y1="69" x2="201" y2="69" stroke="#94A3B8" strokeWidth="1" strokeLinecap="round" />
          <line x1="193" y1="73" x2="199" y2="73" stroke="#94A3B8" strokeWidth="1" strokeLinecap="round" />

          {/* Chair on Left */}
          <path
            d="M112 85 C112 65, 126 50, 134 50 L134 105 L112 105 Z"
            fill="#F8FAFC"
            stroke="#CBD5E1"
            strokeWidth="1.5"
          />
          <path d="M120 105 L120 148" stroke="#94A3B8" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M115 148 L125 148" stroke="#94A3B8" strokeWidth="1.5" strokeLinecap="round" />

          {/* Cat Under / Behind the Desk */}
          {/* Cat head */}
          <circle cx="178" cy="116" r="16" fill="#FFFFFF" stroke="#334155" strokeWidth="1.8" />
          {/* Left ear */}
          <polygon points="166,104 163,94 172,100" fill="#FFFFFF" stroke="#334155" strokeWidth="1.8" strokeLinejoin="round" />
          {/* Right ear */}
          <polygon points="184,100 193,94 190,104" fill="#FFFFFF" stroke="#334155" strokeWidth="1.8" strokeLinejoin="round" />
          {/* Eyes */}
          <circle cx="173" cy="114" r="1.5" fill="#334155" />
          <circle cx="183" cy="114" r="1.5" fill="#334155" />
          {/* Nose & Mouth */}
          <polygon points="178,118 176.5,116.5 179.5,116.5" fill="#334155" />
          <path d="M176 119 Q178 121 180 119" stroke="#334155" strokeWidth="1.2" fill="none" strokeLinecap="round" />
          {/* Whiskers */}
          <line x1="162" y1="116" x2="169" y2="117" stroke="#334155" strokeWidth="1" strokeLinecap="round" />
          <line x1="161" y1="119" x2="169" y2="119" stroke="#334155" strokeWidth="1" strokeLinecap="round" />
          <line x1="187" y1="117" x2="194" y2="116" stroke="#334155" strokeWidth="1" strokeLinecap="round" />
          <line x1="187" y1="119" x2="195" y2="119" stroke="#334155" strokeWidth="1" strokeLinecap="round" />
          {/* Paws on desk */}
          <ellipse cx="166" cy="128" rx="4" ry="3" fill="#FFFFFF" stroke="#334155" strokeWidth="1.5" />
          <ellipse cx="190" cy="128" rx="4" ry="3" fill="#FFFFFF" stroke="#334155" strokeWidth="1.5" />

          {/* Office Desk */}
          {/* Desk Top */}
          <rect
            x="122"
            y="126"
            width="112"
            height="7"
            rx="2"
            fill="#FFFFFF"
            stroke="#334155"
            strokeWidth="2"
          />
          {/* Left leg */}
          <line x1="130" y1="133" x2="130" y2="168" stroke="#334155" strokeWidth="2" strokeLinecap="round" />
          {/* Right leg */}
          <line x1="226" y1="133" x2="226" y2="168" stroke="#334155" strokeWidth="2" strokeLinecap="round" />
          {/* Horizontal crossbar */}
          <line x1="130" y1="148" x2="226" y2="148" stroke="#64748B" strokeWidth="1.5" />

          {/* Plant on Right */}
          {/* Pot */}
          <polygon points="252,156 248,168 262,168 258,156" fill="#F8FAFC" stroke="#94A3B8" strokeWidth="1.5" />
          {/* Leaves */}
          <path d="M255 156 Q252 145 248 142 Q253 147 255 156" fill="#E2E8F0" stroke="#94A3B8" strokeWidth="1.2" />
          <path d="M255 156 Q257 140 262 138 Q259 146 255 156" fill="#CBD5E1" stroke="#94A3B8" strokeWidth="1.2" />
          <path d="M255 156 Q262 148 266 148 Q261 152 255 156" fill="#E2E8F0" stroke="#94A3B8" strokeWidth="1.2" />

          {/* Ground shadow / floor line */}
          <line x1="105" y1="168" x2="275" y2="168" stroke="#F1F5F9" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </div>

      {/* Headline & Description */}
      <h3 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight mb-1.5">
        No opportunities yet
      </h3>
      <p className="text-xs sm:text-sm text-slate-500 max-w-sm mb-6 leading-relaxed">
        Add a opportunity to start tracking deals in this pipeline, or import existing data.
      </p>

      {/* Action Buttons */}
      <div className="flex items-center gap-3">
        <Button
          onClick={onAddOpportunity}
          className="bg-[#155eef] hover:bg-[#124bba] text-white text-xs sm:text-sm font-medium px-4 py-2 rounded-lg gap-1.5 shadow-xs cursor-pointer transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>Add opportunity</span>
        </Button>

        <Button
          variant="outline"
          onClick={onImport}
          className="bg-white hover:bg-slate-50 border-slate-200 text-slate-700 text-xs sm:text-sm font-medium px-4 py-2 rounded-lg gap-2 shadow-2xs cursor-pointer transition-colors"
        >
          <Download className="w-4 h-4 text-slate-600" />
          <span>Import</span>
        </Button>
      </div>
    </div>
  );
}
