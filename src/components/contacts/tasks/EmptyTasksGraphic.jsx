import React from "react";

export default function EmptyTasksGraphic({ className = "w-64 h-48" }) {
  return (
    <div className={`relative flex items-center justify-center select-none ${className}`}>
      <svg
        viewBox="0 0 320 220"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full"
      >
        {/* Wall Pinboard / Whiteboard */}
        <rect
          x="145"
          y="20"
          width="75"
          height="55"
          rx="2"
          stroke="#34343a"
          strokeWidth="1.5"
          fill="#f8fafc"
        />
        {/* Notes on board */}
        {/* Left top note 1 */}
        <rect x="150" y="25" width="16" height="12" rx="1" stroke="#8a8f98" strokeWidth="1" fill="#ffffff" />
        <line x1="153" y1="29" x2="163" y2="29" stroke="#34343a" strokeWidth="1" strokeLinecap="round" />
        <line x1="153" y1="33" x2="161" y2="33" stroke="#34343a" strokeWidth="1" strokeLinecap="round" />

        {/* Left top note 2 */}
        <rect x="170" y="25" width="16" height="12" rx="1" stroke="#8a8f98" strokeWidth="1" fill="#ffffff" />
        <line x1="173" y1="29" x2="183" y2="29" stroke="#34343a" strokeWidth="1" strokeLinecap="round" />
        <line x1="173" y1="33" x2="181" y2="33" stroke="#34343a" strokeWidth="1" strokeLinecap="round" />

        {/* Yellow sticky note */}
        <rect x="195" y="24" width="18" height="18" rx="1.5" fill="#fde047" stroke="#eab308" strokeWidth="1" />
        <line x1="198" y1="29" x2="210" y2="29" stroke="#ca8a04" strokeWidth="1" strokeLinecap="round" />
        <line x1="198" y1="33" x2="208" y2="33" stroke="#ca8a04" strokeWidth="1" strokeLinecap="round" />
        <line x1="198" y1="37" x2="206" y2="37" stroke="#ca8a04" strokeWidth="1" strokeLinecap="round" />

        {/* Blue lined note list below */}
        <line x1="152" y1="44" x2="180" y2="44" stroke="#60a5fa" strokeWidth="1.5" strokeLinecap="round" />
        <line x1="152" y1="48" x2="175" y2="48" stroke="#60a5fa" strokeWidth="1.5" strokeLinecap="round" />
        <line x1="152" y1="52" x2="178" y2="52" stroke="#60a5fa" strokeWidth="1.5" strokeLinecap="round" />

        {/* Blue post-it bottom right on board */}
        <rect x="198" y="47" width="14" height="22" rx="1" stroke="#93c5fd" strokeWidth="1" fill="#dbeafe" />
        <line x1="201" y1="52" x2="209" y2="52" stroke="#60a5fa" strokeWidth="1" strokeLinecap="round" />
        <line x1="201" y1="56" x2="208" y2="56" stroke="#60a5fa" strokeWidth="1" strokeLinecap="round" />
        <line x1="201" y1="60" x2="209" y2="60" stroke="#60a5fa" strokeWidth="1" strokeLinecap="round" />

        {/* Office Chair on Left */}
        <path
          d="M125 35 C115 35 110 45 110 65 L110 88 C110 93 113 97 122 97 L132 97"
          stroke="#8a8f98"
          strokeWidth="1.5"
          fill="none"
          strokeLinecap="round"
        />
        <path
          d="M110 80 C110 85 115 88 122 88 L133 88"
          stroke="#34343a"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        {/* Chair base */}
        <path d="M120 97 L120 120" stroke="#8a8f98" strokeWidth="1.5" strokeLinecap="round" />

        {/* Plant on right floor */}
        <path d="M228 140 L234 125 M234 140 L239 123 M237 140 L243 128" stroke="#8a8f98" strokeWidth="1.2" strokeLinecap="round" />
        <path
          d="M225 140 L228 152 C228 153 229 154 231 154 L240 154 C242 154 243 153 243 152 L246 140 Z"
          fill="#23252a"
          stroke="#8a8f98"
          strokeWidth="1.5"
        />

        {/* Desk Outline */}
        {/* Table top surface */}
        <rect
          x="115"
          y="78"
          width="110"
          height="6"
          rx="1"
          fill="#ffffff"
          stroke="#8a8f98"
          strokeWidth="2"
        />
        {/* Desk horizontal support bar */}
        <line x1="119" y1="89" x2="221" y2="89" stroke="#8a8f98" strokeWidth="1.5" />
        {/* Desk Left Legs */}
        <line x1="120" y1="84" x2="120" y2="155" stroke="#8a8f98" strokeWidth="2" strokeLinecap="round" />
        <line x1="125" y1="84" x2="125" y2="155" stroke="#8a8f98" strokeWidth="1.5" strokeLinecap="round" />
        {/* Desk Right Legs */}
        <line x1="215" y1="84" x2="215" y2="155" stroke="#8a8f98" strokeWidth="1.5" strokeLinecap="round" />
        <line x1="220" y1="84" x2="220" y2="155" stroke="#8a8f98" strokeWidth="2" strokeLinecap="round" />
        {/* Feet */}
        <line x1="117" y1="155" x2="128" y2="155" stroke="#8a8f98" strokeWidth="2" strokeLinecap="round" />
        <line x1="212" y1="155" x2="223" y2="155" stroke="#8a8f98" strokeWidth="2" strokeLinecap="round" />

        {/* Cute Cartoon Cat hanging from the desk */}
        {/* Cat Front Paws (curling over the desk edge) */}
        <path
          d="M152 76 C152 74 154 73 156 73 C158 73 160 74 160 76 L160 81 L152 81 Z"
          fill="#ffffff"
          stroke="#d0d6e0"
          strokeWidth="1.8"
        />
        <path
          d="M174 76 C174 74 176 73 178 73 C180 73 182 74 182 76 L182 81 L174 81 Z"
          fill="#ffffff"
          stroke="#d0d6e0"
          strokeWidth="1.8"
        />

        {/* Cat Head */}
        <path
          d="M155 77 C152 72 153 62 158 60 C160 59 162 61 163 62 C165 61 170 61 172 62 C173 61 175 59 177 60 C182 62 183 72 180 77"
          fill="#ffffff"
          stroke="#d0d6e0"
          strokeWidth="1.8"
        />

        {/* Cat Ears */}
        {/* Left Ear */}
        <path d="M155 68 L154 58 L163 64" fill="#ffffff" stroke="#d0d6e0" strokeWidth="1.8" strokeLinejoin="round" />
        {/* Right Ear */}
        <path d="M172 64 L181 58 L180 68" fill="#ffffff" stroke="#d0d6e0" strokeWidth="1.8" strokeLinejoin="round" />

        {/* Cat Eyes */}
        <ellipse cx="162" cy="70" rx="1.5" ry="2" fill="#d0d6e0" />
        <ellipse cx="173" cy="70" rx="1.5" ry="2" fill="#d0d6e0" />

        {/* Cat Nose & Mouth */}
        <polygon points="167,73 168.5,75 165.5,75" fill="#d0d6e0" />
        <path d="M165.5 76 Q167 78 168.5 76" stroke="#d0d6e0" strokeWidth="1.2" fill="none" strokeLinecap="round" />

        {/* Whiskers */}
        <line x1="153" y1="71" x2="159" y2="72" stroke="#d0d6e0" strokeWidth="1.2" strokeLinecap="round" />
        <line x1="153" y1="74" x2="159" y2="74" stroke="#d0d6e0" strokeWidth="1.2" strokeLinecap="round" />
        <line x1="176" y1="72" x2="182" y2="71" stroke="#d0d6e0" strokeWidth="1.2" strokeLinecap="round" />
        <line x1="176" y1="74" x2="182" y2="74" stroke="#d0d6e0" strokeWidth="1.2" strokeLinecap="round" />

        {/* Cat Body (hanging below desk) */}
        <path
          d="M158 84 C155 92 156 108 164 114 C172 118 178 114 182 105 C184 96 182 84 177 84"
          fill="#ffffff"
          stroke="#d0d6e0"
          strokeWidth="1.8"
        />

        {/* Cat Back Paws / Hind Legs */}
        <path
          d="M162 106 C158 106 156 109 157 112 C158 115 162 116 166 114"
          fill="#ffffff"
          stroke="#d0d6e0"
          strokeWidth="1.8"
        />

        {/* Cat Tail curling down and around */}
        <path
          d="M178 108 C185 114 186 123 181 127 C176 130 171 125 174 120"
          stroke="#d0d6e0"
          strokeWidth="2.2"
          strokeLinecap="round"
          fill="none"
        />
      </svg>
    </div>
  );
}
