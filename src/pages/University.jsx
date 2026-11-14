import { Play, Clock, BookOpen } from "lucide-react";
import { Page, PageHeader, StatusPill } from "@/components/app/kit";

const courses = [
  { title: "Getting Started with Nirantar", lessons: 8, duration: "2h 15m", level: "Beginner" },
  { title: "Building Your First Funnel", lessons: 12, duration: "3h 40m", level: "Beginner" },
  { title: "Advanced Automation Workflows", lessons: 10, duration: "4h 20m", level: "Advanced" },
  { title: "Email Marketing Fundamentals", lessons: 15, duration: "5h 10m", level: "Intermediate" },
  { title: "CRM Pipeline Optimization", lessons: 7, duration: "1h 55m", level: "Intermediate" },
  { title: "Agency Growth Strategies", lessons: 9, duration: "3h 00m", level: "Advanced" },
];

const LEVEL_TONE = { Beginner: "green", Intermediate: "blue", Advanced: "amber" };

export default function University() {
  return (
    <Page>
      <PageHeader title="University" description="Short video courses on running and growing your agency." />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {courses.map((c) => (
          <button
            key={c.title}
            type="button"
            className="panel panel-hover group flex flex-col overflow-hidden text-left"
          >
            <div className="grid h-28 w-full place-items-center border-b border-line bg-surface-2">
              <span className="grid h-10 w-10 place-items-center rounded-full border border-line-2 bg-surface-3 text-ink-2 transition-colors group-hover:bg-primary group-hover:text-white">
                <Play className="ml-0.5 h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <div className="p-4">
              <StatusPill tone={LEVEL_TONE[c.level] || "neutral"}>{c.level}</StatusPill>
              <h3 className="mt-2 text-[14px] font-semibold text-ink">{c.title}</h3>
              <div className="mt-2 flex items-center gap-3 text-[12px] text-ink-3">
                <span className="flex items-center gap-1"><BookOpen className="h-3 w-3 text-ink-4" aria-hidden="true" />{c.lessons} lessons</span>
                <span className="flex items-center gap-1"><Clock className="h-3 w-3 text-ink-4" aria-hidden="true" />{c.duration}</span>
              </div>
            </div>
          </button>
        ))}
      </div>
    </Page>
  );
}
