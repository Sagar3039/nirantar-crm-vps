/** The sub-account's team for the owner / follower pickers: the page's list, else asked once; always includes me. */
import { useEffect, useMemo, useState } from "react";
import { auth } from "@/lib/firebase";
import { listAssignees } from "@/lib/crmApi";
import { useTranslation } from "@/i18n/react";

export default function useTeam(accountId, teamMembers, currentUser) {
  const { t } = useTranslation("conversations");
  const [loaded, setLoaded] = useState([]);
  useEffect(() => {
    if (teamMembers?.length || !accountId) return undefined;
    let alive = true;
    listAssignees(accountId).then((list) => { if (alive && list?.length) setLoaded(list); }).catch(() => {});
    return () => { alive = false; };
  }, [teamMembers?.length, accountId]);

  return useMemo(() => {
    const list = [...(teamMembers || []), ...loaded];
    const u = currentUser || auth.currentUser;
    if (u && !list.some((x) => x.id === u.uid || x.email === u.email)) {
      const me = u.displayName || u.email?.split("@")[0] || t("context.myself");
      list.push({ id: u.uid || "me", email: u.email || "", name: me, full_name: me, role: "Admin" });
    }
    const seen = new Set();
    return list.flatMap((m) => {
      const key = m.email || m.id;
      if (!key || seen.has(key)) return [];
      seen.add(key);
      const name = m.full_name || m.name || m.display_name || (m.first_name ? `${m.first_name} ${m.last_name || ""}`.trim() : m.email);
      return [{ ...m, name, full_name: name }];
    });
  }, [teamMembers, loaded, currentUser, t]);
}
