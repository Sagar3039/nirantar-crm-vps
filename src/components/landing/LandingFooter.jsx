import React from "react";
import { Globe } from "lucide-react";

export default function LandingFooter() {
  return (
    <footer className="bg-white text-slate-700 text-xs border-t border-slate-200">
      {/* Top Section: All Nirantar Products (Firebase exact layout) */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 pb-16 border-b border-slate-200">
          {/* Left Title */}
          <div className="lg:col-span-3 space-y-2">
            <h3 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
              All Nirantar products
            </h3>
            <p className="text-xs text-slate-500">
              One unified CRM and communication ecosystem.
            </p>
          </div>

          {/* Product Directory Columns */}
          <div className="lg:col-span-9 grid grid-cols-1 sm:grid-cols-3 gap-8">
            {/* Column 1: ENGAGE */}
            <div className="space-y-3">
              <p className="text-xs font-mono font-bold uppercase tracking-widest text-slate-900">
                ENGAGE
              </p>
              <ul className="space-y-2 text-xs text-slate-600">
                <li><a href="#engage" className="hover:text-slate-950 transition-colors">Omnichannel Conversations</a></li>
                <li><a href="#engage" className="hover:text-slate-950 transition-colors">Twilio Voice WebRTC Dialer</a></li>
                <li><a href="#engage" className="hover:text-slate-950 transition-colors">WhatsApp Business API</a></li>
                <li><a href="#engage" className="hover:text-slate-950 transition-colors">2-Way SMS & Status Callbacks</a></li>
                <li><a href="#engage" className="hover:text-slate-950 transition-colors">Visual Kanban Pipelines</a></li>
                <li><a href="#engage" className="hover:text-slate-950 transition-colors">Contacts 360 & Smart Lists</a></li>
                <li><a href="#engage" className="hover:text-slate-950 transition-colors">Call Audio Recordings</a></li>
              </ul>
            </div>

            {/* Column 2: AUTOMATE */}
            <div className="space-y-3">
              <p className="text-xs font-mono font-bold uppercase tracking-widest text-slate-900">
                AUTOMATE
              </p>
              <ul className="space-y-2 text-xs text-slate-600">
                <li><a href="#automate" className="hover:text-slate-950 transition-colors">Event-Driven Workflow Engine</a></li>
                <li><a href="#automate" className="hover:text-slate-950 transition-colors">Multi-Tenant Sub-Accounts</a></li>
                <li><a href="#automate" className="hover:text-slate-950 transition-colors">Account Snapshot Cloner</a></li>
                <li><a href="#automate" className="hover:text-slate-950 transition-colors">SendGrid Broadcast Campaigns</a></li>
                <li><a href="#automate" className="hover:text-slate-950 transition-colors">Speed-to-Lead Triggers</a></li>
                <li><a href="#automate" className="hover:text-slate-950 transition-colors">Inbound & Outbound Webhooks</a></li>
                <li><a href="#automate" className="hover:text-slate-950 transition-colors">Voicemail Drop Automation</a></li>
              </ul>
            </div>

            {/* Column 3: SCALE */}
            <div className="space-y-3">
              <p className="text-xs font-mono font-bold uppercase tracking-widest text-slate-900">
                SCALE
              </p>
              <ul className="space-y-2 text-xs text-slate-600">
                <li><a href="#solutions" className="hover:text-slate-950 transition-colors">Master Agency View</a></li>
                <li><a href="#solutions" className="hover:text-slate-950 transition-colors">Granular RBAC Permissions</a></li>
                <li><a href="#solutions" className="hover:text-slate-950 transition-colors">Stripe Payment Invoicing</a></li>
                <li><a href="#solutions" className="hover:text-slate-950 transition-colors">Affiliate & Partner Portal</a></li>
                <li><a href="#solutions" className="hover:text-slate-950 transition-colors">Dedicated 99.99% Cloud SLA</a></li>
                <li><a href="#developers" className="hover:text-slate-950 transition-colors">REST API & Cloud Functions</a></li>
                <li><a href="#pricing" className="hover:text-slate-950 transition-colors">Enterprise Support</a></li>
              </ul>
            </div>
          </div>
        </div>

        {/* Lower Links (Learn, Stay Connected, Support) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-8 py-12 border-b border-slate-200">
          <div className="space-y-3">
            <p className="text-xs font-bold text-slate-900">Learn</p>
            <ul className="space-y-2 text-xs text-slate-600">
              <li><a href="#developers" className="hover:text-slate-950 transition-colors">Developer Guides</a></li>
              <li><a href="#developers" className="hover:text-slate-950 transition-colors">SDK & API Reference</a></li>
              <li><a href="#developers" className="hover:text-slate-950 transition-colors">Twilio Setup Guide</a></li>
              <li><a href="#developers" className="hover:text-slate-950 transition-colors">Agency Playbooks</a></li>
            </ul>
          </div>

          <div className="space-y-3">
            <p className="text-xs font-bold text-slate-900">Stay connected</p>
            <ul className="space-y-2 text-xs text-slate-600">
              <li><a href="#engage" className="hover:text-slate-950 transition-colors">Release Notes (v2.4)</a></li>
              <li><a href="#engage" className="hover:text-slate-950 transition-colors">Nirantar Community</a></li>
              <li><a href="#engage" className="hover:text-slate-950 transition-colors">Follow on X</a></li>
              <li><a href="#engage" className="hover:text-slate-950 transition-colors">Live Webinars</a></li>
            </ul>
          </div>

          <div className="space-y-3">
            <p className="text-xs font-bold text-slate-900">Support</p>
            <ul className="space-y-2 text-xs text-slate-600">
              <li><a href="#faq" className="hover:text-slate-950 transition-colors">Help Center & FAQ</a></li>
              <li><a href="#developers" className="hover:text-slate-950 transition-colors">System Status (99.99%)</a></li>
              <li><a href="#developers" className="hover:text-slate-950 transition-colors">Security Architecture</a></li>
              <li><a href="#pricing" className="hover:text-slate-950 transition-colors">Contact Sales</a></li>
            </ul>
          </div>
        </div>

        {/* Bottom Bar (Google / Firebase Style) */}
        <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-slate-500 text-[11px]">
          <div className="flex flex-wrap items-center gap-4">
            <span className="font-bold text-slate-800">Nirantar CRM</span>
            <a href="#developers" className="hover:text-slate-700">Web App</a>
            <a href="#developers" className="hover:text-slate-700">Android</a>
            <a href="#developers" className="hover:text-slate-700">Desktop</a>
            <a href="#developers" className="hover:text-slate-700">Cloud Platform</a>
          </div>

          <div className="flex items-center gap-4">
            <a href="#faq" className="hover:text-slate-700">Terms</a>
            <a href="#faq" className="hover:text-slate-700">Privacy</a>
            <div className="flex items-center gap-1 text-slate-700 font-medium cursor-pointer">
              <Globe className="w-3.5 h-3.5" />
              <span>English</span>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
