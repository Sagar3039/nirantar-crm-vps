import { BatteryMedium, Wifi, Signal } from "lucide-react";
import { cn } from "@/lib/utils";

export default function DevicePhoneMockup({
  type = "text", // "text" | "email"
  name = "",
  subject = "",
  body = "",
  attachments = [],
  businessName = "Your Business",
  businessEmail = "business@yourcompany.com",
  recipientEmail = "customer@email.com"
}) {
  const currentTime = new Date().toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });

  const currentDateFormatted = new Date().toLocaleDateString("en-US", {
    month: "2-digit",
    day: "2-digit",
    year: "numeric"
  });

  const currentDateTimeFormatted = `${currentDateFormatted} at ${new Date().toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  })}`;

  return (
    <div className="w-[300px] h-[540px] rounded-[42px] border-[5px] border-slate-900 bg-white shadow-2xl relative flex flex-col overflow-hidden shrink-0 select-none">
      {/* Top Status Bar & Dynamic Island */}
      <div className="px-5 pt-3 pb-1 flex items-center justify-between text-[11px] font-semibold text-slate-900 shrink-0">
        <span>9:41</span>
        {/* Dynamic Island Notch */}
        <div className="w-24 h-5 bg-black rounded-full flex items-center justify-between px-2.5">
          <div className="w-2 h-2 rounded-full bg-slate-900" />
          <div className="w-1.5 h-1.5 rounded-full bg-emerald-500/40" />
        </div>
        <div className="flex items-center gap-1 text-slate-800">
          <span className="text-[10px] mr-0.5">75%</span>
          <div className="w-5 h-2.5 border border-slate-900 rounded-[3px] p-[1px] flex items-center">
            <div className="h-full w-[75%] bg-emerald-500 rounded-[1px]" />
          </div>
        </div>
      </div>

      {/* Screen Content */}
      <div className="flex-1 overflow-y-auto px-4 py-3 flex flex-col justify-between scrollbar-none">
        {type === "text" ? (
          /* TEXT / SMS PREVIEW */
          <div className="flex flex-col justify-end min-h-full py-2">
            {/* Attachments preview if any */}
            {attachments && attachments.length > 0 && (
              <div className="flex flex-col gap-1.5 items-end mb-2">
                {attachments.map((att, idx) => (
                  <div
                    key={idx}
                    className="max-w-[200px] rounded-xl overflow-hidden border border-slate-200 bg-slate-100 shadow-xs"
                  >
                    {att.url && att.url.match(/\.(jpg|jpeg|png|gif|webp)/i) ? (
                      <img src={att.url} alt="Attachment" className="max-h-28 object-cover w-full" />
                    ) : (
                      <div className="p-2 text-[10px] text-slate-600 truncate flex items-center gap-1">
                        📎 {att.name || att.url || "Attachment"}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Blue SMS Message Bubble */}
            <div className="flex flex-col items-end">
              <div className="bg-[#2563eb] text-white text-xs px-3.5 py-2.5 rounded-2xl rounded-br-xs max-w-[85%] leading-relaxed shadow-xs whitespace-pre-wrap break-words">
                {body.trim() || (
                  <span className="opacity-70 italic">Your snippet message will appear here...</span>
                )}
              </div>
              <span className="text-[10px] text-slate-400 mt-1 mr-1">
                Read {currentTime}
              </span>
            </div>
          </div>
        ) : (
          /* EMAIL PREVIEW */
          <div className="flex flex-col h-full text-slate-800">
            {/* Sender row */}
            <div className="flex items-start gap-2.5 mt-1">
              <div className="w-8 h-8 rounded-full bg-blue-600 text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-2xs">
                ME
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-slate-900 leading-tight truncate">
                  {businessName || "Your Business"}
                </p>
                <p className="text-[11px] text-slate-500 truncate leading-tight mt-0.5">
                  {businessEmail || "business@yourcompany.com"}
                </p>
                <p className="text-[10px] text-slate-400 leading-tight mt-0.5 truncate">
                  To: {recipientEmail || "customer@email.com"}
                </p>
              </div>
            </div>

            {/* Subject & Date */}
            <div className="mt-3">
              <p className="text-xs font-bold text-slate-900 leading-snug">
                {subject.trim() || <span className="text-slate-400 font-normal italic">No subject</span>}
              </p>
              <p className="text-[10px] text-slate-400 mt-0.5">
                {currentDateTimeFormatted}
              </p>
            </div>

            <div className="w-full h-px bg-slate-100 my-2.5" />

            {/* Email Body */}
            <div className="flex-1 text-xs text-slate-800 leading-relaxed overflow-y-auto pr-1">
              {body.trim() ? (
                <div
                  className="prose prose-xs max-w-none text-slate-800 [&_p]:my-1 break-words"
                  dangerouslySetInnerHTML={{ __html: body }}
                />
              ) : (
                <span className="text-slate-400 italic">Your email body will appear here...</span>
              )}

              {/* Attachments chips */}
              {attachments && attachments.length > 0 && (
                <div className="mt-3 pt-2 border-t border-slate-100 flex flex-wrap gap-1.5">
                  {attachments.map((att, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 text-[10px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded border border-slate-200"
                    >
                      📎 {att.name || "Attachment"}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* iOS Home Indicator Bar */}
      <div className="pb-2 pt-1 flex justify-center shrink-0">
        <div className="w-28 h-1 bg-slate-300 rounded-full" />
      </div>
    </div>
  );
}
