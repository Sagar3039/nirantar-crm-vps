/**
 * Renders a page's section tree. Used by the public /s/... page and by the editor canvas (with `editor`),
 * so what you edit is exactly what visitors get. Colours come from the site theme and each section's style.
 */
import { useEffect, useState } from "react";
import FormRenderer from "./FormRenderer";
import { fetchPublicForm } from "./publicApi";
import { fontCss, resolveLink, safeImage, sectionDef, videoEmbedUrl } from "./blockLibrary";
import { useTranslation } from "@/i18n/react";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";

const PAD = {
  none: "py-0",
  sm: "py-8",
  md: "py-12",
  lg: "py-16",
  xl: "py-20",
};
const PAD_MD = { none: "", sm: "md:py-10", md: "md:py-16", lg: "md:py-20", xl: "md:py-28" };
const WIDTH = { narrow: "max-w-2xl", normal: "max-w-5xl", wide: "max-w-7xl" };

function readableOn(hex) {
  const h = String(hex || "").replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
  const n = parseInt(full || "000000", 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? "#0f172a" : "#ffffff";
}

/** #rgb / #rrggbb + alpha byte -> #rrggbbaa (falls back to a neutral hairline for anything else). */
function alpha(hex, aa) {
  const h = String(hex || "").replace("#", "");
  const full = h.length === 3 || h.length === 4 ? h.slice(0, 3).split("").map((c) => c + c).join("") : h.slice(0, 6);
  return /^[0-9a-fA-F]{6}$/.test(full) ? `#${full}${aa}` : `rgba(127,127,127,0.2)`;
}

function Paragraphs({ text, className = "" }) {
  const parts = String(text || "").split(/\n\s*\n/).filter((p) => p.trim());
  return parts.map((p, i) => <p key={i} className={`whitespace-pre-line ${className}`}>{p}</p>);
}

function CtaButton({ text, link, ctx, accent, size = "md", variant = "solid" }) {
  if (!text) return null;
  const href = resolveLink(link, ctx);
  const cls = `inline-flex items-center justify-center rounded-lg font-semibold transition-[opacity,transform] hover:opacity-90 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${size === "lg" ? "px-6 py-3 text-[16px]" : "px-5 py-2.5 text-[15px]"}`;
  const style = variant === "solid"
    ? { background: accent, color: readableOn(accent), outlineColor: accent }
    : { border: `1px solid ${accent}`, color: accent, outlineColor: accent };
  if (!href) return <span className={cls} style={style}>{text}</span>;
  const external = /^https?:/i.test(href) && typeof window !== "undefined" && !href.startsWith(window.location.origin);
  return <a href={href} className={cls} style={style} {...(external ? { rel: "noopener" } : {})}>{text}</a>;
}

/**
 * Setup hints (a section not filled in yet, the editor overlay): in the CRM user's language inside the editor; on the
 * published page they stay English, like every text visitors see, until sites get a language of their own.
 */
function useBuilderText(preview) {
  const { t, i18n } = useTranslation("sites");
  return preview ? t : i18n.getFixedT("en", "sites");
}

function Countdown({ target, expired, accent, preview }) {
  const t = useBuilderText(preview);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const end = new Date(target || "").getTime();
  if (!Number.isFinite(end)) return <p className="opacity-70">{t("renderer.countdown_unset")}</p>;
  const left = Math.max(0, end - now);
  if (!left) return <p className="text-[18px] font-medium">{expired}</p>;
  // Shown to visitors: English until sites get their own language. i18n-ignore
  const parts = [
    ["Days", Math.floor(left / 86400000)],
    ["Hours", Math.floor((left % 86400000) / 3600000)],
    ["Minutes", Math.floor((left % 3600000) / 60000)],
    ["Seconds", Math.floor((left % 60000) / 1000)],
  ];
  return (
    <div className="inline-flex gap-3" role="timer" aria-live="off">
      {parts.map(([label, v]) => (
        <div key={label} className="min-w-[68px] rounded-lg px-3 py-2 text-center" style={{ border: `1px solid ${alpha(accent, "40")}` }}>
          <div className="text-[28px] font-semibold tabular-nums leading-9">{String(v).padStart(2, "0")}</div>
          <div className="text-[12px] uppercase tracking-wide opacity-70">{label}</div>
        </div>
      ))}
    </div>
  );
}

function EmbeddedForm({ formId, accountId, forms, ctx, afterSubmit }) {
  const t = useBuilderText(ctx.preview);
  const local = forms?.[formId];
  const [state, setState] = useState({ form: local || null, error: "" });
  useEffect(() => {
    if (local) { setState({ form: local, error: "" }); return undefined; }
    if (!formId || !accountId) return undefined;
    const ctrl = new AbortController();
    fetchPublicForm(accountId, formId, { signal: ctrl.signal })
      .then((form) => setState({ form, error: "" }))
      .catch((err) => { if (err.name !== "AbortError") setState({ form: null, error: err.message }); });
    return () => ctrl.abort();
  }, [formId, accountId, local]);
  if (!formId) return <p className="rounded-lg border border-dashed p-6 text-center opacity-70">{t("renderer.choose_form")}</p>;
  if (state.error) return <p className="rounded-lg border border-dashed p-6 text-center opacity-70">{state.error}</p>;
  if (!state.form) {
    // On the customer's own colours: a neutral grey, and no sheen (that one has the CRM's colours).
    return (
      <SkeletonGroup label="Loading form…" /* i18n-ignore: visitors */ className="flex flex-col gap-5 after:hidden">
        {["h-11", "h-11", "h-24", "h-11"].map((h, i) => <Skeleton key={i} className={`${h} w-full animate-pulse rounded-lg`} style={{ background: "rgba(127,127,127,0.14)" }} />)}
      </SkeletonGroup>
    );
  }
  const nextHref = afterSubmit === "next" ? resolveLink("next", ctx) : null;
  return (
    <FormRenderer
      form={state.form}
      formId={formId}
      accountId={accountId}
      preview={Boolean(ctx.preview)}
      pageContext={ctx.siteId && ctx.pageId ? { site_id: ctx.siteId, page_id: ctx.pageId } : undefined}
      onSubmitted={nextHref ? () => { window.location.assign(nextHref); return true; } : undefined}
      className="shadow-sm"
    />
  );
}

function Section({ section, theme, ctx, device, accountId, forms }) {
  const t = useBuilderText(ctx.preview);
  const p = section.props || {};
  const s = section.style || {};
  const mobile = device === "mobile";
  const md = (cls) => (mobile ? "" : cls);
  const bg = s.background || theme.background || "#ffffff";
  const text = s.text || theme.text || "#0f172a";
  const accent = s.accent || theme.primary || "#2563eb";
  const center = (s.align || "center") === "center";
  const width = WIDTH[s.width] || WIDTH.normal;
  const pad = `${PAD[s.padding] || PAD.lg} ${md(PAD_MD[s.padding] || PAD_MD.lg)}`;
  const style = {
    background: s.background_image ? `${bg} center / cover no-repeat url("${safeImage(s.background_image)}")` : bg,
    color: text,
    fontFamily: s.font ? fontCss(s.font) : undefined,
  };
  const align = center ? "text-center" : "text-left";
  const h2 = `text-[28px] leading-9 font-semibold tracking-tight ${md("md:text-[34px] md:leading-[42px]")}`;
  const cols = (n) => (mobile ? "grid-cols-1" : `grid-cols-1 ${n === "2" ? "md:grid-cols-2" : n === "4" ? "md:grid-cols-2 lg:grid-cols-4" : "md:grid-cols-3"}`);
  const muted = { opacity: 0.78 };

  let body = null;
  switch (section.type) {
    case "hero": {
      const split = p.layout === "split" && p.image_url;
      body = (
        <div className={`grid items-center gap-10 ${split && !mobile ? "md:grid-cols-2" : ""} ${split ? "text-left" : align}`}>
          <div className={!split && center ? "mx-auto max-w-3xl" : ""}>
            {p.eyebrow ? <p className="mb-3 text-[13px] font-semibold uppercase tracking-[0.08em]" style={{ color: accent }}>{p.eyebrow}</p> : null}
            <h1 className={`whitespace-pre-line text-[34px] leading-[42px] font-semibold tracking-tight ${md("md:text-[52px] md:leading-[60px]")}`}>{p.heading}</h1>
            {p.subheading ? <p className={`mt-4 whitespace-pre-line text-[17px] leading-7 ${md("md:text-[19px] md:leading-8")}`} style={muted}>{p.subheading}</p> : null}
            {p.button_text ? <div className="mt-8"><CtaButton text={p.button_text} link={p.button_link} ctx={ctx} accent={accent} size="lg" /></div> : null}
          </div>
          {p.image_url ? (
            <img src={safeImage(p.image_url)} alt="" className={`w-full rounded-xl object-cover ${split ? "" : "mx-auto mt-10 max-w-4xl"}`} loading="eager" />
          ) : null}
        </div>
      );
      break;
    }
    case "text":
      body = (
        <div className={align}>
          {p.heading ? <h2 className={`${h2} mb-4`}>{p.heading}</h2> : null}
          <div className="space-y-4 text-[17px] leading-8" style={muted}><Paragraphs text={p.body} /></div>
        </div>
      );
      break;
    case "image": {
      const src = safeImage(p.image_url);
      const img = src ? <img src={src} alt={p.alt || ""} className="mx-auto w-full rounded-xl object-cover" loading="lazy" /> : <div className="grid h-56 place-items-center rounded-xl border border-dashed opacity-60">{t("renderer.add_image")}</div>;
      const href = resolveLink(p.link, ctx);
      body = (
        <figure className={align}>
          {href ? <a href={href}>{img}</a> : img}
          {p.caption ? <figcaption className="mt-3 text-[14px]" style={muted}>{p.caption}</figcaption> : null}
        </figure>
      );
      break;
    }
    case "video": {
      const src = videoEmbedUrl(p.video_url);
      body = (
        <div className={align}>
          {p.heading ? <h2 className={`${h2} mb-6`}>{p.heading}</h2> : null}
          {src ? (
            <div className="relative mx-auto w-full overflow-hidden rounded-xl" style={{ paddingTop: "56.25%" }}>
              <iframe src={src} title={p.heading || "Video" /* i18n-ignore: visitors */} className="absolute inset-0 h-full w-full" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowFullScreen loading="lazy" />
            </div>
          ) : <div className="grid h-56 place-items-center rounded-xl border border-dashed opacity-60">{t("renderer.paste_video")}</div>}
        </div>
      );
      break;
    }
    case "features":
      body = (
        <div>
          <div className={`${align} mb-10`}>
            {p.heading ? <h2 className={h2}>{p.heading}</h2> : null}
            {p.subheading ? <p className="mx-auto mt-3 max-w-2xl text-[17px] leading-7" style={muted}>{p.subheading}</p> : null}
          </div>
          <div className={`grid gap-6 ${cols(p.columns)}`}>
            {(p.items || []).map((it, i) => (
              <div key={i} className="rounded-xl p-6 text-left" style={{ border: `1px solid ${alpha(text, "1f")}` }}>
                <div className="mb-3 h-1 w-8 rounded-full" style={{ background: accent }} aria-hidden="true" />
                <h3 className="text-[18px] font-semibold">{it.title}</h3>
                {it.body ? <p className="mt-2 whitespace-pre-line text-[15px] leading-6" style={muted}>{it.body}</p> : null}
              </div>
            ))}
          </div>
        </div>
      );
      break;
    case "testimonials":
      body = (
        <div>
          {p.heading ? <h2 className={`${h2} ${align} mb-10`}>{p.heading}</h2> : null}
          <div className={`grid gap-6 ${cols((p.items || []).length >= 3 ? "3" : "2")}`}>
            {(p.items || []).map((it, i) => (
              <figure key={i} className="flex flex-col rounded-xl p-6 text-left" style={{ border: `1px solid ${alpha(text, "1f")}` }}>
                <blockquote className="flex-1 whitespace-pre-line text-[16px] leading-7">“{it.quote}”</blockquote>
                <figcaption className="mt-5 flex items-center gap-3">
                  {safeImage(it.avatar) ? <img src={safeImage(it.avatar)} alt="" className="h-10 w-10 rounded-full object-cover" loading="lazy" /> : null}
                  <span>
                    <span className="block text-[15px] font-semibold">{it.name}</span>
                    {it.role ? <span className="block text-[13px]" style={muted}>{it.role}</span> : null}
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      );
      break;
    case "pricing":
      body = (
        <div>
          {p.heading ? <h2 className={`${h2} ${align} mb-10`}>{p.heading}</h2> : null}
          <div className={`mx-auto grid gap-6 ${cols(String(Math.min(4, Math.max(2, (p.items || []).length))))}`}>
            {(p.items || []).map((it, i) => (
              <div key={i} className="flex flex-col rounded-xl p-6 text-left" style={{ border: it.highlighted ? `2px solid ${accent}` : `1px solid ${alpha(text, "1f")}` }}>
                <h3 className="text-[17px] font-semibold">{it.name}</h3>
                <p className="mt-3"><span className="text-[36px] font-semibold tabular-nums">{it.price}</span><span className="text-[15px]" style={muted}>{it.period}</span></p>
                <ul className="mt-5 flex-1 space-y-2 text-[15px]">
                  {String(it.features || "").split("\n").filter((x) => x.trim()).map((f, j) => (
                    <li key={j} className="flex gap-2"><span aria-hidden="true" style={{ color: accent }}>✓</span><span>{f}</span></li>
                  ))}
                </ul>
                <div className="mt-6"><CtaButton text={it.button_text} link={it.button_link} ctx={ctx} accent={accent} variant={it.highlighted ? "solid" : "outline"} /></div>
              </div>
            ))}
          </div>
        </div>
      );
      break;
    case "faq":
      body = (
        <div>
          {p.heading ? <h2 className={`${h2} ${align} mb-8`}>{p.heading}</h2> : null}
          <div className="text-left" style={{ borderTop: `1px solid ${alpha(text, "1f")}` }}>
            {(p.items || []).map((it, i) => (
              <details key={i} className="group py-4" style={{ borderBottom: `1px solid ${alpha(text, "1f")}` }}>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[17px] font-medium">
                  {it.q}
                  <span aria-hidden="true" className="transition-transform group-open:rotate-45" style={{ color: accent }}>+</span>
                </summary>
                <div className="mt-3 space-y-3 text-[15px] leading-7" style={muted}><Paragraphs text={it.a} /></div>
              </details>
            ))}
          </div>
        </div>
      );
      break;
    case "cta":
      body = (
        <div className={align}>
          {p.heading ? <h2 className={h2}>{p.heading}</h2> : null}
          {p.body ? <p className="mx-auto mt-3 max-w-2xl whitespace-pre-line text-[17px] leading-7" style={muted}>{p.body}</p> : null}
          <div className="mt-8"><CtaButton text={p.button_text} link={p.button_link} ctx={ctx} accent={accent} size="lg" /></div>
        </div>
      );
      break;
    case "form":
      body = (
        <div>
          {(p.heading || p.body) && (
            <div className={`${align} mb-6`}>
              {p.heading ? <h2 className={h2}>{p.heading}</h2> : null}
              {p.body ? <p className="mt-3 whitespace-pre-line text-[17px] leading-7" style={muted}>{p.body}</p> : null}
            </div>
          )}
          <EmbeddedForm formId={p.form_id} accountId={accountId} forms={forms} ctx={ctx} afterSubmit={p.after_submit} />
        </div>
      );
      break;
    case "calendar": {
      const slug = String(p.calendar_slug || "");
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      body = (
        <div className={align}>
          {p.heading ? <h2 className={`${h2} mb-6`}>{p.heading}</h2> : null}
          {slug && accountId && ctx.preview ? (
            <div className="grid h-56 place-items-center rounded-xl border border-dashed px-6 opacity-70">{t("renderer.calendar_preview", { slug })}</div>
          ) : slug && accountId ? (
            <iframe src={`${origin}/book/${encodeURIComponent(accountId)}/${encodeURIComponent(slug)}`} title={p.heading || "Book a time" /* i18n-ignore: visitors */} className="h-[760px] w-full rounded-xl" style={{ border: `1px solid ${alpha(text, "1f")}`, background: "#fff" }} loading="lazy" />
          ) : <div className="grid h-56 place-items-center rounded-xl border border-dashed opacity-60">{t("renderer.choose_calendar")}</div>}
        </div>
      );
      break;
    }
    case "countdown":
      body = (
        <div className={align}>
          {p.heading ? <h2 className="mb-5 text-[22px] font-semibold">{p.heading}</h2> : null}
          <Countdown target={p.target} expired={p.expired_text} accent={accent} preview={ctx.preview} />
        </div>
      );
      break;
    case "footer":
      body = (
        <div className={`flex flex-col gap-3 text-[14px] ${mobile ? "" : "md:flex-row md:items-center md:justify-between"}`}>
          <p style={muted}>{p.text}</p>
          {(p.items || []).length ? (
            <nav aria-label="Footer" /* i18n-ignore: visitors */ className="flex flex-wrap gap-x-5 gap-y-2">
              {(p.items || []).map((it, i) => {
                const href = resolveLink(it.url, ctx);
                return href ? <a key={i} href={href} className="underline-offset-4 hover:underline">{it.label}</a> : <span key={i}>{it.label}</span>;
              })}
            </nav>
          ) : null}
        </div>
      );
      break;
    default:
      body = <p className="opacity-60">{t("renderer.unsupported", { type: sectionDef(section.type)?.label || section.type })}</p>;
  }

  return (
    <section id={section.id} className={pad} style={style}>
      <div className={`mx-auto w-full px-5 ${md("md:px-8")} ${width}`}>{body}</div>
    </section>
  );
}

/**
 * props: sections, theme, accountId, ctx ({ basePath, nextSlug, siteId, pageId, preview }), device ("auto"|"mobile"),
 * forms (id -> form, editor only), editor ({ selectedId, onSelect, labelFor }) adds click-to-select overlays.
 */
export default function SiteRenderer({ sections = [], theme = {}, accountId, ctx = {}, device = "auto", forms, editor }) {
  const t = useBuilderText(Boolean(editor || ctx.preview));
  const rootStyle = { background: theme.background || "#ffffff", color: theme.text || "#0f172a", fontFamily: fontCss(theme.font) };
  if (!sections.length) {
    return <div style={rootStyle} className="grid min-h-[320px] place-items-center p-10 text-center text-[15px] opacity-70">{editor ? t("renderer.empty_editor") : "This page is empty." /* i18n-ignore: visitors */}</div>;
  }
  return (
    <div style={rootStyle}>
      {sections.map((sec) => {
        const node = <Section key={sec.id} section={sec} theme={theme} ctx={ctx} device={device} accountId={accountId} forms={forms} />;
        if (!editor) return node;
        const selected = editor.selectedId === sec.id;
        return (
          <div key={sec.id} className="group/sec relative">
            {node}
            <button
              type="button"
              onClick={() => editor.onSelect(sec.id)}
              aria-label={t("renderer.edit_section", { name: sectionDef(sec.type)?.label || sec.type })}
              aria-pressed={selected}
              className={`absolute inset-0 z-10 cursor-pointer outline-none transition-[box-shadow] ${selected ? "shadow-[inset_0_0_0_2px_#2563eb]" : "hover:shadow-[inset_0_0_0_1px_#60a5fa] focus-visible:shadow-[inset_0_0_0_2px_#60a5fa]"}`}
            />
            <span className={`pointer-events-none absolute left-2 top-2 z-20 rounded-md bg-[#2563eb] px-2 py-0.5 text-[11px] font-medium text-white transition-opacity ${selected ? "opacity-100" : "opacity-0 group-hover/sec:opacity-100"}`}>
              {sectionDef(sec.type)?.label || sec.type}
            </span>
          </div>
        );
      })}
    </div>
  );
}
