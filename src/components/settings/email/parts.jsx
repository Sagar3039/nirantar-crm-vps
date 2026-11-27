/** Pieces shared by Platform Settings > Email (AWS SES) and the Email Services page of a workspace. */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Check, CheckCircle2, Copy, ExternalLink, Info, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, NativeSelect, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { SANDBOX_TEXT, dnsRows, domainBadge, regionOptions, reviewNote, sesConsoleUrl } from "@/lib/emailModel";

/** A part of a section: a hairline, a small heading, what it is for. */
export function Block({ title, text, actions, children, className }) {
  return (
    <div className={cn("space-y-3 border-t border-line pt-5", className)}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold text-ink">{title}</h3>
          {text && <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">{text}</p>}
        </div>
        {actions && <div className="shrink-0">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function TextLink({ href, children }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-300 underline-offset-2 hover:underline">
      {children}
      <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

const NOTICE = {
  amber: ["border-amber-500/25 bg-amber-500/10 text-amber-200", AlertTriangle],
  red: ["border-red-500/25 bg-red-500/10 text-red-200", XCircle],
  neutral: ["border-line bg-surface-2 text-ink-2", Info],
};

export function Notice({ tone = "neutral", role, children }) {
  const [cls, Icon] = NOTICE[tone];
  return (
    <div role={role} className={cn("flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-[12.5px] leading-5", cls)}>
      <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1 break-words">{children}</div>
    </div>
  );
}

/** `review`: where AWS's answer to the request for production access stands, when it is known. */
export function SandboxNotice({ region, review }) {
  const note = reviewNote(review);
  return (
    <Notice tone="amber">
      <p>{SANDBOX_TEXT}</p>
      <p>{note.text} <TextLink href={sesConsoleUrl(region)}>{note.link}</TextLink></p>
    </Notice>
  );
}

/** One choice of a group of radio buttons. */
export function RadioCard({ name, checked, onSelect, title, badge, text, disabled }) {
  return (
    <label className={cn(
      "flex items-start gap-3 rounded-lg border p-3.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/60",
      checked ? "border-primary/60 bg-primary/5" : "border-line bg-surface-2",
      disabled ? "cursor-not-allowed opacity-70" : cn("cursor-pointer", !checked && "hover:border-line-2")
    )}>
      <input type="radio" name={name} checked={checked} onChange={onSelect} disabled={disabled} className="mt-1 shrink-0 accent-primary" />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium text-ink">{title}{badge}</span>
        {text && <span className="mt-0.5 block text-[12.5px] leading-5 text-ink-3">{text}</span>}
      </span>
    </label>
  );
}

/** What an action answered. The region is always there, so screen readers hear its text change. `result`: { ok, text } */
export function Live({ result, className }) {
  const Icon = result?.ok ? CheckCircle2 : XCircle;
  return (
    <div role="status" aria-live="polite">
      {result?.text ? (
        <p className={cn("flex items-start gap-2 text-[12.5px] leading-5", result.ok ? "text-emerald-300" : "text-red-300", className)}>
          <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{result.text}</span>
        </p>
      ) : null}
    </div>
  );
}

export function CopyButton({ value, label }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it instead.");
    }
  };
  return (
    <Button type="button" size="sm" variant="outline" onClick={copy} aria-label={copied ? `${label} copied` : `Copy ${label}`} className="shrink-0 px-2.5">
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
    </Button>
  );
}

function DnsValue({ label, value, copyLabel }) {
  return (
    <div className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-2">
      <dt className="text-[12px] text-ink-3">{label}</dt>
      <dd className="contents">
        <code className="min-w-0 break-all font-mono text-[12px] leading-5 text-ink">{value}</code>
        <CopyButton value={value} label={copyLabel} />
      </dd>
    </div>
  );
}

/** DNS records to add, one under the other so long names fit a phone. */
export function DnsRecords({ records, label = "DNS records" }) {
  const rows = dnsRows(records);
  if (!rows.length) return null;
  return (
    <ul aria-label={label} className="divide-y divide-line rounded-lg border border-line bg-surface-2">
      {rows.map((r, i) => (
        <li key={`${r.type}:${r.name}:${r.value}`} className="px-3 py-3">
          <dl className="space-y-2">
            <DnsValue label="Type" value={r.type} copyLabel={`type of record ${i + 1}`} />
            <DnsValue label="Name" value={r.name} copyLabel={`name of record ${i + 1}`} />
            <DnsValue label="Value" value={r.value} copyLabel={`value of record ${i + 1}`} />
          </dl>
          {r.optional && <p className="mt-2 text-[12px] text-ink-3">Optional. It helps your emails reach the inbox. Skip it if you already have one.</p>}
        </li>
      ))}
    </ul>
  );
}

export function DomainPill({ domain }) {
  const b = domainBadge(domain);
  return <StatusPill tone={b.tone}>{b.label}</StatusPill>;
}

/** The steps of a set-up, each with a tick or the plain error. */
export function SetupSteps({ steps, label }) {
  if (!steps?.length) return null;
  return (
    <ol aria-label={label} className="space-y-2">
      {steps.map((s) => (
        <li key={s.key} className="flex items-start gap-2 text-[12.5px] leading-5">
          {s.ok
            ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            : <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />}
          <span className="min-w-0 break-words text-ink-2">
            <span className="sr-only">{s.ok ? "Done: " : "Failed: "}</span>
            {s.label}
            {!s.ok && <span className="block text-red-300">{s.error || "This step did not work. Try again."}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Kept out of password managers, spell checkers and autofill. */
// "new-password": Chrome ignores "off" on password fields and fills a saved login into them.
const SECRET_PROPS = { autoComplete: "new-password", autoCorrect: "off", autoCapitalize: "off", spellCheck: false, "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "" };

/**
 * A key that is typed once and never comes back. Uncontrolled on purpose: the typed value is in the field until it is
 * saved, never in React state. `inputRef.current.value` is read on save and cleared right after.
 */
export function SecretField({ id, label, hint, error, inputRef, saved, type = "password", disabled }) {
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <Input ref={inputRef} type={type} disabled={disabled} placeholder={saved ? "••••••••••••" : ""} className="font-mono" {...SECRET_PROPS} autoComplete={type === "password" ? "new-password" : "off"} />
    </Field>
  );
}

/** Access key ID and secret access key. `saved`: there are keys already, blank fields keep them. */
export function AwsKeyFields({ idPrefix, keyRef, secretRef, saved, hint, errors = {}, disabled }) {
  return (
    <>
      <SecretField
        id={`${idPrefix}-access-key`} type="text" label="Access key ID" inputRef={keyRef} saved={saved} disabled={disabled} error={errors.access_key_id}
        hint={saved ? `Saved${hint ? `, ends in ${hint}` : ""}. Leave empty to keep it.` : "From AWS. It starts with AKIA."}
      />
      <SecretField
        id={`${idPrefix}-secret-key`} label="Secret access key" inputRef={secretRef} saved={saved} disabled={disabled} error={errors.secret_access_key}
        hint={saved ? "Saved and never shown again. Leave empty to keep it." : "AWS shows it once, when you create the key."}
      />
    </>
  );
}

export function RegionField({ id, value, onChange, disabled, hint }) {
  return (
    <Field id={id} label="Region" hint={hint}>
      <NativeSelect value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {regionOptions(value).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
      </NativeSelect>
    </Field>
  );
}

/** A JSON policy to paste in AWS. */
export function PolicyBlock({ title, policy }) {
  return (
    <div className="rounded-lg border border-line bg-surface-2">
      <div className="flex items-center justify-between gap-3 border-b border-line px-3 py-2">
        <p className="text-[12px] font-medium text-ink-2">{title} (JSON)</p>
        <CopyButton value={policy} label={title.toLowerCase()} />
      </div>
      <pre tabIndex={0} aria-label={`${title} to paste in AWS`} className="max-h-56 overflow-y-auto whitespace-pre-wrap break-all px-3 py-2.5 font-mono text-[11.5px] leading-5 text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60">{policy}</pre>
    </div>
  );
}
