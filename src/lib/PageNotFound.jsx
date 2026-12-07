import { BRAND } from "@/lib/brand";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, Compass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePageHead } from "@/hooks/usePageHead";
import { NOINDEX } from "@/lib/seo";
import { Trans, useTranslation } from "@/i18n/react";

export default function PageNotFound() {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation("lib");
  // A soft 404 (the SPA answers every URL): keep it out of search results and say so in the tab.
  usePageHead({ title: t("pageNotFound.head_title", { brand: BRAND.name }), description: "", path: location.pathname, robots: NOINDEX, canonical: false, image: "" }, location.pathname);

  return (
    <main className="min-h-screen bg-canvas flex items-center justify-center p-6">
      <div className="panel w-full max-w-md p-8 text-center">
        <div className="mx-auto mb-4 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
          <Compass aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
        </div>
        <p className="eyebrow">{t("pageNotFound.eyebrow")}</p>
        <h1 className="mt-1.5 text-[20px] font-semibold tracking-[-0.02em] text-ink">{t("pageNotFound.title")}</h1>
        <p className="mt-2 text-[13px] text-ink-3">
          <Trans t={t} i18nKey="pageNotFound.body" values={{ path: location.pathname }} components={{ path: <span className="font-mono text-ink-2 break-all" /> }} />
        </p>
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button variant="outline" onClick={() => navigate(-1)}>
            <ArrowLeft aria-hidden="true" /> {t("pageNotFound.back")}
          </Button>
          <Button variant="outline" asChild>
            <Link to="/">{t("pageNotFound.home")}</Link>
          </Button>
          <Button asChild>
            <Link to="/dashboard">{t("pageNotFound.dashboard")}</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
