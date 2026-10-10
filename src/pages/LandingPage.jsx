import React, { useEffect } from "react";
import LandingNavbar from "@/components/landing/LandingNavbar";
import HeroSection from "@/components/landing/HeroSection";
import FirebaseStyleCategories from "@/components/landing/FirebaseStyleCategories";
import FeatureHighlights from "@/components/landing/FeatureHighlights";
import IntegrationsRow from "@/components/landing/IntegrationsRow";
import DeveloperTerminal from "@/components/landing/DeveloperTerminal";
import ResourcesGrid from "@/components/landing/ResourcesGrid";
import TrustedLogos from "@/components/landing/TrustedLogos";
import UseCaseBanner from "@/components/landing/UseCaseBanner";
import PricingSection from "@/components/landing/PricingSection";
import FaqSection from "@/components/landing/FaqSection";
import CtaSection from "@/components/landing/CtaSection";
import LandingFooter from "@/components/landing/LandingFooter";

export default function LandingPage() {
  useEffect(() => {
    // Smooth scrolling for hash navigation
    const handleHashChange = () => {
      const hash = window.location.hash;
      if (hash) {
        const el = document.querySelector(hash);
        if (el) {
          el.scrollIntoView({ behavior: "smooth" });
        }
      }
    };

    if (window.location.hash) {
      setTimeout(handleHashChange, 100);
    }
  }, []);

  return (
    <div className="min-h-screen bg-[#FAFAFB] text-slate-900 font-inter antialiased selection:bg-blue-600 selection:text-white">
      {/* 1. Header & Navigation (Clean SaaS Style) */}
      <LandingNavbar />

      <main>
        {/* 2. Hero Section (Cusana-style Clean Hero) */}
        <HeroSection />

        {/* 3. ENGAGE / AUTOMATE Two-Column Category Breakdown */}
        <FirebaseStyleCategories />

        {/* 4. Telephony & Snapshots Feature Highlight Containers */}
        <FeatureHighlights />

        {/* 5. Integrations Row */}
        <IntegrationsRow />

        {/* 6. Multi-Platform Developer Terminal */}
        <DeveloperTerminal />

        {/* 7. News & Guides Editorial Cards */}
        <ResourcesGrid />

        {/* 8. Trusted By Largest Revenue Teams */}
        <TrustedLogos />

        {/* 9. Common Use Cases Banner */}
        <UseCaseBanner />

        {/* 10. Pricing Plans */}
        <PricingSection />

        {/* 11. Frequently Asked Questions */}
        <FaqSection />

        {/* 12. Try Nirantar Today (Bottom CTA) */}
        <CtaSection />
      </main>

      {/* 13. All Nirantar Products Mega Footer */}
      <LandingFooter />
    </div>
  );
}
