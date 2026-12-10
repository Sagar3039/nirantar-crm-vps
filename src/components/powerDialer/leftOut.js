import { formatList } from "@/i18n/format";

/** { no_phone: 2, dnd: 1 } -> "2 without a phone number and 1 with Do Not Disturb" ("" when nobody was left out). */
export function leftOutText(t, excluded = {}) {
  const n = (k) => excluded[k] || 0;
  const parts = [
    n("no_phone") && t("powerDialer.left_out.no_phone", { count: n("no_phone") }),
    n("dnd") && t("powerDialer.left_out.dnd", { count: n("dnd") }),
    n("duplicate") && t("powerDialer.left_out.duplicate", { count: n("duplicate") }),
    n("deleted") && t("powerDialer.left_out.deleted", { count: n("deleted") }),
    n("not_visible") && t("powerDialer.left_out.not_visible", { count: n("not_visible") }),
  ].filter(Boolean);
  return parts.length ? formatList(parts) : "";
}
