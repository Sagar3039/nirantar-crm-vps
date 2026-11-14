import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { getPlatformStatusCached } from "@/lib/agencyApi";

/**
 * Shows a banner while the platform admin has maintenance mode on (SystemSettings/platform_config,
 * read through the public `getPlatformStatus` callable). Renders nothing otherwise.
 */
export default function PlatformStatusBanner({ isPlatformAdmin = false }) {
  const [status, setStatus] = useState(null);

  useEffect(() => {
    let alive = true;
    getPlatformStatusCached().then((s) => { if (alive) setStatus(s); });
    return () => { alive = false; };
  }, []);

  if (!status?.maintenanceMode) return null;
  return (
    <div role="status" className="flex flex-shrink-0 items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[12.5px] text-amber-200 sm:px-6">
      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0" />
      <span className="min-w-0">
        {status.maintenanceMessage || "The platform is in maintenance mode. Changes are paused until it ends."}
        {isPlatformAdmin && " You are a platform admin, so your changes still go through."}
      </span>
    </div>
  );
}
