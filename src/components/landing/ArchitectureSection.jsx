import React, { useState } from "react";
import {
  Cpu,
  Database,
  Lock,
  Zap,
  Check,
  Copy,
  Terminal,
  ShieldCheck
} from "lucide-react";
import { cn } from "@/lib/utils";

export default function ArchitectureSection() {
  const [copied, setCopied] = useState(false);
  const [activeSchema, setActiveSchema] = useState("webhook");

  const webhookJson = `{
  "event": "conversation.message.received",
  "account_id": "subacc_9482103",
  "contact": {
    "id": "cnt_3829104",
    "name": "Alex Vance",
    "phone": "+14158902194",
    "email": "alex@apexscale.io"
  },
  "message": {
    "channel": "whatsapp",
    "message_sid": "SM920194819284",
    "body": "Can you share the pricing sheet?",
    "direction": "inbound",
    "status": "delivered",
    "timestamp": "2026-08-28T15:20:00Z"
  },
  "automation": {
    "pipeline_stage": "Proposal Requested",
    "assigned_rep": "sarah.k@nirantar.app"
  }
}`;

  const cloudFunctionCode = `// Firebase Cloud Functions 2nd Gen + Twilio Voice
exports.voiceOutbound = onRequest({ cors: true }, async (req, res) => {
  const twiml = new VoiceResponse();
  const dial = twiml.dial({
    callerId: verifiedTwilioNumber,
    action: "/webhooks/outbound-call-status"
  });
  dial.number(req.body.To);
  res.type("text/xml").send(twiml.toString());
});`;

  const handleCopy = () => {
    const textToCopy = activeSchema === "webhook" ? webhookJson : cloudFunctionCode;
    navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const techFeatures = [
    {
      icon: Database,
      title: "Realtime Multi-Document Sync",
      desc: "Live Firestore subscriptions keep pipelines, dialer states, and omnichannel threads updated across all team browsers in milliseconds."
    },
    {
      icon: Cpu,
      title: "Serverless 2nd Gen Cloud Functions",
      desc: "Instant event processing for inbound Twilio voice webhooks, WhatsApp callbacks, and SendGrid delivery events with zero cold starts."
    },
    {
      icon: Lock,
      title: "Zero Credential Client Exposure",
      desc: "All Twilio Account SIDs, Auth Tokens, and SendGrid API keys are guarded strictly in server-side Firestore security rules."
    },
    {
      icon: Zap,
      title: "Automatic Webhook Deduplication",
      desc: "Smart idempotency caching by MessageSid and CallSid prevents double-logged activities during carrier network retries."
    }
  ];

  return (
    <section id="architecture" className="py-20 lg:py-32 bg-slate-900 border-y border-slate-800/80 text-white relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-16">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 text-xs font-semibold">
            <Terminal className="w-3.5 h-3.5" />
            <span>Developer & Enterprise Credibility</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            Engineered on Google Cloud & Twilio
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            Built on Firebase 2nd Gen Cloud Functions, real-time Firestore database, and carrier-grade Twilio infrastructure. Rock-solid stability with zero DevOps burden.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          {/* Tech Feature Cards */}
          <div className="lg:col-span-6 space-y-4">
            {techFeatures.map((tf, idx) => (
              <div
                key={idx}
                className="p-4 sm:p-5 rounded-2xl bg-slate-950/70 border border-slate-800/80 hover:border-cyan-500/40 transition-all flex items-start gap-4"
              >
                <div className="w-9 h-9 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 flex items-center justify-center flex-shrink-0 mt-0.5">
                  <tf.icon className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-white mb-1">{tf.title}</h4>
                  <p className="text-xs text-slate-400 leading-relaxed">{tf.desc}</p>
                </div>
              </div>
            ))}
          </div>

          {/* Interactive Code & Schema Explorer */}
          <div className="lg:col-span-6 rounded-2xl border border-slate-800 bg-slate-950 p-5 shadow-2xl space-y-3 font-mono text-xs">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setActiveSchema("webhook")}
                  className={cn(
                    "px-3 py-1 rounded-lg text-xs font-semibold font-sans transition-colors cursor-pointer",
                    activeSchema === "webhook"
                      ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                      : "text-slate-400 hover:text-white"
                  )}
                >
                  Webhook Payload
                </button>
                <button
                  onClick={() => setActiveSchema("functions")}
                  className={cn(
                    "px-3 py-1 rounded-lg text-xs font-semibold font-sans transition-colors cursor-pointer",
                    activeSchema === "functions"
                      ? "bg-blue-500/20 text-blue-300 border border-blue-500/40"
                      : "text-slate-400 hover:text-white"
                  )}
                >
                  Cloud Function
                </button>
              </div>

              <button
                onClick={handleCopy}
                className="flex items-center gap-1 text-[11px] font-sans text-slate-400 hover:text-white px-2 py-1 rounded bg-slate-900 border border-slate-800 transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
            </div>

            {/* Code Body */}
            <pre className="p-3 bg-slate-900/80 rounded-xl text-cyan-300 overflow-x-auto text-[11px] leading-relaxed max-h-80 custom-scrollbar">
              <code>{activeSchema === "webhook" ? webhookJson : cloudFunctionCode}</code>
            </pre>

            <div className="flex items-center justify-between text-[11px] text-slate-400 font-sans pt-1">
              <span className="flex items-center gap-1.5 text-emerald-400 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>REST / Webhook Endpoints Ready</span>
              </span>
              <span>Latency: ~34ms</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
