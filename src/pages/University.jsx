import { Play, Clock } from "lucide-react";

const courses = [
  { title: "Getting Started with NexusCRM", lessons: 8, duration: "2h 15m", level: "Beginner" },
  { title: "Building Your First Funnel", lessons: 12, duration: "3h 40m", level: "Beginner" },
  { title: "Advanced Automation Workflows", lessons: 10, duration: "4h 20m", level: "Advanced" },
  { title: "Email Marketing Mastery", lessons: 15, duration: "5h 10m", level: "Intermediate" },
  { title: "CRM Pipeline Optimization", lessons: 7, duration: "1h 55m", level: "Intermediate" },
  { title: "Agency Growth Strategies", lessons: 9, duration: "3h 00m", level: "Advanced" },
];

const levelColors = { Beginner: "bg-green-100 text-green-700", Intermediate: "bg-blue-100 text-blue-700", Advanced: "bg-orange-100 text-orange-700" };

export default function University() {
  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">University</h1>
        <p className="text-sm text-muted-foreground mt-1">Learn how to grow your agency with expert courses</p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {courses.map(c => (
          <div key={c.title} className="bg-card border border-border rounded-2xl overflow-hidden hover:shadow-md transition-all group cursor-pointer">
            <div className="h-32 bg-blue-50 flex items-center justify-center">
              <div className="w-12 h-12 bg-primary rounded-full flex items-center justify-center group-hover:scale-110 transition-transform">
                <Play className="w-5 h-5 text-white ml-0.5" />
              </div>
            </div>
            <div className="p-4">
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${levelColors[c.level]}`}>{c.level}</span>
              <h3 className="font-semibold text-foreground mt-2">{c.title}</h3>
              <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                <span>{c.lessons} lessons</span>
                <span className="flex items-center gap-1"><Clock className="w-3 h-3" />{c.duration}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}