"use client";
import { useAppliedTheme } from "@/lib/theme"
import { Toaster as Sonner } from "sonner"

const Toaster = ({
  ...props
}) => {
  // The CRM's theme on its own pages; pages with their own look (booking, forms, sites) follow the visitor's device.
  const theme = useAppliedTheme() || "system"

  return (
    (<Sonner
      theme={theme}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton:
            "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton:
            "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props} />)
  );
}

export { Toaster }
