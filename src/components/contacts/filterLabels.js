/**
 * Display names of the contact filter catalogue (src/lib/smartListFilter.js) in the person's language.
 *
 * The catalogue itself stays English: field keys, operator keys, section names and the English labels are what the
 * code matches, saves and sends to the server. Only what is shown goes through t(): standard fields by key
 * (contacts:filters.fields.<key>), operators by field type and key (filters.operators.<type>.<key>), the standard
 * sections. Custom fields and custom field folders are the sub-account's own names: shown as written.
 */
import { useMemo } from "react";
import { useTranslation } from "@/i18n/react";
import { fieldDef, operatorsFor, OPERATORS } from "@/lib/smartListFilter";
import { resolveAssignee } from "@/lib/assignees";

const SECTION_KEYS = { "Contact information": "info", DND: "dnd", "Contact activity": "activity", "Opportunity information": "opportunity", "Client portal": "portal", Attribution: "attribution", "Custom fields": "custom" };

const valueText = (v) => {
  if (Array.isArray(v)) return v.filter((x) => String(x ?? "").trim()).join(", ");
  if (v && typeof v === "object") return [v.from, v.to].map((x) => String(x ?? "").trim() || "…").join(" – ");
  return String(v ?? "").trim();
};

export function filterLabels(t) {
  const fieldLabel = (f) => (!f ? "" : f.custom ? f.label : t(`filters.fields.${f.key}`, { defaultValue: f.label || f.key }));
  const sectionLabel = (s) => (SECTION_KEYS[s] ? t(`filters.sections.${SECTION_KEYS[s]}`, { defaultValue: s }) : s);
  const operatorLabel = (type, o) => (o ? t(`filters.operators.${OPERATORS[type] ? type : "text"}.${o.key}`, { defaultValue: o.label }) : "");
  /** "Tag has any of vip, hot", "Created is today": the chip / summary text of one condition. */
  const describe = (cond, catalog) => {
    const def = fieldDef(catalog, cond?.field);
    const op = operatorsFor(def.type).find((o) => o.key === cond?.operator);
    const label = fieldLabel(def) || cond?.field || "";
    if (!op) return label;
    const opText = operatorLabel(def.type, op);
    if (op.noValue) return t("filters.chip.no_value", { field: label, operator: opText });
    let v = valueText(cond.value);
    if (def.assignee && v) v = resolveAssignee(v, def.members || [])?.name || v;
    // Ids (pipelines, workflows, offers, followers) and option keys read as their names.
    if (def.optionLabels && v) v = (Array.isArray(cond.value) ? cond.value : String(cond.value).split(",")).map((x) => String(x).trim()).filter(Boolean).map((x) => def.optionLabels[x] ?? x).join(", ");
    if (op.days) return t(`filters.chip.days.${op.key}`, { field: label, n: v || "…", defaultValue: `${label} ${op.chip.replace("{n}", v || "…")}` });
    return t("filters.chip.value", { field: label, operator: opText, value: v || "…" });
  };
  return { fieldLabel, sectionLabel, operatorLabel, describe };
}

export function useFilterLabels() {
  const { t } = useTranslation("contacts");
  return useMemo(() => filterLabels(t), [t]);
}
