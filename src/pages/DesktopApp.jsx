import { Monitor, Download, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export default function DesktopApp() {
  const handleDownload = (os) => {
    toast.info(`Nirantar Desktop for ${os} is currently in private beta.`);
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-2">
        <h1 className="text-2xl font-bold text-foreground">Desktop App</h1>
        <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded font-medium">Coming Soon</span>
      </div>
      <div className="bg-card border border-border rounded-2xl p-8 flex flex-col md:flex-row items-center gap-8">
        <div className="w-32 h-32 bg-primary/10 rounded-3xl flex items-center justify-center flex-shrink-0">
          <Monitor className="w-16 h-16 text-primary" />
        </div>
        <div className="flex-1 text-center md:text-left">
          <h2 className="text-xl font-bold text-foreground">Nirantar Desktop</h2>
          <p className="text-muted-foreground mt-2">A native desktop experience for power users. Faster performance, offline access, and desktop notifications.</p>
          <div className="flex items-center gap-1 mt-3 justify-center md:justify-start">
            {[...Array(5)].map((_, i) => <Star key={i} className="w-4 h-4 fill-yellow-400 text-yellow-400" />)}
            <span className="text-sm text-muted-foreground ml-2">4.9 (850 reviews)</span>
          </div>
          <div className="flex gap-3 mt-5 justify-center md:justify-start flex-wrap">
            <Button className="gap-2 rounded-xl" onClick={() => handleDownload("macOS")}>
              <Download className="w-4 h-4" /> Download for Mac
            </Button>
            <Button variant="outline" className="gap-2 rounded-xl" onClick={() => handleDownload("Windows")}>
              <Download className="w-4 h-4" /> Download for Windows
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}