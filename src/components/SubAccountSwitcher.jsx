import { useState, useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ChevronDown, ChevronUp, Building2, Check, Search, CornerUpLeft, Home, X, Plus, Globe } from "lucide-react";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";

const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _listDocs = async (coll, sortField, limitNum) => {
  const snap = await getDocs(collection(db, coll));
  let results = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  if (sortField) {
    const desc = sortField.startsWith('-');
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || '';
      const bVal = b[field] || '';
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export default function SubAccountSwitcher({ collapsed }) {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState([]);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(null);
  const ref = useRef(null);
  const navigate = useNavigate();
  const { accountId } = useParams();

  const isPlatformAdmin = Boolean(user?.isPlatformAdmin);
  const isAgencyOwner = Boolean(user?.isAgencyOwner);
  const userAgencyId = user?.agency_id || null;
  const hasAgencyAccess = isPlatformAdmin || isAgencyOwner;
  const assignedIds = Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : [];

  useEffect(() => {
    let isMounted = true;
    const fetchAccounts = async () => {
      try {
        const fetchedMap = new Map();
        if (isPlatformAdmin) {
          // Platform Admin can see all or scoped to activeAgencyId
          let accs = [];
          if (user?.activeAgencyId) {
            const q = query(collection(db, "SubAccount"), where("agency_id", "==", user.activeAgencyId));
            const snap = await getDocs(q);
            accs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          } else {
            const snap = await getDocs(collection(db, "SubAccount"));
            accs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          }
          accs.forEach((a) => fetchedMap.set(a.id, a));
        } else {
          // 1. If Agency Owner, load sub-accounts belonging to their agency
          if (isAgencyOwner && userAgencyId) {
            try {
              const q = query(collection(db, "SubAccount"), where("agency_id", "==", userAgencyId));
              const snap = await getDocs(q);
              snap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
            } catch (err) {
              console.warn("Error fetching agency sub-accounts:", err);
            }
          }
          // 2. Multi-location: Fetch assigned subaccounts for ALL users (including Agency Owners assigned elsewhere)
          if (assignedIds.length > 0) {
            const snaps = await Promise.all(
              assignedIds.map((id) => _getDoc("SubAccount", id).catch(() => null))
            );
            snaps.filter(Boolean).forEach((acc) => fetchedMap.set(acc.id, acc));
          }
          // 3. Fetch subaccounts by owner_uid
          if (user?.uid) {
            try {
              const ownSnap = await getDocs(query(collection(db, "SubAccount"), where("owner_uid", "==", user.uid)));
              ownSnap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
            } catch {}
          }
          // 4. Fetch subaccounts by owner_email / email
          if (user?.email) {
            const cleanUserEmail = user.email.toLowerCase().trim();
            try {
              const emailSnap = await getDocs(query(collection(db, "SubAccount"), where("owner_email", "==", cleanUserEmail)));
              emailSnap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
            } catch {}
            try {
              const emailSnap2 = await getDocs(query(collection(db, "SubAccount"), where("email", "==", cleanUserEmail)));
              emailSnap2.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
            } catch {}
          }
        }
        if (isMounted) {
          setAccounts(Array.from(fetchedMap.values()));
        }
      } catch (err) {
        console.warn("Error fetching accounts in switcher:", err);
        if (isMounted) setAccounts([]);
      }
    };

    fetchAccounts();
    return () => {
      isMounted = false;
    };
  }, [isPlatformAdmin, isAgencyOwner, userAgencyId, user?.activeAgencyId, JSON.stringify(assignedIds)]);

  const accessibleAccounts = accounts.filter((a) => {
    if (isPlatformAdmin) return true;
    if (isAgencyOwner && userAgencyId && a.agency_id === userAgencyId) return true;
    if (assignedIds.includes(a.id)) return true;
    if (user?.uid && a.owner_uid === user.uid) return true;
    const cleanUserEmail = user?.email?.toLowerCase().trim();
    if (cleanUserEmail && (a.owner_email?.toLowerCase() === cleanUserEmail || a.email?.toLowerCase() === cleanUserEmail)) return true;
    return false;
  });

  useEffect(() => {
    if (accountId && accessibleAccounts.length > 0) {
      setCurrent(accessibleAccounts.find((a) => a.id === accountId) || null);
    } else {
      setCurrent(null);
    }
  }, [accountId, accessibleAccounts]);

  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const selectAccount = (acc) => {
    setOpen(false);
    setSearch("");
    navigate(`/account/${acc.id}/dashboard`);
  };

  const goAgency = () => {
    if (!hasAgencyAccess) return;
    setOpen(false);
    setSearch("");
    setCurrent(null);
    navigate("/dashboard");
  };

  const goPlatform = () => {
    if (!isPlatformAdmin) return;
    setOpen(false);
    setSearch("");
    setCurrent(null);
    navigate("/platform/dashboard");
  };

  const filtered = accessibleAccounts.filter((a) => {
    const q = search.toLowerCase().trim();
    if (!q) return true;
    return (
      a.name?.toLowerCase().includes(q) ||
      a.city?.toLowerCase().includes(q) ||
      a.address?.toLowerCase().includes(q)
    );
  });

  const locationLabel = (a) => {
    const parts = [a.city, a.country].filter(Boolean);
    if (parts.length) return parts.join(", ");
    return a.address || a.business_type || "Sub Account";
  };

  // ---- Collapsed: floating panel to the right ----
  if (collapsed) {
    return (
      <div ref={ref} className="relative flex justify-center px-1 font-sans">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className={cn(
            "w-9 h-9 rounded-2xl flex items-center justify-center transition-all border shadow-2xs cursor-pointer",
            current
              ? "bg-blue-600 hover:bg-blue-700 text-white border-blue-600"
              : "bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200"
          )}
          title={current ? current.name : isPlatformAdmin ? "Platform View" : hasAgencyAccess ? "Agency View" : "Select Sub-Account"}
        >
          {current ? (
            <span className="text-xs font-bold uppercase">{current.name?.[0] || "S"}</span>
          ) : isPlatformAdmin ? (
            <Globe className="w-4 h-4 text-blue-600" />
          ) : (
            <Building2 className="w-4 h-4 text-blue-600" />
          )}
        </button>
        {open && (
          <div className="absolute left-full ml-3 top-0 w-80 bg-white border border-slate-200 rounded-3xl shadow-2xl z-50 overflow-hidden text-slate-800 animate-in fade-in-0 zoom-in-95 duration-100">
            <div className="p-3 border-b border-slate-100">
              <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-2xl px-3 py-1.5">
                <Search className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search sub-account..."
                  className="bg-transparent text-xs text-slate-800 outline-none w-full placeholder:text-slate-400 font-medium"
                  autoFocus
                />
                {search && (
                  <button type="button" onClick={() => setSearch("")} className="cursor-pointer">
                    <X className="w-3 h-3 text-slate-400" />
                  </button>
                )}
              </div>
            </div>

            {/* Platform View jump */}
            {isPlatformAdmin && (
              <div className="px-3 pt-2.5">
                <button
                  type="button"
                  onClick={goPlatform}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-blue-600 hover:bg-blue-50 transition-colors text-xs font-bold cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5" />
                  Switch to Platform View
                </button>
              </div>
            )}

            {/* Agency View jump */}
            {hasAgencyAccess && (
              <div className="px-3 pt-1">
                <button
                  type="button"
                  onClick={goAgency}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-xs font-semibold cursor-pointer"
                >
                  <CornerUpLeft className="w-3.5 h-3.5 text-blue-600" />
                  Switch to Agency View
                </button>
              </div>
            )}
            <div className="px-4 pt-2.5 pb-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {hasAgencyAccess ? "All Accounts" : "Assigned Accounts"}
              </p>
            </div>
            <div className="px-2.5 pb-3 max-h-64 overflow-y-auto space-y-1">
              {filtered.map((acc) => {
                const isActive = current?.id === acc.id;
                return (
                  <div
                    key={acc.id}
                    className={cn(
                      "flex items-center gap-2.5 px-3 py-2 rounded-2xl cursor-pointer transition-colors",
                      isActive
                        ? "border border-blue-200 bg-blue-50/70"
                        : "border border-transparent hover:bg-slate-50"
                    )}
                    onClick={() => selectAccount(acc)}
                  >
                    <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-xs font-bold text-slate-700 uppercase flex-shrink-0">
                      {acc.name?.[0] || "A"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-slate-900 truncate">{acc.name}</p>
                      <p className="text-[10px] text-slate-400 truncate">{locationLabel(acc)}</p>
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); navigate(`/account/${acc.id}/dashboard`); }}
                        className="p-1 text-slate-400 hover:text-blue-700 rounded-lg cursor-pointer"
                        title="Open dashboard"
                      >
                        <Home className="w-3.5 h-3.5" />
                      </button>
                      {isActive && <Check className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />}
                    </div>
                  </div>
                );
              })}
              {filtered.length === 0 && (
                <p className="text-xs text-slate-400 text-center py-6">No accounts found</p>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---- Expanded: floating white dropdown to the right ----
  return (
    <div ref={ref} className="relative font-sans">
      {/* Active view trigger */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-2xl bg-slate-50 hover:bg-slate-100/90 border border-slate-200/80 transition-all text-left group shadow-2xs cursor-pointer"
      >
        <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center flex-shrink-0 text-xs font-bold text-white shadow-xs uppercase">
          {current ? current.name?.[0] || "A" : "A"}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-slate-900 truncate">
            {current ? current.name : hasAgencyAccess ? "Agency View" : "Select Sub-Account"}
          </p>
          <p className="text-[10px] text-slate-400 truncate">
            {current ? locationLabel(current) : hasAgencyAccess ? "All Client Accounts" : "Your Assigned Accounts"}
          </p>
        </div>
        {open ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
        )}
      </button>

      {/* Floating white dropdown */}
      {open && (
        <div className="absolute left-full ml-3 top-0 w-[360px] bg-white border border-slate-200 rounded-3xl shadow-2xl z-50 overflow-hidden text-slate-800 animate-in fade-in-0 zoom-in-95 duration-100">
          {/* Search */}
          <div className="p-3 border-b border-slate-100">
            <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-2xl px-3 py-1.5">
              <Search className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search sub-account..."
                className="bg-transparent text-xs text-slate-800 outline-none w-full placeholder:text-slate-400 font-medium"
                autoFocus
              />
              {search && (
                <button type="button" onClick={() => setSearch("")} className="cursor-pointer">
                  <X className="w-3 h-3 text-slate-400" />
                </button>
              )}
            </div>
          </div>

          {/* Switcher Navigation Links */}
          {isPlatformAdmin && (
            <div className="px-3 pt-2.5">
              <button
                type="button"
                onClick={goPlatform}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-blue-600 hover:bg-blue-50 transition-colors text-xs font-bold cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5" />
                Switch to Platform View
              </button>
            </div>
          )}

          {hasAgencyAccess && (
            <div className={cn("px-3", isPlatformAdmin ? "pt-1" : "pt-2.5")}>
              <button
                type="button"
                onClick={goAgency}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-xs font-semibold cursor-pointer"
              >
                <CornerUpLeft className="w-3.5 h-3.5 text-blue-600" />
                Switch to Agency View
              </button>
            </div>
          )}

          {/* Section header */}
          <div className="px-4 pt-2.5 pb-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {hasAgencyAccess ? "All Accounts" : "Assigned Accounts"}
            </p>
          </div>

          {/* Account list */}
          <div className="px-2.5 pb-3 max-h-80 overflow-y-auto space-y-1">
            {filtered.map((acc) => {
              const isActive = current?.id === acc.id;
              return (
                <div
                  key={acc.id}
                  className={cn(
                    "flex items-center gap-2.5 px-3 py-2 rounded-2xl cursor-pointer transition-colors",
                    isActive
                      ? "border border-blue-200 bg-blue-50/70"
                      : "border border-transparent hover:bg-slate-50"
                  )}
                  onClick={() => selectAccount(acc)}
                >
                  <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-xs font-bold text-slate-700 uppercase flex-shrink-0">
                    {acc.name?.[0] || "A"}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-slate-900 truncate">{acc.name}</p>
                    <p className="text-[10px] text-slate-400 truncate">{locationLabel(acc)}</p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); navigate(`/account/${acc.id}/dashboard`); }}
                      className="p-1 text-slate-400 hover:text-blue-700 rounded-lg cursor-pointer"
                      title="Open dashboard"
                    >
                      <Home className="w-3.5 h-3.5" />
                    </button>
                    {isActive && <Check className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />}
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="text-center py-6 px-3 space-y-2">
                <p className="text-xs text-slate-400">No accounts found</p>
                {hasAgencyAccess && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate("/sub-accounts");
                    }}
                    className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Create a new account
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Create New Sub-Account Footer */}
          {hasAgencyAccess && (
            <div className="p-2.5 border-t border-slate-100 bg-slate-50/60">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  navigate("/sub-accounts");
                }}
                className="w-full flex items-center justify-center gap-1.5 py-2 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-xs font-bold shadow-xs transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create New Account</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}