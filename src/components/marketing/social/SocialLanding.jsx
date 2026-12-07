/**
 * Social Planner landing (GoHighLevel "Social Planner" first screen, docs/ghl-reference/ghl-social-planner.webp):
 * the headline, "Connect your social accounts" (major networks, also available), the client-invite banner and
 * "Everything you need to manage social". A connected network shows its accounts with a manage menu instead of
 * "+ Connect"; a network the platform admin hasn't set up says so instead of offering a Connect that can't work.
 * Community (GHL's own communities) is left out: this CRM has no community feature to post to.
 */
import { Plus, MoreHorizontal, RefreshCw, ExternalLink, Unplug, Layers, TriangleAlert, Lock, CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { NetworkTile, AccountAvatar } from "./NetworkIcon";
import { MAJOR, ALSO, RULES } from "./socialModel";
import { useTranslation } from "@/i18n/react";

const MULTI = ["facebook", "instagram", "linkedin", "pinterest", "gbp", "youtube"];

function AccountRow({ account, canEdit, onReconnect, onDisconnect }) {
  const { t } = useTranslation("marketing");
  const needs = account.status === "needs_reconnect";
  const label = RULES[account.network]?.label || account.network;
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-surface-2">
      <AccountAvatar account={account} size={26} />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[12.5px] font-medium text-ink" title={account.name}>{account.name}</span>
        {needs ? (
          <span className="flex items-center gap-1 text-[11px] text-amber-300"><TriangleAlert aria-hidden="true" className="h-3 w-3" />{t("social.landing.reconnectNeeded")}</span>
        ) : account.username ? (
          <span className="block truncate text-[11px] text-ink-3">{account.network === "gbp" ? account.username : `@${account.username}`}</span>
        ) : null}
      </span>
      {canEdit && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={t("social.landing.manage", { network: label, name: account.name })} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
              <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onReconnect(account.network)}>
              <RefreshCw aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("media.sourcesUi.reconnect")}
            </DropdownMenuItem>
            {MULTI.includes(account.network) && (
              <DropdownMenuItem onSelect={() => onReconnect(account.network)}>
                <Layers aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t(`social.landing.multi.${account.network}`)}
              </DropdownMenuItem>
            )}
            {account.profile_url && (
              <DropdownMenuItem asChild>
                <a href={account.profile_url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("social.landing.openOn", { network: label })}</a>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-red-300 focus:text-red-200" onSelect={() => onDisconnect(account)}>
              <Unplug aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("media.sourcesUi.disconnect")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

export function NetworkCard({ card, accounts, canEdit, busy, onConnect, onDisconnect }) {
  const { t } = useTranslation("marketing");
  const mine = accounts.filter((a) => a.network === card.id);
  return (
    <div className="panel flex min-h-[176px] flex-col items-center px-3 pb-4 pt-5 text-center" data-network={card.id}>
      <NetworkTile network={card.id} size={48} />
      <p className="mt-3 text-[14px] font-semibold text-ink">{card.short_label || card.label}</p>
      {mine.length > 0 && (
        <ul className="mt-2 w-full space-y-0.5" aria-label={t("social.landing.accountsOf", { network: card.label })}>
          {mine.slice(0, 4).map((a) => (
            <AccountRow key={a.id} account={a} canEdit={canEdit} onReconnect={onConnect} onDisconnect={onDisconnect} />
          ))}
          {mine.length > 4 && <li className="text-[11.5px] text-ink-3">{t("social.landing.more", { count: mine.length - 4 })}</li>}
        </ul>
      )}
      <div className="mt-auto pt-3">
        {!card.configured ? (
          <p className="flex items-start gap-1.5 text-left text-[11.5px] leading-4 text-ink-3" title={card.reason || ""}>
            <Lock aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
            {t("social.landing.notSetUp")}
          </p>
        ) : canEdit ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onConnect(card.id)} aria-label={mine.length ? t("social.landing.addAnother", { network: card.label }) : t("social.landing.connectOne", { network: card.label })}>
            <Plus aria-hidden="true" />
            {mine.length ? t("social.landing.add") : t("media.sourcesUi.connect")}
          </Button>
        ) : !mine.length ? (
          <p className="text-[11.5px] text-ink-3">{t("social.landing.askAdmin")}</p>
        ) : null}
      </div>
    </div>
  );
}

