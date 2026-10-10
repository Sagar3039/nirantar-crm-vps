import React, { useState } from "react";
import {
  MessageSquare,
  GitBranch,
  PhoneCall,
  Zap,
  BarChart3,
  CheckCheck,
  Phone,
  PhoneForwarded,
  Mic,
  MicOff,
  Pause,
  Play,
  ArrowRight,
  TrendingUp,
  Clock,
  Sparkles,
  Send,
  Bot
} from "lucide-react";
import { cn } from "@/lib/utils";

export default function InteractiveProductPreview() {
  const [activeTab, setActiveTab] = useState("inbox");
  const [dealStage, setDealStage] = useState("proposal");
  const [isDialing, setIsDialing] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [isOnHold, setIsOnHold] = useState(false);
  const [activeMessageChannel, setActiveMessageChannel] = useState("whatsapp");
  const [replyText, setReplyText] = useState("");
  const [messages, setMessages] = useState([
    {
      id: 1,
      sender: "lead",
      channel: "whatsapp",
      text: "Hi! We're looking to migrate 45 sales reps from HubSpot to Nirantar. Does your phone system support automated call logging & WhatsApp?",
      time: "10:14 AM",
      status: "read"
    },
    {
      id: 2,
      sender: "rep",
      channel: "whatsapp",
      text: "Hello Alex! Yes, absolutely. Nirantar has native Twilio WebRTC dialer and official WhatsApp API built-in with automatic activity logging.",
      time: "10:15 AM",
      status: "delivered"
    },
    {
      id: 3,
      sender: "lead",
      channel: "sms",
      text: "That's great. Can you share a live proposal link or jump on a quick 5-min call?",
      time: "10:18 AM",
      status: "read"
    }
  ]);

  const handleSendMessage = (e) => {
    e.preventDefault();
    if (!replyText.trim()) return;
    const newMsg = {
      id: Date.now(),
      sender: "rep",
      channel: activeMessageChannel,
      text: replyText,
      time: "Just now",
      status: "sent"
    };
    setMessages((prev) => [...prev, newMsg]);
    setReplyText("");
    setTimeout(() => {
      setMessages((prev) =>
        prev.map((m) => (m.id === newMsg.id ? { ...m, status: "delivered" } : m))
      );
    }, 800);
  };

  const tabs = [
    { id: "inbox", label: "Omnichannel Inbox", icon: MessageSquare, badge: "WhatsApp + SMS + Voice" },
    { id: "pipeline", label: "Visual Sales Pipeline", icon: GitBranch, badge: "$1.4M Active" },
    { id: "dialer", label: "WebRTC Power Dialer", icon: PhoneCall, badge: "Twilio Inside" },
    { id: "automation", label: "Workflow Engine", icon: Zap, badge: "No-Code" },
    { id: "analytics", label: "Revenue Analytics", icon: BarChart3, badge: "+42% Velocity" },
  ];

  return (
    <div className="relative mx-auto max-w-6xl rounded-2xl border border-slate-800/80 bg-slate-950/90 shadow-2xl shadow-blue-950/40 backdrop-blur-xl overflow-hidden text-slate-100">
      {/* Top Browser / Window Header */}
      <div className="flex flex-wrap items-center justify-between border-b border-slate-800/80 bg-slate-900/90 px-4 py-3 gap-3">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-rose-500/80 inline-block" />
            <span className="w-3 h-3 rounded-full bg-amber-500/80 inline-block" />
            <span className="w-3 h-3 rounded-full bg-emerald-500/80 inline-block" />
          </div>
          <span className="ml-3 text-xs font-mono text-slate-400 hidden sm:inline-block">
            console.nirantar.app / workspace / omnichannel-hub
          </span>
        </div>

        {/* Live System Indicator */}
        <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-semibold text-emerald-400">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>Real-time Stream Connected</span>
        </div>
      </div>

      {/* Interactive Module Navigation Bar */}
      <div className="flex items-center gap-1 border-b border-slate-800 bg-slate-900/50 p-2 overflow-x-auto custom-scrollbar">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              "flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all duration-200 cursor-pointer",
              activeTab === tab.id
                ? "bg-blue-600 text-white shadow-md shadow-blue-600/30"
                : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/60"
            )}
          >
            <tab.icon className="w-3.5 h-3.5 flex-shrink-0" />
            <span>{tab.label}</span>
            {tab.badge && (
              <span
                className={cn(
                  "text-[10px] px-1.5 py-0.2 rounded-md font-mono font-medium hidden md:inline-block",
                  activeTab === tab.id
                    ? "bg-blue-700/80 text-blue-100"
                    : "bg-slate-800 text-slate-400"
                )}
              >
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Tab Content Canvas */}
      <div className="p-4 sm:p-6 min-h-[480px] bg-slate-950 flex flex-col justify-center">
        {/* TAB 1: OMNICHANNEL INBOX */}
        {activeTab === "inbox" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 h-full">
            {/* Conversations list sidebar */}
            <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-slate-900/60 p-3 flex flex-col space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-slate-800">
                <span className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                  Active Channels (32)
                </span>
                <span className="text-[10px] bg-blue-500/20 text-blue-400 px-1.5 py-0.5 rounded font-bold">
                  2-Way Sync
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="p-2.5 rounded-lg bg-blue-600/20 border border-blue-500/40 cursor-pointer">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">Alex Vance</span>
                    <span className="text-[10px] text-blue-400">10:18 AM</span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-1 text-[11px] text-slate-300">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 flex-shrink-0" />
                    <span className="truncate">Can you share a live proposal link...</span>
                  </div>
                  <div className="flex gap-1.5 mt-2">
                    <span className="text-[9px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded font-medium">
                      WhatsApp
                    </span>
                    <span className="text-[9px] bg-blue-500/20 text-blue-300 px-1.5 py-0.5 rounded font-medium">
                      Deal: $45,000
                    </span>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-slate-800/40 hover:bg-slate-800/80 border border-slate-800 cursor-pointer transition-colors">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">Elena Rostova</span>
                    <span className="text-[10px] text-slate-500">09:42 AM</span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-1 text-[11px] text-slate-400">
                    <span className="truncate">Voice Call Recorded (03:12)</span>
                  </div>
                  <div className="flex gap-1.5 mt-2">
                    <span className="text-[9px] bg-purple-500/20 text-purple-400 px-1.5 py-0.5 rounded font-medium">
                      Twilio Voice
                    </span>
                    <span className="text-[9px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded font-medium">
                      Negotiation
                    </span>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-slate-800/40 hover:bg-slate-800/80 border border-slate-800 cursor-pointer transition-colors">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">Marcus Wright</span>
                    <span className="text-[10px] text-slate-500">Yesterday</span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-1 text-[11px] text-slate-400">
                    <span className="truncate">SendGrid Email: Contract Signed</span>
                  </div>
                  <div className="flex gap-1.5 mt-2">
                    <span className="text-[9px] bg-rose-500/20 text-rose-400 px-1.5 py-0.5 rounded font-medium">
                      SendGrid
                    </span>
                    <span className="text-[9px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded font-medium">
                      Closed Won
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Active Thread Center */}
            <div className="lg:col-span-8 rounded-xl border border-slate-800 bg-slate-900/80 p-4 flex flex-col justify-between">
              {/* Header */}
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center font-bold text-white text-xs shadow-sm">
                    AV
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-white">Alex Vance</span>
                      <span className="text-[10px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded font-semibold">
                        Online
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      VP Revenue @ Apex Scale Corp • +1 (415) 890-2194
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setActiveTab("dialer")}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>Call Rep</span>
                  </button>
                </div>
              </div>

              {/* Message Bubbles */}
              <div className="py-4 space-y-3 max-h-60 overflow-y-auto custom-scrollbar">
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={cn(
                      "flex flex-col max-w-[82%]",
                      msg.sender === "rep" ? "ml-auto items-end" : "mr-auto items-start"
                    )}
                  >
                    <div
                      className={cn(
                        "p-3 rounded-2xl text-xs leading-relaxed shadow-sm",
                        msg.sender === "rep"
                          ? "bg-blue-600 text-white rounded-br-none"
                          : "bg-slate-800 text-slate-200 border border-slate-700/80 rounded-bl-none"
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-[9px] opacity-75 mb-1 font-semibold uppercase">
                        <span>{msg.channel}</span>
                        <span>•</span>
                        <span>{msg.time}</span>
                      </div>
                      <p>{msg.text}</p>
                    </div>
                    <div className="flex items-center gap-1 mt-1 text-[10px] text-slate-400 font-mono">
                      {msg.sender === "rep" && (
                        <>
                          <CheckCheck
                            className={cn(
                              "w-3.5 h-3.5",
                              msg.status === "delivered" ? "text-cyan-400" : "text-slate-500"
                            )}
                          />
                          <span className="capitalize">{msg.status}</span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Interactive Reply Input */}
              <form onSubmit={handleSendMessage} className="pt-3 border-t border-slate-800">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-[11px] text-slate-400 font-medium">Send via:</span>
                  <button
                    type="button"
                    onClick={() => setActiveMessageChannel("whatsapp")}
                    className={cn(
                      "text-[10px] px-2 py-0.5 rounded font-semibold transition-colors cursor-pointer",
                      activeMessageChannel === "whatsapp"
                        ? "bg-emerald-500 text-slate-950 font-bold"
                        : "bg-slate-800 text-slate-400 hover:text-white"
                    )}
                  >
                    WhatsApp API
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveMessageChannel("sms")}
                    className={cn(
                      "text-[10px] px-2 py-0.5 rounded font-semibold transition-colors cursor-pointer",
                      activeMessageChannel === "sms"
                        ? "bg-blue-500 text-white font-bold"
                        : "bg-slate-800 text-slate-400 hover:text-white"
                    )}
                  >
                    Twilio SMS
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveMessageChannel("email")}
                    className={cn(
                      "text-[10px] px-2 py-0.5 rounded font-semibold transition-colors cursor-pointer",
                      activeMessageChannel === "email"
                        ? "bg-purple-500 text-white font-bold"
                        : "bg-slate-800 text-slate-400 hover:text-white"
                    )}
                  >
                    SendGrid Email
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Type an instant reply or type '/' for AI quick responses..."
                    className="flex-1 bg-slate-950 border border-slate-700/80 rounded-xl px-3.5 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500 transition-colors"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-blue-600/30 transition-all cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Send</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* TAB 2: VISUAL DEAL PIPELINE */}
        {activeTab === "pipeline" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <div>
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>Enterprise Enterprise Sales Pipeline Q3</span>
                  <span className="text-[10px] bg-blue-500/20 text-blue-400 px-2 py-0.5 rounded-full font-mono">
                    Total Value: $1,420,000
                  </span>
                </h4>
                <p className="text-xs text-slate-400">
                  Real-time pipeline progression with automated stage triggers
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() =>
                    setDealStage(dealStage === "proposal" ? "closing" : "proposal")
                  }
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Simulate Stage Move</span>
                </button>
              </div>
            </div>

            {/* Pipeline Columns */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              {/* Column 1 */}
              <div className="rounded-xl bg-slate-900/60 border border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                  <span>1. Qualified Leads</span>
                  <span className="text-[10px] text-slate-400 font-mono">3 Deals</span>
                </div>
                <div className="p-3 rounded-lg bg-slate-800/80 border border-slate-700/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">Quantum FinTech</span>
                    <span className="text-xs font-mono font-bold text-emerald-400">$64,000</span>
                  </div>
                  <p className="text-[11px] text-slate-400">35 agent seats requested</p>
                  <div className="flex items-center justify-between pt-1 text-[10px] text-slate-400">
                    <span>Rep: Sarah K.</span>
                    <span className="text-blue-400">80% Prob</span>
                  </div>
                </div>
              </div>

              {/* Column 2 */}
              <div className="rounded-xl bg-slate-900/60 border border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                  <span>2. Demo & Discovery</span>
                  <span className="text-[10px] text-slate-400 font-mono">2 Deals</span>
                </div>
                <div className="p-3 rounded-lg bg-slate-800/80 border border-slate-700/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">Nexus Global Media</span>
                    <span className="text-xs font-mono font-bold text-emerald-400">$120,000</span>
                  </div>
                  <p className="text-[11px] text-slate-400">Multi-tenant subaccount setup</p>
                  <div className="flex items-center justify-between pt-1 text-[10px] text-slate-400">
                    <span>Rep: Michael T.</span>
                    <span className="text-purple-400">90% Prob</span>
                  </div>
                </div>
              </div>

              {/* Column 3 (Simulated active stage) */}
              <div
                className={cn(
                  "rounded-xl border p-3 space-y-2 transition-all duration-300",
                  dealStage === "proposal"
                    ? "bg-blue-950/40 border-blue-500/60 shadow-lg shadow-blue-500/10"
                    : "bg-slate-900/60 border-slate-800"
                )}
              >
                <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                  <span>3. Proposal Sent</span>
                  <span className="text-[10px] text-blue-400 font-mono">Active</span>
                </div>
                {dealStage === "proposal" && (
                  <div className="p-3 rounded-lg bg-blue-600/30 border border-blue-400/80 space-y-2 animate-in fade-in-0 duration-300">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-white">Apex Scale Corp</span>
                      <span className="text-xs font-mono font-bold text-emerald-400">$85,000</span>
                    </div>
                    <p className="text-[11px] text-slate-300">Twilio Voice + 50 Rep Seats</p>
                    <div className="flex items-center justify-between pt-1 text-[10px]">
                      <span className="text-blue-300">Auto-drip: Day 2</span>
                      <span className="text-emerald-400 font-bold">95% Prob</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Column 4 (Closing Negotiation) */}
              <div
                className={cn(
                  "rounded-xl border p-3 space-y-2 transition-all duration-300",
                  dealStage === "closing"
                    ? "bg-emerald-950/40 border-emerald-500/60 shadow-lg shadow-emerald-500/10"
                    : "bg-slate-900/60 border-slate-800"
                )}
              >
                <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                  <span>4. Closing / Won</span>
                  <span className="text-[10px] text-emerald-400 font-mono">Ready to Sign</span>
                </div>
                {dealStage === "closing" && (
                  <div className="p-3 rounded-lg bg-emerald-600/30 border border-emerald-400/80 space-y-2 animate-in zoom-in-95 duration-300">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-white">Apex Scale Corp</span>
                      <span className="text-xs font-mono font-bold text-emerald-300">$85,000</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] text-emerald-300 font-medium">
                      <CheckCheck className="w-3.5 h-3.5" />
                      <span>Contract Out for eSignature</span>
                    </div>
                    <div className="flex items-center justify-between pt-1 text-[10px] text-emerald-200">
                      <span>Stripe Invoice Ready</span>
                      <span className="font-bold">WON 🎉</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: WEBRTC POWER DIALER */}
        {activeTab === "dialer" && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
            {/* Dialer Keypad Widget */}
            <div className="md:col-span-5 mx-auto w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-4">
              <div className="text-center space-y-1">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold text-emerald-400 font-mono">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                  LIVE TWILIO WEBRTC CALL
                </div>
                <h3 className="text-base font-bold text-white pt-1">Alex Vance</h3>
                <p className="text-xs font-mono text-slate-400">+1 (415) 890-2194</p>
                <p className="text-xs font-mono text-blue-400 font-semibold">03:42</p>
              </div>

              {/* Audio Wave Visualizer Simulation */}
              <div className="flex items-center justify-center gap-1 h-10 px-4 bg-slate-950/80 rounded-xl border border-slate-800">
                <span className="w-1 bg-blue-500 rounded-full h-4 animate-pulse" />
                <span className="w-1 bg-indigo-500 rounded-full h-8 animate-pulse delay-75" />
                <span className="w-1 bg-cyan-400 rounded-full h-6 animate-pulse delay-150" />
                <span className="w-1 bg-blue-400 rounded-full h-9 animate-pulse delay-100" />
                <span className="w-1 bg-emerald-400 rounded-full h-5 animate-pulse delay-200" />
                <span className="w-1 bg-indigo-400 rounded-full h-8 animate-pulse delay-300" />
                <span className="w-1 bg-cyan-400 rounded-full h-4 animate-pulse" />
              </div>

              {/* Call Controls */}
              <div className="grid grid-cols-3 gap-2 text-center">
                <button
                  type="button"
                  onClick={() => setIsMuted(!isMuted)}
                  className={cn(
                    "p-3 rounded-xl border text-xs font-semibold flex flex-col items-center gap-1 transition-all cursor-pointer",
                    isMuted
                      ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                      : "bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700"
                  )}
                >
                  {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  <span>{isMuted ? "Unmute" : "Mute"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsOnHold(!isOnHold)}
                  className={cn(
                    "p-3 rounded-xl border text-xs font-semibold flex flex-col items-center gap-1 transition-all cursor-pointer",
                    isOnHold
                      ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                      : "bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700"
                  )}
                >
                  {isOnHold ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                  <span>{isOnHold ? "Resume" : "Hold"}</span>
                </button>

                <button
                  type="button"
                  className="p-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-semibold flex flex-col items-center gap-1 transition-all cursor-pointer"
                >
                  <PhoneForwarded className="w-4 h-4" />
                  <span>Transfer</span>
                </button>
              </div>

              {/* Hangup button */}
              <button
                type="button"
                className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-lg shadow-rose-600/30 transition-all cursor-pointer"
              >
                <Phone className="w-4 h-4 rotate-[135deg]" />
                <span>End Call & Auto-Log Activity</span>
              </button>
            </div>

            {/* Live AI Call Note & Transcription */}
            <div className="md:col-span-7 rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  <Bot className="w-4 h-4 text-cyan-400" />
                  <span className="text-xs font-bold text-white uppercase tracking-wider">
                    AI Live Transcription & Smart Note
                  </span>
                </div>
                <span className="text-[10px] bg-cyan-500/20 text-cyan-300 px-2 py-0.5 rounded font-mono">
                  Streaming
                </span>
              </div>

              <div className="space-y-2 text-xs text-slate-300">
                <p className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                  <strong className="text-blue-400">Alex (Lead):</strong> "We currently spend $1,800/mo across Twilio, HubSpot, and Zapier. If Nirantar consolidates this into one subaccount structure, we're ready to proceed."
                </p>
                <p className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                  <strong className="text-emerald-400">Sarah (Rep):</strong> "We handle the entire stack natively, including Twilio numbers, WhatsApp sandboxes, and SendGrid email with zero per-seat fees."
                </p>
              </div>

              <div className="p-3 rounded-xl bg-blue-950/30 border border-blue-500/30 space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-bold text-blue-300">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>AI Suggested Action</span>
                </div>
                <p className="text-[11px] text-slate-300">
                  Customer has strong buying intent. Proposed next action: Send standard 50-seat Agency proposal via SendGrid and schedule onboarding.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: WORKFLOW AUTOMATION BUILDER */}
        {activeTab === "automation" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h4 className="text-sm font-bold text-white">
                  Multi-Touch Speed-to-Lead Automation Workflow
                </h4>
                <p className="text-xs text-slate-400">
                  Automate outreach within 30 seconds of form submission with conditional branch logic
                </p>
              </div>
              <span className="text-[10px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 px-2.5 py-1 rounded-full font-bold">
                Status: Running
              </span>
            </div>

            {/* Workflow Node Graph */}
            <div className="flex flex-col md:flex-row items-center justify-between gap-3 p-4 rounded-xl bg-slate-900/60 border border-slate-800">
              {/* Node 1 */}
              <div className="w-full md:w-56 p-3 rounded-xl bg-slate-800/90 border border-blue-500/50 shadow-md space-y-1">
                <div className="flex items-center gap-1.5 text-[10px] text-blue-400 font-bold uppercase">
                  <Zap className="w-3 h-3" />
                  <span>1. Trigger Event</span>
                </div>
                <p className="text-xs font-bold text-white">Inbound Lead Form</p>
                <p className="text-[10px] text-slate-400">Webhook from Website / Facebook Lead Ad</p>
              </div>

              <ArrowRight className="w-5 h-5 text-slate-600 hidden md:block flex-shrink-0" />

              {/* Node 2 */}
              <div className="w-full md:w-56 p-3 rounded-xl bg-slate-800/90 border border-purple-500/50 shadow-md space-y-1">
                <div className="flex items-center gap-1.5 text-[10px] text-purple-400 font-bold uppercase">
                  <Bot className="w-3 h-3" />
                  <span>2. AI Qualification</span>
                </div>
                <p className="text-xs font-bold text-white">Score & Filter Lead</p>
                <p className="text-[10px] text-slate-400">If Deal Size &gt; $10k → High Priority Queue</p>
              </div>

              <ArrowRight className="w-5 h-5 text-slate-600 hidden md:block flex-shrink-0" />

              {/* Node 3 */}
              <div className="w-full md:w-56 p-3 rounded-xl bg-slate-800/90 border border-emerald-500/50 shadow-md space-y-1">
                <div className="flex items-center gap-1.5 text-[10px] text-emerald-400 font-bold uppercase">
                  <MessageSquare className="w-3 h-3" />
                  <span>3. Omnichannel Outreach</span>
                </div>
                <p className="text-xs font-bold text-white">Instant WhatsApp & SMS</p>
                <p className="text-[10px] text-slate-400">Send personalized demo booking link</p>
              </div>

              <ArrowRight className="w-5 h-5 text-slate-600 hidden md:block flex-shrink-0" />

              {/* Node 4 */}
              <div className="w-full md:w-56 p-3 rounded-xl bg-slate-800/90 border border-amber-500/50 shadow-md space-y-1">
                <div className="flex items-center gap-1.5 text-[10px] text-amber-400 font-bold uppercase">
                  <PhoneCall className="w-3 h-3" />
                  <span>4. WebRTC Call Connect</span>
                </div>
                <p className="text-xs font-bold text-white">Rep Auto-Dialer</p>
                <p className="text-[10px] text-slate-400">Ring available sales rep within 45s</p>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: REVENUE ANALYTICS */}
        {activeTab === "analytics" && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
                <span className="text-[11px] text-slate-400 font-medium">Monthly Deal Volume</span>
                <p className="text-xl font-bold text-white font-mono">$482,900</p>
                <span className="text-[10px] text-emerald-400 flex items-center gap-1 font-semibold">
                  <TrendingUp className="w-3 h-3" /> +34.2% vs last month
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
                <span className="text-[11px] text-slate-400 font-medium">Avg Speed to Lead</span>
                <p className="text-xl font-bold text-white font-mono">42 Seconds</p>
                <span className="text-[10px] text-emerald-400 flex items-center gap-1 font-semibold">
                  <Clock className="w-3 h-3" /> 8.4x faster than email
                </span>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
                <span className="text-[11px] text-slate-400 font-medium">Omnichannel Delivery</span>
                <p className="text-xl font-bold text-white font-mono">99.82%</p>
                <span className="text-[10px] text-blue-400 font-semibold">Twilio & SendGrid V3</span>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
                <span className="text-[11px] text-slate-400 font-medium">Active Sub-Accounts</span>
                <p className="text-xl font-bold text-white font-mono">148</p>
                <span className="text-[10px] text-purple-400 font-semibold">Multi-Tenant Agency</span>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex items-center justify-between">
              <div>
                <h5 className="text-xs font-bold text-white">Full Attribution Tracking Across Every Touchpoint</h5>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Track revenue from the first Google/Meta ad click to phone call recordings, WhatsApp chats, and final Stripe invoice.
                </p>
              </div>
              <a
                href="#pricing"
                className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1 transition-colors flex-shrink-0"
              >
                <span>View Plans</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
