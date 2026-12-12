import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Mail } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getEmailFromOptions } from "@/lib/emailService";
import { addressOn, fromChoices, initialFrom, loadLastFrom, rememberFrom } from "@/lib/emailComposerModel";
import { cn } from "@/lib/utils";
import { SkeletonInline } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

/**
 * The email composer's From (GoHighLevel: the From chip + an editable From Name): the person's own Gmail / Outlook
 * (synced mailboxes), the sub-account's sender on a verified domain, any address on a verified domain, or the platform
 * default. The choice and name are remembered per person and sub-account. The server refuses any other address.
 *
 * Props: accountId, uid, mailboxes (useConnectedMailboxes().connections), defaultProvider, value, onChange(choice).
 * choice: { kind: "mailbox" | "workspace", email, provider?, name }.
 */
export default function EmailFromPicker({ accountId, uid, mailboxes = [], defaultProvider = null, value, onChange, disabled = false }) {
  const { t } = useTranslation("conversations");
  const [options, setOptions] = useState(null);
  const [open, setOpen] = useState(false);
  const [local, setLocal] = useState({});
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setOptions(null);
    getEmailFromOptions(accountId)
      .then((o) => { if (alive) setOptions(o || { domains: [] }); })
      .catch(() => { if (alive) setOptions({ domains: [] }); });
    return () => { alive = false; };
  }, [accountId]);

  const choices = useMemo(() => fromChoices(mailboxes, options), [mailboxes, options]);

  // start from the remembered choice (or the default mailbox / sender) once the options are known
  useEffect(() => {
    if (!options || value) return;
    const first = initialFrom(choices, options, loadLastFrom(uid, accountId), defaultProvider);
    if (first) onChange?.({ ...first, name: first.name || "" });
  }, [options, choices]); // only when the choices arrive

  const pick = (c) => {
    const next = { ...c, name: value?.name || "" };
    onChange?.(next);
    rememberFrom(uid, accountId, next);
    setOpen(false);
    setError("");
  };
  const pickOn = (domain) => {
    const email = addressOn(local[domain], domain);
    if (!email) { setError(t("emailFrom.bad_address")); return; }
    pick({ id: `workspace:${email}`, kind: "workspace", email });
  };
  const setName = (name) => {
    const next = { ...(value || {}), name };
    onChange?.(next);
    rememberFrom(uid, accountId, next);
  };

  const domains = options?.domains || [];
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" disabled={disabled || !options} aria-label={t("emailFrom.choose")}
            className="inline-flex min-w-0 max-w-[260px] items-center gap-1 rounded px-1 py-0.5 text-[12px] text-ink-2 hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60">
            <span className="truncate" data-email-from>{value?.email || (options ? t("emailFrom.none") : <SkeletonInline className="w-36" label={t("emailFrom.loading")} />)}</span>
            {value?.kind === "mailbox" && <span className="shrink-0 text-ink-4">{value.label}</span>}
            <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 p-1.5">
          {choices.some((c) => c.kind === "mailbox") && <p className="px-2 pb-1 pt-1 text-[10.5px] font-medium uppercase tracking-wide text-ink-4">{t("emailFrom.your_mailbox")}</p>}
          {choices.filter((c) => c.kind === "mailbox").map((c) => (
            <Choice key={c.id} on={value?.id === c.id || (value?.kind === "mailbox" && value?.provider === c.provider)} onClick={() => pick(c)} email={c.email} note={c.label} />
          ))}
          <p className="px-2 pb-1 pt-2 text-[10.5px] font-medium uppercase tracking-wide text-ink-4">{t("emailFrom.workspace")}</p>
          {choices.filter((c) => c.kind === "workspace").map((c) => (
            <Choice key={c.id} on={value?.kind === "workspace" && value?.email === c.email} onClick={() => pick(c)} email={c.email} note={c.isDefault ? t("emailFrom.default") : t("emailFrom.verified")} />
          ))}
          {domains.map((d) => (
            <form key={d} className="flex items-center gap-1 px-2 py-1" onSubmit={(e) => { e.preventDefault(); pickOn(d); }}>
              <input aria-label={t("emailFrom.other_on", { domain: d })} value={local[d] || ""} onChange={(e) => { setLocal((p) => ({ ...p, [d]: e.target.value })); setError(""); }}
                placeholder={t("emailFrom.local_placeholder")} className="h-7 w-28 rounded border border-line-2 bg-surface-2 px-1.5 text-[12.5px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25" />
              <span className="truncate text-[12.5px] text-ink-3">@{d}</span>
              <button type="submit" className="ml-auto h-7 rounded px-2 text-[12px] font-medium text-primary hover:bg-surface-3">{t("emailFrom.use")}</button>
            </form>
          ))}
          {!domains.length && <p className="px-2 py-1.5 text-[11.5px] text-ink-4">{t("emailFrom.no_domains")}</p>}
          {error && <p role="alert" className="px-2 py-1 text-[12px] text-red-300">{error}</p>}
        </PopoverContent>
      </Popover>
      <label className="flex min-w-0 items-center gap-1 text-[12px] text-ink-4">
        <span>{t("emailFrom.name")}</span>
        <input value={value?.name || ""} onChange={(e) => setName(e.target.value.slice(0, 120))} disabled={disabled} placeholder={options?.name || t("emailFrom.name_placeholder")}
          aria-label={t("emailFrom.name_label")}
          className="h-6 w-36 min-w-0 rounded border border-transparent bg-transparent px-1 text-[12px] text-ink-2 hover:border-line-2 focus-visible:border-line-2 focus-visible:outline-none" />
      </label>
    </span>
  );
}

function Choice({ on, onClick, email, note }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} onClick={onClick}
      className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]", on ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-3/60")}>
      <Mail aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
      <span className="min-w-0 flex-1 truncate">{email}</span>
      {note && <span className="shrink-0 text-[11px] text-ink-4">{note}</span>}
      {on && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />}
    </button>
  );
}
