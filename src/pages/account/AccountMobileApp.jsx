import { Smartphone, Star, Download } from "lucide-react";

export default function AccountMobileApp() {
  return (
    <div className="p-8 space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Mobile App</h1>
        <p className="text-sm text-muted-foreground mt-1">Download the mobile app to manage your account on the go</p>
      </div>

      <div className="bg-card border border-border rounded-2xl p-8 max-w-xl">
        <div className="flex items-center gap-4 mb-6">
          <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center">
            <Smartphone className="w-8 h-8 text-primary" />
          </div>
          <div>
            <h2 className="text-lg font-bold">NexusCRM Mobile</h2>
            <p className="text-sm text-muted-foreground">Manage leads, conversations & more</p>
            <div className="flex items-center gap-1 mt-1">
              {[...Array(5)].map((_, i) => (
                <Star key={i} className="w-3.5 h-3.5 fill-yellow-400 text-yellow-400" />
              ))}
              <span className="text-xs text-muted-foreground ml-1">4.8 · 2.1k reviews</span>
            </div>
          </div>
        </div>

        <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
          Stay connected with your leads and customers wherever you are. Get real-time notifications, manage conversations, view reports, and close deals — all from your phone.
        </p>

        <div className="flex flex-col sm:flex-row gap-3">
          <a href="https://apple.com/app-store" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-black text-white px-5 py-3 rounded-xl hover:bg-gray-900 transition-colors">
            <Download className="w-5 h-5" />
            <div>
              <p className="text-[10px] leading-none">Download on the</p>
              <p className="text-sm font-semibold leading-tight">App Store</p>
            </div>
          </a>
          <a href="https://play.google.com" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-black text-white px-5 py-3 rounded-xl hover:bg-gray-900 transition-colors">
            <Download className="w-5 h-5" />
            <div>
              <p className="text-[10px] leading-none">Get it on</p>
              <p className="text-sm font-semibold leading-tight">Google Play</p>
            </div>
          </a>
        </div>
      </div>
    </div>
  );
}