/* Small neutral previews for the feature cards (the GHL screenshot shows product illustrations there). */
function MiniBulk() {
  const { t } = useTranslation("marketing");
  return (
    <div className="flex h-full items-center justify-center gap-2">
      <div className="w-[46%] rounded-lg border border-line bg-surface-1 p-2">
        <p className="text-[10px] font-medium text-blue-300">{t("social.landing.mini.bulk")}</p>
        <div className="mt-1.5 space-y-1">{[0, 1, 2].map((i) => <div key={i} className="flex gap-1"><span className="h-1.5 w-6 rounded bg-surface-4" /><span className="h-1.5 flex-1 rounded bg-surface-3" /></div>)}</div>
        <span className="mt-2 inline-flex h-5 items-center rounded-full bg-primary px-1.5 text-[10px] font-semibold text-white">20+</span>
      </div>
      <div className="w-[36%] rounded-lg border border-line bg-surface-1 p-2">
        <div className="h-10 rounded bg-surface-3" />
        <div className="mt-1.5 h-1.5 w-3/4 rounded bg-surface-4" />
      </div>
    </div>
  );
}
function MiniQueue() {
  const { t } = useTranslation("marketing");
  return (
    <div className="flex h-full items-center justify-center">
      <div className="w-[80%] rounded-lg border border-line bg-surface-1 p-2">
        <p className="text-[10px] font-medium text-blue-300">{t("social.landing.mini.queue")}</p>
        <div className="mt-1.5 grid grid-cols-3 gap-1">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="h-6 rounded bg-surface-3" />)}<span className="grid h-6 place-items-center rounded bg-surface-4 text-[10px] text-ink-3">+12</span></div>
      </div>
    </div>
  );
}
function MiniRecurring() {
  const { t } = useTranslation("marketing");
  return (
    <div className="flex h-full items-center justify-center">
      <div className="w-[80%] rounded-lg border border-line bg-surface-1 p-2">
        <div className="flex items-center justify-between"><p className="text-[10px] font-medium text-blue-300">{t("social.landing.mini.recurring")}</p><span className="rounded-full bg-primary/15 px-1.5 text-[9px] text-blue-300">{t("social.landing.mini.weekly")}</span></div>
        <div className="mt-1.5 flex gap-1">{["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} className={cn("grid h-4 w-4 place-items-center rounded text-[8px]", i === 1 || i === 3 ? "bg-primary text-white" : "bg-surface-3 text-ink-3")}>{d}</span>)}</div>
        <div className="mt-1.5 flex items-center gap-1 rounded bg-surface-3 px-1.5 py-0.5 text-[9px] text-ink-2"><CalendarDays aria-hidden="true" className="h-2.5 w-2.5" />{t("social.landing.mini.when")}</div>
      </div>
    </div>
  );
}
function MiniRss() {
  const { t } = useTranslation("marketing");
  return (
    <div className="flex h-full items-center justify-center">
      <div className="w-[80%] rounded-lg border border-line bg-surface-1 p-2">
        <div className="flex items-center justify-between"><p className="text-[10px] font-medium text-blue-300">{t("social.landing.mini.rss")}</p><span className="rounded-full bg-primary/15 px-1.5 text-[9px] text-blue-300">{t("social.landing.mini.new")}</span></div>
        <div className="mt-1.5 space-y-1">{[0, 1, 2].map((i) => <div key={i} className="flex items-center gap-1"><span className="h-4 w-5 rounded bg-surface-3" /><span className="h-1.5 flex-1 rounded bg-surface-4" /></div>)}</div>
      </div>
    </div>
  );
}

const FEATURES = [
  { key: "bulk", Art: MiniBulk },
  { key: "evergreen", Art: MiniQueue },
  { key: "recurring", Art: MiniRecurring },
  { key: "rss", Art: MiniRss },
];

export default function SocialLanding({ networks, accounts, canEdit, busyNetwork, onConnect, onDisconnect, onInvite, onFeature, onOpenPlanner }) {
  const { t } = useTranslation("marketing");
  const byId = new Map((networks || []).map((n) => [n.id, n]));
  const row = (ids) => ids.map((id) => byId.get(id)).filter(Boolean);
  const grid = (cards) => (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {cards.map((c) => (
        <NetworkCard key={c.id} card={c} accounts={accounts} canEdit={canEdit} busy={busyNetwork === c.id} onConnect={onConnect} onDisconnect={onDisconnect} />
      ))}
    </div>
  );
  return (
    <section className="panel px-5 py-10 sm:px-8" aria-labelledby="social-landing-title">
      <div className="mx-auto max-w-[1060px]">
        {onOpenPlanner && (
          <div className="-mt-4 mb-4 flex justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={onOpenPlanner}>
              <CalendarDays aria-hidden="true" />
              {t("social.landing.back")}
            </Button>
          </div>
        )}
        <h2 id="social-landing-title" className="text-center text-[24px] font-semibold leading-8 tracking-[-0.02em] text-ink">{t("social.landing.title")}</h2>
        <p className="mx-auto mt-2 max-w-[70ch] text-center text-[14px] leading-6 text-ink-3">
          {t("social.landing.subtitle")}
        </p>

        <h3 className="mt-10 text-center text-[16px] font-semibold text-ink">{t("social.landing.connectTitle")}</h3>
        <p className="mt-1 text-center text-[13px] text-ink-3">{t("social.landing.connectBody")}</p>

        <p className="eyebrow mb-2 mt-6">{t("social.landing.major")}</p>
        {grid(row(MAJOR))}
        <p className="eyebrow mb-2 mt-6">{t("social.landing.also")}</p>
        {grid(row(ALSO))}

        <div className="mt-8 flex flex-col items-start justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-5 py-4 sm:flex-row sm:items-center">
          <p className="text-[14px] text-ink-2">{t("social.landing.clientQ")}</p>
          {canEdit && (
            <Button type="button" onClick={onInvite}>
              {t("social.planner.invite")}
            </Button>
          )}
        </div>

        <h3 className="mt-10 text-center text-[16px] font-semibold text-ink">{t("social.landing.featuresTitle")}</h3>
        <p className="mt-1 text-center text-[13px] text-ink-3">{t("social.landing.featuresBody")}</p>
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map(({ key, Art }) => (
            <button
              key={key}
              type="button"
              onClick={() => onFeature(key)}
              disabled={!canEdit}
              className="panel panel-hover flex flex-col overflow-hidden text-left transition-colors disabled:cursor-default disabled:hover:translate-y-0"
            >
              <span className="block h-[132px] w-full border-b border-line bg-surface-2 p-3"><Art /></span>
              <span className="block p-4">
                <span className="block text-[14px] font-semibold text-ink">{t(`social.features.${key}.title`)}</span>
                <span className="mt-1 block text-[12.5px] leading-5 text-ink-3">{t(`social.features.${key}.body`)}</span>
              </span>
            </button>
          ))}
        </div>
        {(networks || []).some((n) => !n.configured) && (
          <p className="mt-6 flex items-center justify-center gap-1 text-[11.5px] text-ink-4">
            <Lock aria-hidden="true" className="h-3 w-3" />
            {t("social.landing.notSetUpHint")}
          </p>
        )}
      </div>
    </section>
  );
}
