export const TEMPLATE_CATEGORIES = [
  "All Categories",
  "Welcome & Onboarding",
  "Promotional & Offers",
  "Newsletter & Digest",
  "Nurture & Follow-Up",
  "Events & Webinars",
  "Feedback & Reviews"
];

export const SYSTEM_EMAIL_TEMPLATES = [
  {
    id: "sys_welcome_clean",
    name: "Clean Welcome Email",
    category: "Welcome & Onboarding",
    subject: "Welcome to {{company.name}} - Let's get started!",
    desc: "Warm personal welcome with a prominent call to action and getting started steps.", // i18n-ignore: starter template content; desc shown through marketing:templates.system
    editor: "blocks",
    blocks: [
      { id: "b1", type: "heading", content: "Welcome to the family, {{contact.first_name}}!" },
      { id: "b2", type: "text", content: "We are thrilled to have you with us. Our goal is to make sure you achieve real results from day one. Below are three quick steps to get moving:" },
      { id: "b3", type: "text", content: "1. Complete your profile and preferences.\n2. Schedule your introductory walkthrough with our team.\n3. Explore our resources and documentation." },
      { id: "b4", type: "button", label: "Get Started Now", url: "https://example.com/get-started" }, // i18n-ignore: starter template content; desc shown through marketing:templates.system
      { id: "b5", type: "divider" },
      { id: "b6", type: "footer", content: "Need help? Reply directly to this email or reach us at support@example.com." }
    ]
  },
  {
    id: "sys_promo_flash",
    name: "Flash Sale & Limited Offer",
    category: "Promotional & Offers",
    subject: "Exclusive 25% Off - This week only for {{contact.first_name}}",
    desc: "High-converting promotional layout with bold hero, offer details, and expiry warning.", // i18n-ignore: starter template content; desc shown through marketing:templates.system
    editor: "blocks",
    blocks: [
      { id: "b1", type: "heading", content: "Special Invitation: 25% Off All Services" },
      { id: "b2", type: "text", content: "Hi {{contact.first_name}}, as a valued subscriber, we're giving you exclusive early access to our seasonal savings." },
      { id: "b3", type: "text", content: "Use coupon code **SAVE25** at checkout before midnight Sunday to claim your discount." },
      { id: "b4", type: "button", label: "Claim My 25% Discount", url: "https://example.com/special-offer" }, // i18n-ignore: starter template content; desc shown through marketing:templates.system
      { id: "b5", type: "divider" },
      { id: "b6", type: "footer", content: "Offer expires in 72 hours. Cannot be combined with other promotional credits." }
    ]
  },
  {
    id: "sys_newsletter_classic",
    name: "Monthly Insights Newsletter",
    category: "Newsletter & Digest",
    subject: "{{company.name}} Monthly Brief: Trends, Tips & Updates",
    desc: "Editorial newsletter template with article highlights, tips, and team note.", // i18n-ignore: starter template content; desc shown through marketing:templates.system
    editor: "blocks",
    blocks: [
      { id: "b1", type: "heading", content: "The Monthly Digest" },
      { id: "b2", type: "text", content: "Welcome to this month's edition! Here are the key strategies and industry insights our team has curated for you:" },
      { id: "b3", type: "heading", content: "Feature Spotlight: Automating Your Growth" },
      { id: "b4", type: "text", content: "Businesses that automate lead follow-ups within 5 minutes are 9x more likely to convert. Learn how our latest tools make this seamless." },
      { id: "b5", type: "button", label: "Read Full Article", url: "https://example.com/blog/automation-playbook" }, // i18n-ignore: starter template content; desc shown through marketing:templates.system
      { id: "b6", type: "divider" },
      { id: "b7", type: "footer", content: "You received this because you are subscribed to {{company.name}} updates." }
    ]
  },
  {
    id: "sys_followup_call",
    name: "Post-Meeting Follow Up",
    category: "Nurture & Follow-Up",
    subject: "Great speaking with you, {{contact.first_name}} - Next steps",
    desc: "Professional consultation recap with action items and proposal link.", // i18n-ignore: starter template content; desc shown through marketing:templates.system
    editor: "blocks",
    blocks: [
      { id: "b1", type: "heading", content: "Recap & Next Steps" },
      { id: "b2", type: "text", content: "Hi {{contact.first_name}},\n\nThank you for taking the time to speak today. I loved learning more about {{contact.company}} and your current goals." },
      { id: "b3", type: "text", content: "As discussed, here is a summary of what we covered and the proposal we put together for your review:" },
      { id: "b4", type: "button", label: "View Proposal & Next Steps", url: "https://example.com/proposal" }, // i18n-ignore: starter template content; desc shown through marketing:templates.system
      { id: "b5", type: "divider" },
      { id: "b6", type: "text", content: "Feel free to reply directly with any questions or adjustments you'd like to make." }
    ]
  },
  {
    id: "sys_webinar_invite",
    name: "Webinar & Event Registration",
    category: "Events & Webinars",
    subject: "You're invited: Live Strategy Masterclass with {{company.name}}",
    desc: "Invitation template with speaker bio, key takeaways, and one-click RSVP.", // i18n-ignore: starter template content; desc shown through marketing:templates.system
    editor: "blocks",
    blocks: [
      { id: "b1", type: "heading", content: "Join Our Live Workshop" },
      { id: "b2", type: "text", content: "Hi {{contact.first_name}},\n\nWe're hosting a private live session next Thursday covering actionable frameworks to scale your client operations." },
      { id: "b3", type: "text", content: "What we'll cover:\n• Streamlining multi-channel communication\n• Reducing manual follow-up time by 80%\n• Live Q&A with our senior specialists" },
      { id: "b4", type: "button", label: "Reserve My Free Seat", url: "https://example.com/webinar-register" }, // i18n-ignore: starter template content; desc shown through marketing:templates.system
      { id: "b5", type: "divider" },
      { id: "b6", type: "footer", content: "Can't make it live? Register anyway and we'll send you the full recording and slides." }
    ]
  },
  {
    id: "sys_review_request",
    name: "Customer Review & Feedback",
    category: "Feedback & Reviews",
    subject: "How did we do, {{contact.first_name}}? (Takes 30 seconds)",
    desc: "Friendly review request asking for feedback on Google or Trustpilot.", // i18n-ignore: starter template content; desc shown through marketing:templates.system
    editor: "blocks",
    blocks: [
      { id: "b1", type: "heading", content: "Your feedback means the world to us" },
      { id: "b2", type: "text", content: "Hi {{contact.first_name}},\n\nWe strive to give you the absolute best experience possible. If you've enjoyed working with us, would you mind taking 30 seconds to share a quick review?" },
      { id: "b3", type: "button", label: "Leave a Google Review", url: "https://example.com/review" }, // i18n-ignore: starter template content; desc shown through marketing:templates.system
      { id: "b4", type: "divider" },
      { id: "b5", type: "footer", content: "If there's anything we can do better, please reply directly to let us know how we can improve." }
    ]
  }
];
