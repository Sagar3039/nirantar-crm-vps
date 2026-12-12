import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Field, StatusPill } from "@/components/app/kit";
import { createEmailIdentity, getEmailIdentityStatus } from "@/lib/emailService";
import { userErrorMessage } from "@/lib/errorMessage";
import { cleanDomain, domainPending, domainState } from "@/lib/emailModel";
import { DnsRecords, DomainPill, Live } from "./parts";
import { useTranslation } from "@/i18n/react";

/**
 * A workspace's sending domain: enter it, add the DNS records, check. `onDomain` gets every new state
 * ({ name, verified, records }). The domain is added to the account that carries the workspace's mail.
 */
export default function WorkspaceDomain({ accountId, domain, suggestion = "", onDomain, canEdit }) {
  const { t } = useTranslation("settings");
  const [value, setValue] = useState(domain?.name || suggestion);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState(null);
  const asking = !domain || changing;

  // The settings only name the domain; its records and state come from AWS.
  useEffect(() => {
    if (!canEdit || !domain || domain.verified || domain.records.length) return undefined;
    let alive = true;
    setBusy("load");
    getEmailIdentityStatus(accountId, domain.name)
      .then((res) => { if (alive) onDomain(domainState(res, domain.name)); })
      .catch((err) => { if (alive) setResult({ ok: false, text: userErrorMessage(err) }); })
      .finally(() => { if (alive) setBusy(""); });
    return () => { alive = false; };
  }, [accountId, domain?.name, canEdit]);

  const run = async (action, fn) => {
    setBusy(action);
    setResult(null);
    try {
      setResult(await fn());
    } catch (err) {
      setResult({ ok: false, text: userErrorMessage(err) });
    } finally {
      setBusy("");
    }
  };

  const add = () => {
    const name = cleanDomain(value);
    if (!name) { setError(t("email.domain.required")); return; }
    setError("");
    setValue(name);
    run("add", async () => {
      const next = domainState(await createEmailIdentity(accountId, name), name);
      onDomain(next);
      setChanging(false);
      return { ok: true, text: next.verified ? next.sending_note || t("email.domain.verified", { name }) : t("email.domain.add_records") };
    });
  };

  const check = () => run("check", async () => {
    const next = domainState(await getEmailIdentityStatus(accountId, domain.name), domain.name);
    onDomain({ ...next, records: next.records.length ? next.records : domain.records });
    return next.verified ? { ok: !next.sending_note, text: next.sending_note || t("email.domain.verified", { name: next.name }) } : { ok: false, text: domainPending(next) };
  });

  return (
    <div className="space-y-3">
      {asking ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field id="es-domain" label={t("email.domain.label")} error={error} className="min-w-0 flex-1">
            <Input
              value={value} onChange={(e) => { setValue(e.target.value); setError(""); }} disabled={!canEdit || Boolean(busy)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
              inputMode="url" autoComplete="off" spellCheck={false} placeholder="yourbusiness.com"
            />
          </Field>
          {changing && <Button type="button" variant="ghost" onClick={() => { setChanging(false); setError(""); }} disabled={Boolean(busy)}>{t("common:actions.cancel")}</Button>}
          <Button type="button" variant="outline" onClick={add} disabled={!canEdit || Boolean(busy)}>
            {busy === "add" && <Loader2 aria-hidden="true" className="animate-spin" />} {t("email.domain.get_records")}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="min-w-0 break-all text-[13px] font-medium text-ink">{domain.name}</p>
            {busy === "load" ? <StatusPill>{t("email.domain.checking")}</StatusPill> : <DomainPill domain={domain} />}
            <span className="ml-auto flex flex-wrap gap-2">
              {canEdit && <Button type="button" size="sm" variant="ghost" onClick={() => { setValue(domain.verified ? "" : domain.name); setResult(null); setChanging(true); }} disabled={Boolean(busy)}>{t("email.domain.use_another")}</Button>}
              <Button type="button" size="sm" variant="outline" onClick={check} disabled={!canEdit || Boolean(busy)}>
                {busy === "check" || busy === "load" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />} {t("email.domain.check_again")}
              </Button>
            </span>
          </div>
          {domain.sending_note && <p role="status" className="text-[12.5px] font-medium text-amber-500">{domain.sending_note}</p>}
          {busy === "load" && !domain.records.length ? (
            <SkeletonList rows={3} avatar={false} dense label={t("email.domain.checking")} className="rounded-lg border border-line" />
          ) : domain.verified && domain.records.length > 0 ? (
            <details className="text-[12.5px] text-ink-3">
              <summary className="cursor-pointer text-ink-2">{t("email.domain.show_records")}</summary>
              <div className="mt-2"><DnsRecords records={domain.records} /></div>
            </details>
          ) : <DnsRecords records={domain.records} />}
        </>
      )}
      <Live result={result} />
    </div>
  );
}
