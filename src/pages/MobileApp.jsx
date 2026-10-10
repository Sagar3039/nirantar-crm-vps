import { Smartphone, Download, Star } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function MobileApp() {
  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-2">
        <h1 className="text-2xl font-bold text-foreground">Mobile App</h1>
        <span className="text-xs bg-orange-500 text-white px-2 py-0.5 rounded font-semibold">New</span>
      </div>
      <div className="bg-card border border-border rounded-2xl p-8 flex flex-col md:flex-row items-center gap-8">
        <div className="w-32 h-32 bg-primary/10 rounded-3xl flex items-center justify-center flex-shrink-0">
          <Smartphone className="w-16 h-16 text-primary" />
        </div>
        <div className="flex-1 text-center md:text-left">
          <h2 className="text-xl font-bold text-foreground">NexusCRM Mobile</h2>
          <p className="text-muted-foreground mt-2">Manage your agency and clients from anywhere. Access contacts, conversations, pipelines, and more on the go.</p>
          <div className="flex items-center gap-1 mt-3 justify-center md:justify-start">
            {[...Array(5)].map((_, i) => <Star key={i} className="w-4 h-4 fill-yellow-400 text-yellow-400" />)}
            <span className="text-sm text-muted-foreground ml-2">4.8 (1,200 reviews)</span>
          </div>
          <div className="flex gap-3 mt-5 justify-center md:justify-start flex-wrap">
            <Button className="gap-2 rounded-xl"><Download className="w-4 h-4" /> App Store</Button>
            <Button variant="outline" className="gap-2 rounded-xl"><Download className="w-4 h-4" /> Google Play</Button>
          </div>
        </div>
      </div>
    </div>
  );
}