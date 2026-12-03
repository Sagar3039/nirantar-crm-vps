import React, { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FILTER_TYPES, MAX_CONDITIONS, filterTypeOf, normalizeContactFilters } from "@/lib/conversationContactFilters";

/**
 * The inbox's "Filters" drawer, like GoHighLevel's Team inbox: rows of Filter Type / operator / Value joined by AND or
 * OR, "Clear" and the close button at the top, Cancel / Apply at the bottom. Nothing changes until Apply (Clear empties
 * the list and applies at once). Rules: src/lib/conversationContactFilters.js.
 *
 * props: open, onOpenChange, value ({ match, conditions }), onApply(filters), tags ([name]), members ([{ uid, name, email }])
 */
const FIELD = "h-8 w-full min-w-0 rounded-md border border-line-2 bg-surface-2 px-2 text-[12.5px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30";
const blankRow = () => ({ type: "", op: "is", value: "" });

function ValueInput({ row, onChange, tags, members, index }) {
  const def = filterTypeOf(row.type);
  const label = `Value of filter ${index + 1}`;
  if (!def) return <input disabled aria-label={label} placeholder="Value" className={cn(FIELD, "opacity-60")} />;
  if (def.date) return <input type="date" aria-label={label} value={row.value} onChange={(e) => onChange(e.target.value)} className={FIELD} />;
  if (row.type === "assigned" || row.type === "mention") {
    return (
      <select aria-label={label} value={row.value} onChange={(e) => onChange(e.target.value)} className={FIELD}>
        <option value="">Select…</option>
        <option value="me">Me (logged-in user)</option>
        {row.type === "assigned" && <option value="none">Unassigned</option>}
        {members.map((m) => {
          const id = m.uid || m.id;
          return id ? <option key={id} value={id}>{m.name || m.display_name || m.email || id}</option> : null;
        })}
      </select>
    );
  }
  if (row.type === "tag") {
    const listId = `conv-filter-tags-${index}`;
    return (
      <>
        <input list={listId} aria-label={label} placeholder="Tag" value={row.value} onChange={(e) => onChange(e.target.value)} className={FIELD} />
        <datalist id={listId}>{tags.slice(0, 500).map((t) => <option key={t} value={t} />)}</datalist>
      </>
    );
  }
  return (
    <select aria-label={label} value={row.value} onChange={(e) => onChange(e.target.value)} className={FIELD}>
      <option value="">Select…</option>
      {(def.values || []).map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
    </select>
  );
}

export default function ConversationFiltersDrawer({ open, onOpenChange, value, onApply, tags = [], members = [] }) {
  const [match, setMatch] = useState("all");
  const [rows, setRows] = useState([blankRow()]);

  // Every time it opens it shows what is applied now.
  useEffect(() => {
    if (!open) return;
    const v = normalizeContactFilters(value);
    setMatch(v.match);
    setRows(v.conditions.length ? v.conditions.map((c) => ({ ...c })) : [blankRow()]);
  }, [open, value]);

  const setRow = (i, patch) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const changeType = (i, type) => {
    const def = filterTypeOf(type);
    setRow(i, { type, op: def ? def.ops[0].value : "is", value: "" });
  };
  const apply = () => {
    onApply(normalizeContactFilters({ match, conditions: rows }));
    onOpenChange(false);
  };
  const clear = () => {
    setRows([blankRow()]);
    setMatch("all");
    onApply({ match: "all", conditions: [] });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" data-conversation-filters="" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 text-ink sm:max-w-md">
        <div className="flex items-center gap-3 border-b border-line px-4 py-3 pr-12">
          <SheetTitle className="text-[15px] font-semibold text-ink">Filters</SheetTitle>
          <button type="button" onClick={clear} className="ml-auto text-[12.5px] font-medium text-blue-300 hover:text-blue-200">
            Clear
          </button>
        </div>
        <SheetDescription className="sr-only">Show only the conversations that match these conditions.</SheetDescription>

        <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
          {rows.map((row, i) => {
            const def = filterTypeOf(row.type);
            return (
              <React.Fragment key={i}>
                {i > 0 && (
                  <div className="flex justify-center">
                    <select
                      aria-label="Join conditions with"
                      value={match}
                      onChange={(e) => setMatch(e.target.value)}
                      className="h-7 rounded-md border border-line-2 bg-surface-2 px-2 text-[11.5px] font-semibold uppercase text-ink-2"
                    >
                      <option value="all">And</option>
                      <option value="any">Or</option>
                    </select>
                  </div>
                )}
                <div data-filter-row="" className="space-y-1.5 rounded-lg border border-line bg-surface-2/50 p-2.5">
                  <div className="flex items-center gap-1.5">
                    <select aria-label={`Filter type ${i + 1}`} value={row.type} onChange={(e) => changeType(i, e.target.value)} className={FIELD}>
                      <option value="">Filter type…</option>
                      {FILTER_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                    </select>
                    <button
                      type="button"
                      aria-label={`Remove filter ${i + 1}`}
                      onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : [blankRow()]))}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-red-300"
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-1.5">
                    <select aria-label={`Operator ${i + 1}`} value={row.op} disabled={!def} onChange={(e) => setRow(i, { op: e.target.value })} className={FIELD}>
                      {(def?.ops || [{ value: "is", label: "Is" }]).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    <ValueInput row={row} index={i} onChange={(v) => setRow(i, { value: v })} tags={tags} members={members} />
                  </div>
                </div>
              </React.Fragment>
            );
          })}
          {rows.length < MAX_CONDITIONS && (
            <button
              type="button"
              onClick={() => setRows((rs) => [...rs, blankRow()])}
              className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[12.5px] font-medium text-blue-300 hover:bg-surface-3"
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" /> Add filter
            </button>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={apply}>Apply</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
