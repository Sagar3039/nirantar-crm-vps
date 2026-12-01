import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

/**
 * The Inasuitcase suitcase mark (same drawing as public/favicon.svg and BRAND_MARK_PATHS in src/lib/brand.js).
 * Fixed colours, so it reads the same on the light and dark themes. Decorative unless `title` is given.
 */
export function BrandMark({ size = 24, title = "", className = "" }) {
  const { mark, markInk } = BRAND.colors;
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      className={cn("flex-shrink-0", className)}
      role={title ? "img" : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
      data-brand-mark=""
    >
      <path d="M11.5 10V7.5A3.5 3.5 0 0 1 15 4h2a3.5 3.5 0 0 1 3.5 3.5V10" fill="none" stroke={mark} strokeWidth="3" />
      <rect x="3" y="9" width="26" height="20" rx="5.5" fill={mark} />
      <circle cx="16" cy="14.3" r="2.2" fill={markInk} />
      <rect x="14.2" y="18.6" width="3.6" height="6.8" rx="1.8" fill={markInk} />
    </svg>
  );
}

/** Mark + "Inasuitcase" in the current ink colour: the product's logo in the app (sidebar, login, status page). */
export function BrandLockup({ size = 24, className = "", textClassName = "" }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2", className)}>
      <BrandMark size={size} />
      <span className={cn("truncate font-semibold tracking-[-0.02em] text-ink", textClassName)}>{BRAND.name}</span>
    </span>
  );
}
