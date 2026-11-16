import { cn } from "@/lib/utils";

const radioCard = "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-[13px] transition-colors";

/**
 * Lost reasons for one pipeline: either the account's list (Settings > Opportunities & Pipelines) or a custom list.
 *   custom: boolean; text: the custom list, one reason per line; inherited: the account's list (read-only here).
 *   onChange({ custom?, text? })
 */
export default function LostReasonsEditor({ custom, text, inherited = [], onChange, disabled = false, idPrefix = "lost" }) {
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-[12.5px] font-medium text-ink-2">Lost Reasons</legend>
      <p className="text-[12px] text-ink-3">The choices your team picks from when an opportunity in this pipeline is marked lost.</p>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className={cn(radioCard, !custom ? "border-primary/50 bg-primary/5" : "border-line bg-surface-1 hover:border-line-2")}>
          <input
            type="radio"
            name={`${idPrefix}-mode`}
            className="mt-0.5 accent-[rgb(59,130,246)]"
            checked={!custom}
            onChange={() => onChange({ custom: false })}
          />
          <span>
            <span className="block font-medium text-ink">Use the account&apos;s lost reasons</span>
            <span className="block text-[12px] text-ink-3">Changes made in Settings apply here too.</span>
          </span>
        </label>
        <label className={cn(radioCard, custom ? "border-primary/50 bg-primary/5" : "border-line bg-surface-1 hover:border-line-2")}>
          <input
            type="radio"
            name={`${idPrefix}-mode`}
            className="mt-0.5 accent-[rgb(59,130,246)]"
            checked={custom}
            onChange={() => onChange({ custom: true })}
          />
          <span>
            <span className="block font-medium text-ink">Custom for this pipeline</span>
            <span className="block text-[12px] text-ink-3">Only this pipeline uses this list.</span>
          </span>
        </label>
      </div>

      {custom ? (
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-text`} className="sr-only">Custom lost reasons, one per line</label>
          <textarea
            id={`${idPrefix}-text`}
            rows={5}
            value={text}
            onChange={(e) => onChange({ text: e.target.value })}
            placeholder={"Price too high\nChose a competitor"}
            className="w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] leading-5 text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
          />
          <p className="text-[12px] text-ink-3">One reason per line (up to 30). Leave it empty to use the account&apos;s list.</p>
        </div>
      ) : (
        <ul className="flex flex-wrap gap-1.5" aria-label="Account lost reasons">
          {inherited.map((r) => (
            <li key={r} className="rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-[12px] text-ink-2">{r}</li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
