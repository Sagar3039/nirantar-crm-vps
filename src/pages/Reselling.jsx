import { GitBranch, DollarSign, TrendingUp, Users } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function Reselling() {
  const stats = [
    { label: "Monthly Recurring Revenue", value: "$0", icon: DollarSign },
    { label: "Total Revenue Last Month", value: "$0", icon: TrendingUp },
    { label: "Active Resellers", value: "0", icon: Users },
  ];

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Reselling</h1>
          <p className="text-sm text-muted-foreground mt-1">Manage your reseller program and pricing</p>
        </div>
        <Button className="gap-2 rounded-xl">Configure Plans</Button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {stats.map((s) => (
          <div key={s.label} className="bg-card border border-border rounded-2xl p-5">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-9 h-9 bg-primary/10 rounded-xl flex items-center justify-center">
                <s.icon className="w-4 h-4 text-primary" />
              </div>
              <p className="text-sm text-muted-foreground">{s.label}</p>
            </div>
            <p className="text-3xl font-bold text-foreground">{s.value}</p>
          </div>
        ))}
      </div>
      <div className="bg-card border border-border rounded-2xl p-8 text-center">
        <GitBranch className="w-10 h-10 mx-auto mb-3 text-muted-foreground opacity-30" />
        <p className="font-medium text-foreground">Set up your reseller program</p>
        <p className="text-sm text-muted-foreground mt-1 mb-4">Create pricing plans and manage reseller subscriptions</p>
        <Button className="rounded-xl">Get Started</Button>
      </div>
    </div>
  );
}