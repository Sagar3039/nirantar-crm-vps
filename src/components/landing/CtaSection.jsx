import React from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";

export default function CtaSection() {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();

  const handleConsoleClick = () => {
    if (isAuthenticated) {
      if (user?.agency_access || user?.role === "admin") {
        navigate("/dashboard");
      } else if (user?.assigned_subaccounts?.[0]) {
        navigate(`/account/${user.assigned_subaccounts[0]}/launchpad`);
      } else {
        navigate("/dashboard");
      }
    } else {
      navigate("/login");
    }
  };

  return (
    <section className="py-20 lg:py-28 bg-[#FAFAFB] text-slate-900 text-center border-t border-slate-200/80">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl bg-slate-950 p-8 sm:p-14 text-white shadow-2xl space-y-6 relative overflow-hidden">
          {/* Subtle ambient accent glow inside the card */}
          <div className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 w-[400px] h-[200px] bg-blue-600/10 blur-[90px] rounded-full" />

          {/* Center Icon */}
          <div className="flex justify-center relative z-10">
            <div className="w-12 h-12 rounded-2xl bg-orange-500 p-[1px] shadow-lg flex items-center justify-center">
              <div className="w-full h-full bg-slate-900 rounded-[15px] flex items-center justify-center">
                <svg className="w-6 h-6 text-orange-400" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2C9.5 6 6 9.5 6 14C6 17.31 8.69 20 12 20C15.31 20 18 17.31 18 14C18 9.5 14.5 6 12 2ZM12 18C10.34 18 9 16.66 9 15C9 13 11 11.5 12 9.5C13 11.5 15 13 15 15C15 16.66 13.66 18 12 18Z" />
                </svg>
              </div>
            </div>
          </div>

          {/* Title */}
          <div className="space-y-2 relative z-10">
            <h2 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
              Ready to turn customer data into sales success?
            </h2>
            <p className="text-sm sm:text-base text-slate-400 font-normal max-w-xl mx-auto">
              Join 100+ agencies and high-velocity revenue teams scaling on Nirantar CRM today.
            </p>
          </div>

          {/* CTA Buttons */}
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3 relative z-10">
            <button
              onClick={handleConsoleClick}
              className="inline-flex items-center gap-2 px-8 py-3.5 rounded-2xl text-sm font-bold text-slate-950 bg-white hover:bg-slate-100 shadow-xl transition-all duration-150 active:scale-95 cursor-pointer"
            >
              <span>{isAuthenticated ? "Open Console" : "Start 14 Days free trial"}</span>
              <ArrowRight className="w-4 h-4 text-slate-900" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
