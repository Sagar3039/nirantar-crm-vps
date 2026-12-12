import { useLocation } from "react-router-dom";
import PageSkeleton, { ShellSkeleton } from "@/components/PageSkeleton";
import { pageKey } from "@/lib/pageShapes";
import { isMarketingPath } from "@/lib/publicPaths";
import { Suspense } from "react";

/** Shown while a page's code is being downloaded. `fullScreen` is for routes outside any layout (login, public pages). */
export default function PageLoader({ fullScreen = false }) {
  const { pathname } = useLocation();
  if (!fullScreen) return <PageSkeleton path={pathname} />;
  // The website: plain ground for a moment, not the outline of a sign-in card.
  return isMarketingPath(pathname) ? <div className="fixed inset-0 bg-canvas" /> : <ShellSkeleton path={pathname} />;
}

/**
 * Around the pages of a layout. Opening a different page shows its skeleton at once; another view of the same page
 * (a tab, a record inside it) keeps what is on screen.
 */
export function PageArea({ children }) {
  const { pathname } = useLocation();
  return <Suspense key={pageKey(pathname)} fallback={<PageSkeleton path={pathname} />}>{children}</Suspense>;
}
