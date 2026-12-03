import { BRAND } from "../../../lib/brand.js";
import { useEffect, useState } from "react";
import { readAgency } from "@/lib/tenancyWrites";
import { stripUnreadPrefix } from "@/components/notifications/notificationUtils";

const DEFAULT_TITLE = BRAND.name;

/** "#2563eb" -> "221 83% 53%" (the format the --primary CSS variable uses). Returns null for invalid input. */
export function hexToHslTriplet(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let hue = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) hue = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue *= 60;
  }
  return `${Math.round(hue)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

/**
 * Live agency document + its white-label settings (Agency.company_settings.white_label).
 * Used by the agency Layout and the sub-account layout so a saved logo/name/colour shows everywhere.
 */
export default function useAgencyBranding(agencyId) {
  const [state, setState] = useState({ agency: null, loading: Boolean(agencyId) });

  useEffect(() => {
    if (!agencyId) {
      setState({ agency: null, loading: false });
      return undefined;
    }
    setState((s) => ({ ...s, loading: true }));
    // GET /v1/agencies/:id now and whenever the tab gets focus again (a saved branding shows after a switch back).
    let alive = true;
    const load = () => readAgency(agencyId)
      .then((agency) => { if (alive) setState({ agency: agency ? { id: agencyId, ...agency } : null, loading: false }); })
      .catch((err) => {
        console.warn("Could not load agency branding:", err?.message);
        if (alive) setState({ agency: null, loading: false });
      });
    load();
    window.addEventListener("focus", load);
    return () => { alive = false; window.removeEventListener("focus", load); };
  }, [agencyId]);

  const branding = state.agency?.company_settings?.white_label || {};
  return { agency: state.agency, branding, loading: state.loading };
}

/** Applies app name (document title), favicon and primary colour. Call from a layout effect. */
export function useApplyBranding(branding) {
  const title = branding?.app_name || branding?.portal_title || "";
  const favicon = branding?.favicon_url || "";
  const color = branding?.primary_color || "";

  useEffect(() => {
    if (!title) return undefined;
    // Without the bell's "(3) " unread prefix: restoring a saved count would leave a stale one behind.
    const prev = stripUnreadPrefix(document.title);
    document.title = title;
    return () => { document.title = prev || DEFAULT_TITLE; };
  }, [title]);

  useEffect(() => {
    if (!favicon) return undefined;
    let link = document.querySelector("link[rel~='icon']");
    const created = !link;
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    const prev = link.getAttribute("href");
    link.setAttribute("href", favicon);
    return () => {
      if (created) link.remove();
      else if (prev) link.setAttribute("href", prev);
    };
  }, [favicon]);

  useEffect(() => {
    const triplet = hexToHslTriplet(color);
    if (!triplet) return undefined;
    const root = document.documentElement;
    root.style.setProperty("--primary", triplet);
    root.style.setProperty("--ring", triplet);
    return () => {
      root.style.removeProperty("--primary");
      root.style.removeProperty("--ring");
    };
  }, [color]);
}
