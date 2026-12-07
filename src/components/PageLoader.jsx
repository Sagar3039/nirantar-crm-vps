import { useTranslation } from "@/i18n/react";

/** Shown while a page's code is being downloaded. `fullScreen` is for routes outside any layout (login, public pages). */
export default function PageLoader({ fullScreen = false }) {
  const { t } = useTranslation("common");
  const spinner = <div className="h-7 w-7 animate-spin rounded-full border-4 border-line-2 border-t-blue-600" role="status" aria-label={t("status.loading_plain")} />;
  if (fullScreen) return <div className="fixed inset-0 flex items-center justify-center bg-surface-1"><div className="h-8 w-8 animate-spin rounded-full border-4 border-line-2 border-t-blue-500" role="status" aria-label={t("status.loading_plain")} /></div>;
  return <div className="flex h-full min-h-[50vh] items-center justify-center">{spinner}</div>;
}
