/**
 * /social-connect/:token - the page a client opens from "Send social connect invite". No CRM login: the token in
 * the link is the only key, it expires, the agency can cancel it, and it can only connect or disconnect the social
 * accounts of the one sub-account it was made for (functions/src/social/invite.js; every change is audit-logged).
 */
import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { Plus, Unplug, ShieldCheck, Clock, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { callInvite } from "@/components/marketing/social/socialApi";
import { useConnector, TargetPickerDialog, BlueskyDialog } from "@/components/marketing/social/ConnectDialogs";
import { NetworkTile, AccountAvatar } from "@/components/marketing/social/NetworkIcon";
import { usePublicTranslation } from "@/i18n/usePublicTranslation";
import { formatDate } from "@/i18n/format";

export default function SocialConnectInvite() {
  const { t, lng } = usePublicTranslation();
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const api = useMemo(() => ({ call: (op, data) => callInvite(op, { token, ...data }) }), [token]);
  const reload = () => setTick((t) => t + 1);
  const connector = useConnector(api, { onChanged: reload });

  useEffect(() => {
    document.title = t("social.title");
  }, [t]);

  useEffect(() => {
    let alive = true;
    callInvite("info", { token })
      .then((r) => alive && (setInfo(r), setError("")))
      .catch((err) => alive && setError(err?.message || t("social.invalid")));
    return () => { alive = false; };
  }, [token, tick, t]);

  return (
    <div className="min-h-screen bg-canvas px-4 py-10 text-ink">
      <main className="mx-auto max-w-[760px]">
        {error ? (
          <section className="panel px-6 py-12 text-center">
            <TriangleAlert aria-hidden="true" className="mx-auto h-6 w-6 text-amber-300" />
            <h1 className="mt-3 text-[18px] font-semibold">{t("social.unusable")}</h1>
            <p className="mt-1 text-[13.5px] text-ink-3">{error}</p>
          </section>
        ) : !info ? (
          <SkeletonGroup label={t("social.loading")} className="panel px-5 py-8 sm:px-8">
            <Skeleton className="mx-auto h-6 w-72 max-w-full" />
            <Skeleton className="mx-auto mt-4 h-3 w-4/5 opacity-60" />
            <Skeleton className="mx-auto mt-4 h-2.5 w-64 max-w-full opacity-60" />
            <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="flex flex-col items-center rounded-xl border border-line px-3 py-4">
                  <Skeleton className="h-11 w-11 rounded-xl" /><Skeleton className="mt-3 h-3 w-16" /><Skeleton className="mt-4 h-8 w-24 rounded-lg" />
                </div>
              ))}
            </div>
          </SkeletonGroup>
        ) : (
          <section className="panel px-5 py-8 sm:px-8">
            <h1 className="text-center text-[22px] font-semibold leading-7 tracking-[-0.02em]">{t("social.title")}</h1>
            <p className="mx-auto mt-2 max-w-[56ch] text-center text-[13.5px] text-ink-3">
              {t("social.intro", { business: info.business_name })}
            </p>
            <p className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[12px] text-ink-3">
              <span className="inline-flex items-center gap-1"><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />{t("social.passwords")}</span>
              <span className="inline-flex items-center gap-1"><Clock aria-hidden="true" className="h-3.5 w-3.5" />{t("social.valid_until", { date: formatDate(info.expires_ms, { locale: lng, year: "numeric", month: "numeric", day: "numeric" }) })}</span>
            </p>

            {info.networks.length ? (
              <ul className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={t("social.networks")}>
                {info.networks.map((n) => {
                  const mine = info.accounts.filter((a) => a.network === n.id);
                  return (
                    <li key={n.id} className="flex flex-col items-center rounded-xl border border-line bg-surface-1 px-3 py-4 text-center">
                      <NetworkTile network={n.id} size={44} />
                      <p className="mt-2 text-[13.5px] font-semibold">{n.short_label || n.label}</p>
                      <Button type="button" size="sm" variant="outline" className="mt-3" disabled={connector.busyNetwork === n.id} onClick={() => connector.connect(n.id)}>
                        <Plus aria-hidden="true" />{mine.length ? t("social.add_another") : t("social.connect")}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-8 text-center text-[13px] text-ink-3">{t("social.no_networks")}</p>
            )}

            <h2 className="mt-8 text-[14px] font-semibold">{t("social.connected_accounts")}</h2>
            {info.accounts.length ? (
              <ul className="mt-2 divide-y divide-line rounded-xl border border-line" aria-label={t("social.connected_accounts")}>
                {info.accounts.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                    <AccountAvatar account={a} size={30} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{a.name}</span>
                      <span className="block text-[12px] text-ink-3">{a.status === "needs_reconnect" ? t("social.needs_reconnect") : t("social.connected")}</span>
                    </span>
                    <Button type="button" size="sm" variant="ghost" onClick={() => connector.disconnect(a)}><Unplug aria-hidden="true" />{t("social.disconnect")}</Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[13px] text-ink-3">{t("social.nothing_connected")}</p>
            )}
          </section>
        )}
      </main>
      <TargetPickerDialog api={api} nonce={connector.pickerNonce} onClose={() => connector.setPickerNonce(null)} onConnected={reload} />
      <BlueskyDialog api={api} open={connector.blueskyOpen} onOpenChange={connector.setBlueskyOpen} onConnected={reload} />
    </div>
  );
}
