import React, { useState } from "react";
import { Check, Copy, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";

export default function DeveloperTerminal() {
  const [activeTab, setActiveTab] = useState("webrtc");
  const [copied, setCopied] = useState(false);

  const snippets = {
    webrtc: `// In-Browser Twilio WebRTC Voice Dialer
import { Device } from '@twilio/voice-sdk';

const device = new Device(voiceToken, {
  codecPreferences: ['opus', 'pcmu'],
  fakeLocalDTMF: true,
  enableRingingState: true
});

const call = await device.connect({
  params: { To: '+14158902194', subAccountId: 'acc_92841' }
});

call.on('accept', () => console.log('Call connected!'));`,

    sms: `// 2-Way SMS & WhatsApp API Dispatch
await nirantar.messages.send({
  to: '+14158902194',
  channel: 'whatsapp', // or 'sms'
  body: 'Hi Alex! Your demo instance is ready.',
  statusCallback: 'https://nirantarcrm.web.app/webhooks/message-status'
});`,

    webhook: `// Inbound Webhook Event (HTTP POST)
{
  "event": "lead.created",
  "contact": {
    "name": "Sarah Jenkins",
    "phone": "+14158902194",
    "dealValue": 45000
  },
  "subAccountId": "subacc_healthcare_01"
}`,

    functions: `// Firebase Cloud Functions (2nd Gen)
exports.smsInbound = onRequest({ cors: true }, async (req, res) => {
  const { From, Body, MessageSid } = req.body;
  await saveMessageAndTriggerAutomation({ From, Body, MessageSid });
  res.type('text/xml').send('<Response></Response>');
});`
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(snippets[activeTab]);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const tabs = [
    { id: "webrtc", label: "WebRTC Voice" },
    { id: "sms", label: "Twilio SMS & WhatsApp" },
    { id: "webhook", label: "Inbound Webhook" },
    { id: "functions", label: "Cloud Functions" },
  ];

  return (
    <section id="developers" className="py-16 lg:py-24 bg-white text-slate-900 text-center">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <div className="space-y-3">
          <h2 className="text-2xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">
            Easy to integrate across Web, Mobile, and Cloud
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 max-w-2xl mx-auto leading-relaxed">
            Nirantar provides real-time Firestore database sync, serverless Cloud Functions, and high-performance WebRTC telephony SDKs to power your custom applications.
          </p>
        </div>

        <div>
          <a
            href="#pricing"
            className="inline-flex items-center gap-1.5 px-6 py-2 rounded-full border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-800 shadow-xs transition-colors"
          >
            <span>View developer docs</span>
          </a>
        </div>

        {/* Modern Cloud Terminal Box */}
        <div className="mt-8 rounded-3xl bg-[#0B0F19] border border-slate-800 text-left p-4 sm:p-6 shadow-2xl space-y-4">
          {/* Terminal Tab Bar */}
          <div className="flex flex-wrap items-center justify-between border-b border-slate-800 pb-3 gap-3">
            <div className="flex items-center gap-2 overflow-x-auto">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "px-3.5 py-1.5 rounded-xl text-xs font-bold font-mono transition-colors cursor-pointer",
                    activeTab === tab.id
                      ? "bg-blue-600/20 text-blue-400 border border-blue-500/40"
                      : "text-slate-400 hover:text-slate-200"
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              onClick={handleCopy}
              className="flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-white px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>

          {/* Code display */}
          <pre className="text-xs sm:text-sm font-mono text-slate-200 p-2 overflow-x-auto leading-relaxed max-h-64">
            <code>{snippets[activeTab]}</code>
          </pre>

          <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400 font-medium">
            <span className="flex items-center gap-1 text-blue-400 font-bold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Carrier-Grade SLA & Strict Data Encryption</span>
            </span>
            <span className="font-mono">Node.js 20+ & Browser SDK</span>
          </div>
        </div>
      </div>
    </section>
  );
}
