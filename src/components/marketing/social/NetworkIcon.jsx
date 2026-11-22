/**
 * Network marks for the Social Planner. The mark carries the brand colour; the tile behind it stays neutral (surface
 * ladder + hairline), as the design system asks for icon tiles.
 */
import { Facebook, Instagram, Linkedin, Youtube, AtSign } from "lucide-react";
import { cn } from "@/lib/utils";

const svg = (children) =>
  function Glyph({ className, ...props }) {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" {...props}>
        {children}
      </svg>
    );
  };

const TikTok = svg(
  <>
    <path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5" />
    <path d="M14 3c.4 2.6 2.4 4.6 5 5" />
  </>
);
const Pinterest = svg(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M10.5 20.5 12.6 12" />
    <path d="M9.4 14.3a3.6 3.6 0 1 1 3.2 1.7" />
  </>
);
const Bluesky = svg(
  <path d="M12 11.2C10.5 8.2 6.9 4.5 4.6 4.5 3 4.5 2.6 6.4 3.3 9c.7 2.7 2.8 3.4 5.3 3.3-2.4.6-4.6 2.1-2.6 4.5 2 2.2 4 .4 6-3 2 3.4 4 5.2 6 3 2-2.4-.2-3.9-2.6-4.5 2.5.1 4.6-.6 5.3-3.3.7-2.6.3-4.5-1.3-4.5-2.3 0-5.9 3.7-7.4 6.7Z" />
);
const GoogleG = svg(
  <>
    <path d="M20.5 12.2a8.5 8.5 0 1 1-2.5-6" />
    <path d="M20.5 12.2H12.5" />
  </>
);

export const NETWORK_ICON = {
  facebook: { Icon: Facebook, color: "#1877F2" },
  instagram: { Icon: Instagram, color: "#E4405F" },
  linkedin: { Icon: Linkedin, color: "#0A66C2" },
  tiktok: { Icon: TikTok, color: "currentColor" },
  youtube: { Icon: Youtube, color: "#FF0033" },
  pinterest: { Icon: Pinterest, color: "#E60023" },
  threads: { Icon: AtSign, color: "currentColor" },
  bluesky: { Icon: Bluesky, color: "#1185FE" },
  gbp: { Icon: GoogleG, color: "#4285F4" },
};

/** The network's mark alone (inline, e.g. on calendar chips). */
export function NetworkGlyph({ network, className }) {
  const m = NETWORK_ICON[network];
  if (!m) return null;
  const { Icon } = m;
  return <Icon aria-hidden="true" className={cn("h-4 w-4 text-ink", className)} style={m.color === "currentColor" ? undefined : { color: m.color }} />;
}

/** The mark on a neutral tile (landing cards, account rows). */
export function NetworkTile({ network, size = 44, className }) {
  return (
    <span
      className={cn("grid shrink-0 place-items-center rounded-xl border border-line bg-surface-2", className)}
      style={{ width: size, height: size }}
    >
      <NetworkGlyph network={network} className={size >= 40 ? "h-6 w-6" : "h-4 w-4"} />
    </span>
  );
}

/** An account's picture with its network's mark in the corner. */
export function AccountAvatar({ account, size = 32, className }) {
  const initials = String(account?.name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return (
    <span className={cn("relative inline-block shrink-0", className)} style={{ width: size, height: size }}>
      {account?.avatar_url ? (
        <img src={account.avatar_url} alt="" referrerPolicy="no-referrer" className="h-full w-full rounded-full border border-line object-cover" />
      ) : (
        <span className="grid h-full w-full place-items-center rounded-full border border-line bg-surface-3 text-[11px] font-semibold text-ink-2">{initials || "?"}</span>
      )}
      <span className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full border border-line bg-surface-1">
        <NetworkGlyph network={account?.network} className="h-2.5 w-2.5" />
      </span>
    </span>
  );
}
