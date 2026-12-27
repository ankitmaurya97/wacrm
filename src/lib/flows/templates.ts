/**
 * Starter flow templates.
 *
 * Three pre-canned flows users can clone with one click instead of
 * building from scratch. Each template is a plain JS object describing
 * the same shape `/api/flows` PUT accepts — name, trigger config,
 * entry_node_id, fallback_policy, nodes[] — keyed by a stable
 * `slug`.
 *
 * The clone path (`/api/flows` POST with `template_slug`) creates a
 * NEW flow_row + flow_nodes rows for the user. `node_key`s are kept
 * verbatim (they're stable strings, not UUIDs, so cloning never
 * needs to rewrite edge references).
 *
 * Choosing a single static module over a DB-backed gallery for v1
 * because: (a) the set is small and changes with code releases, not
 * data; (b) keeps templates portable across self-hosted instances
 * without migrations; (c) editing in source is the lowest-friction
 * way to add the next template.
 */

import type {
  CollectInputNodeConfig,
  ConditionNodeConfig,
  FlowTriggerType,
  HandoffNodeConfig,
  KeywordTriggerConfig,
  SendButtonsNodeConfig,
  SendListNodeConfig,
  SendMessageNodeConfig,
  StartNodeConfig,
} from "./types";
import { getT } from "@/lib/i18n/translate";

export type FlowTemplateNodeType =
  | "start"
  | "send_message"
  | "send_buttons"
  | "send_list"
  | "send_media"
  | "send_location"
  | "send_template"
  | "collect_input"
  | "condition"
  | "set_tag"
  | "update_contact_field"
  | "create_deal"
  | "wait"
  | "ai_qa"
  | "handoff"
  | "end";

export interface FlowTemplateNode {
  node_key: string;
  node_type: FlowTemplateNodeType;
  config:
    | StartNodeConfig
    | SendMessageNodeConfig
    | SendButtonsNodeConfig
    | SendListNodeConfig
    | CollectInputNodeConfig
    | ConditionNodeConfig
    | HandoffNodeConfig
    | Record<string, unknown>;
}

export interface FlowTemplate {
  slug: string;
  name: string;
  description: string;
  /** Used by the gallery to surface a relevant icon. lucide-react name. */
  icon: "MessageSquare" | "HelpCircle" | "UserPlus";
  trigger_type: FlowTriggerType;
  trigger_config: KeywordTriggerConfig | Record<string, unknown>;
  entry_node_id: string;
  nodes: FlowTemplateNode[];
}

const t = getT("StarterFlows");

/** Comma-separated keyword list from the catalogue → trimmed array. */
function keywords(key: string): string[] {
  return t(key)
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}

// ============================================================
// 1. Welcome menu — the example from the owner's brief
// ============================================================
const WELCOME_MENU: FlowTemplate = {
  slug: "welcome_menu",
  name: t("welcome_menu.name"),
  description: t("welcome_menu.description"),
  icon: "MessageSquare",
  trigger_type: "keyword",
  trigger_config: { keywords: keywords("welcome_menu.keywords"), match_type: "contains" },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "welcome" },
    },
    {
      node_key: "welcome",
      node_type: "send_buttons",
      config: {
        text: t("welcome_menu.text"),
        footer_text: t("welcome_menu.footer"),
        buttons: [
          {
            reply_id: "existing",
            title: t("welcome_menu.existingButton"),
            next_node_key: "existing_handoff",
          },
          {
            reply_id: "new",
            title: t("welcome_menu.newButton"),
            next_node_key: "new_handoff",
          },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "existing_handoff",
      node_type: "handoff",
      config: {
        note: t("welcome_menu.existingNote"),
      } as HandoffNodeConfig,
    },
    {
      node_key: "new_handoff",
      node_type: "handoff",
      config: {
        note: t("welcome_menu.newNote"),
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 2. FAQ bot — list-message answers, fully automated
// ============================================================
const FAQ_BOT: FlowTemplate = {
  slug: "faq_bot",
  name: t("faq_bot.name"),
  description: t("faq_bot.description"),
  icon: "HelpCircle",
  trigger_type: "keyword",
  trigger_config: {
    keywords: keywords("faq_bot.keywords"),
    match_type: "contains",
  },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "topics" },
    },
    {
      node_key: "topics",
      node_type: "send_list",
      config: {
        text: t("faq_bot.text"),
        button_label: t("faq_bot.buttonLabel"),
        sections: [
          {
            title: t("faq_bot.commonSection"),
            rows: [
              {
                reply_id: "hours",
                title: t("faq_bot.hoursRow"),
                next_node_key: "answer_hours",
              },
              {
                reply_id: "pricing",
                title: t("faq_bot.pricingRow"),
                next_node_key: "answer_pricing",
              },
              {
                reply_id: "refunds",
                title: t("faq_bot.refundsRow"),
                next_node_key: "answer_refunds",
              },
            ],
          },
          {
            title: t("faq_bot.otherSection"),
            rows: [
              {
                reply_id: "human",
                title: t("faq_bot.humanRow"),
                next_node_key: "human_handoff",
              },
            ],
          },
        ],
      } as SendListNodeConfig,
    },
    {
      node_key: "answer_hours",
      node_type: "send_message",
      config: {
        text: t("faq_bot.hoursAnswer"),
        next_node_key: "end",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "answer_pricing",
      node_type: "send_message",
      config: {
        text: t("faq_bot.pricingAnswer"),
        next_node_key: "end",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "answer_refunds",
      node_type: "send_message",
      config: {
        text: t("faq_bot.refundsAnswer"),
        next_node_key: "end",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "human_handoff",
      node_type: "handoff",
      config: {
        note: t("faq_bot.humanNote"),
      } as HandoffNodeConfig,
    },
    {
      node_key: "end",
      node_type: "end",
      config: {},
    },
  ],
};

// ============================================================
// 3. Lead capture — collect_input chain, ends in a handoff
// ============================================================
const LEAD_CAPTURE: FlowTemplate = {
  slug: "lead_capture",
  name: t("lead_capture.name"),
  description: t("lead_capture.description"),
  icon: "UserPlus",
  trigger_type: "first_inbound_message",
  trigger_config: {},
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "intro" },
    },
    {
      node_key: "intro",
      node_type: "send_message",
      config: {
        text: t("lead_capture.intro"),
        next_node_key: "ask_name",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "ask_name",
      node_type: "collect_input",
      config: {
        prompt_text: t("lead_capture.askName"),
        var_key: "name",
        next_node_key: "ask_email",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_email",
      node_type: "collect_input",
      config: {
        prompt_text: t("lead_capture.askEmail", { name: "{{vars.name}}" }),
        var_key: "email",
        next_node_key: "ask_company",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_company",
      node_type: "collect_input",
      config: {
        prompt_text: t("lead_capture.askCompany"),
        var_key: "company",
        next_node_key: "handoff",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        note: t("lead_capture.handoffNote", {
          name: "{{vars.name}}",
          email: "{{vars.email}}",
          company: "{{vars.company}}",
        }),
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 4. Real Estate: Project Inquiry & Qualification (Template Reply)
// ============================================================
const REAL_ESTATE_PROJECT_INQUIRY: FlowTemplate = {
  slug: "real_estate_project_inquiry",
  name: "Real Estate — Project Inquiry & Qualification",
  description:
    "Triggers when a buyer replies to a project launch template. Qualifies configuration, budget, and site-visit interest, then assigns via round-robin.",
  icon: "UserPlus",
  trigger_type: "template_reply",
  trigger_config: {
    template_names: ["project_launch_brochure"],
    button_payloads: ["Get Brochure", "Book Site Visit"],
  },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "ask_config" },
    },
    {
      node_key: "ask_config",
      node_type: "send_buttons",
      config: {
        text: "Thanks for your interest in {{vars.project_name}}! Which configuration are you looking for?",
        buttons: [
          { reply_id: "2bhk", title: "2 BHK", next_node_key: "ask_budget" },
          { reply_id: "3bhk", title: "3 BHK", next_node_key: "ask_budget" },
          { reply_id: "4bhk_plus", title: "4 BHK / Villa", next_node_key: "ask_budget" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "ask_budget",
      node_type: "collect_input",
      config: {
        prompt_text: "What is your approximate budget (e.g. 25000000)?",
        var_key: "budget",
        validation: "number",
        retry_prompt: "Please enter a numeric budget amount (e.g. 25000000).",
        next_node_key: "ask_visit_date",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_visit_date",
      node_type: "collect_input",
      config: {
        prompt_text: "Would you like to schedule a site visit? Reply with your preferred date (e.g. 2026-12-30).",
        var_key: "visit_date",
        validation: "date",
        retry_prompt: "Please share a valid date (e.g. 2026-12-30 or 30/12/2026).",
        next_node_key: "confirm_and_handoff",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "confirm_and_handoff",
      node_type: "send_message",
      config: {
        text: "Thank you! Our property advisor will confirm your site visit for {{vars.visit_date}} shortly.",
        next_node_key: "handoff",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "Qualified Real Estate Lead — Project: {{vars.project_name}}, Budget: {{vars.budget}}, Preferred Visit: {{vars.visit_date}}",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 5. Real Estate: Site Visit Booking & Location Pin
// ============================================================
const REAL_ESTATE_SITE_VISIT: FlowTemplate = {
  slug: "real_estate_site_visit",
  name: "Real Estate — Site Visit & Location Pin",
  description:
    "Captures preferred visit date, sends the property experience-center WhatsApp location pin, and hands off via round-robin.",
  icon: "HelpCircle",
  trigger_type: "keyword",
  trigger_config: { keywords: ["site visit", "visit", "location", "directions"] },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "ask_date" },
    },
    {
      node_key: "ask_date",
      node_type: "collect_input",
      config: {
        prompt_text: "We'd love to host you! What date works best for your site visit (e.g. 2026-12-30)?",
        var_key: "visit_date",
        validation: "date",
        retry_prompt: "Please enter a valid date (e.g. 2026-12-30).",
        next_node_key: "send_pin",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "send_pin",
      node_type: "send_location",
      config: {
        latitude: 28.4089,
        longitude: 77.0422,
        name: "Millennium PropTech Experience Center",
        address: "Update with your project coordinates",
        next_node_key: "handoff",
      },
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "Site visit requested for {{vars.visit_date}}",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 6. Real Estate: Multi-Project Master Router
// ============================================================
const REAL_ESTATE_MASTER_ROUTER: FlowTemplate = {
  slug: "real_estate_master_router",
  name: "Real Estate — Multi-Project Master Router",
  description:
    "Greets organic first-time inquiries with a WhatsApp List of your active projects and routes each selection.",
  icon: "MessageSquare",
  trigger_type: "first_inbound_message",
  trigger_config: {},
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "pick_project" },
    },
    {
      node_key: "pick_project",
      node_type: "send_list",
      config: {
        text: "Welcome! Which property project would you like details for?",
        button_label: "View Projects",
        sections: [
          {
            title: "Featured Projects",
            rows: [
              {
                reply_id: "project_1",
                title: "Project 1",
                description: "3 & 4 BHK Residences",
                next_node_key: "handoff",
              },
              {
                reply_id: "project_2",
                title: "Project 2",
                description: "Luxury Villas & Penthouses",
                next_node_key: "handoff",
              },
            ],
          },
        ],
      } as SendListNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "Organic inquiry routed from Master Project Picker",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 7. Real Estate: Click-to-WhatsApp Ad Instant Concierge
// ============================================================
const REAL_ESTATE_CTWA_AD_CONCIERGE: FlowTemplate = {
  slug: "real_estate_ctwa_ad_concierge",
  name: "Real Estate — Click-to-WhatsApp Ad Concierge",
  description:
    "Greets buyers arriving from a Meta Click-to-WhatsApp Ad with quick actions (Brochure, Pricing, Site Visit), AI Q&A for RERA/amenities, and round-robin handoff.",
  icon: "MessageSquare",
  trigger_type: "ad_referral",
  trigger_config: { match_any: true },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "ad_menu" },
    },
    {
      node_key: "ad_menu",
      node_type: "send_buttons",
      config: {
        text: "Welcome! Thanks for clicking our ad for {{vars.project_name}}. How would you like to explore this property?",
        buttons: [
          { reply_id: "brochure", title: "Get Brochure", next_node_key: "send_brochure_msg" },
          { reply_id: "pricing", title: "Pricing & Plans", next_node_key: "ai_questions" },
          { reply_id: "visit", title: "Book Site Visit", next_node_key: "ask_visit_date" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "send_brochure_msg",
      node_type: "send_message",
      config: {
        text: "Here are the project highlights for {{vars.project_name}} ({{vars.project_location}}). Brochure: {{vars.project_brochure_url}}",
        next_node_key: "ai_questions",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "ai_questions",
      node_type: "ai_qa",
      config: {
        prompt_text: "Feel free to ask any question about pricing, RERA, floor plans, or amenities — or reply 'visit' to speak with an advisor.",
        max_turns: 3,
        exit_keywords: ["visit", "agent", "call", "book"],
        next_node_key: "ask_visit_date",
      },
    },
    {
      node_key: "ask_visit_date",
      node_type: "collect_input",
      config: {
        prompt_text: "What date works best for a private site visit or advisor callback (e.g. 2026-12-30)?",
        var_key: "visit_date",
        validation: "date",
        retry_prompt: "Please enter a valid date (e.g. 2026-12-30 or 30/12/2026).",
        next_node_key: "handoff",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "CTWA Ad Lead — Project: {{vars.project_name}}, Ad: {{vars.ad_headline}}, Preferred Date: {{vars.visit_date}}",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 8. Real Estate: Buy vs. Rent vs. Invest Qualification
// ============================================================
const REAL_ESTATE_BUY_RENT_INVEST: FlowTemplate = {
  slug: "real_estate_buy_rent_invest",
  name: "Real Estate — Buy / Rent / Invest Qualifier",
  description:
    "Qualifies organic buyers, tenants, and investors by intent, preferred location, configuration, budget (validated), and move-in timeline.",
  icon: "UserPlus",
  trigger_type: "keyword",
  trigger_config: { keywords: ["buy", "rent", "invest", "property", "flat", "apartment"] },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "ask_intent" },
    },
    {
      node_key: "ask_intent",
      node_type: "send_buttons",
      config: {
        text: "Welcome! Are you looking to buy, rent, or invest in commercial/residential property?",
        buttons: [
          { reply_id: "buy", title: "Buy Property", next_node_key: "ask_area" },
          { reply_id: "rent", title: "Rent Property", next_node_key: "ask_area" },
          { reply_id: "invest", title: "Invest / Commercial", next_node_key: "ask_area" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "ask_area",
      node_type: "collect_input",
      config: {
        prompt_text: "Which locality or area do you prefer?",
        var_key: "preferred_area",
        next_node_key: "ask_bhk",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_bhk",
      node_type: "send_buttons",
      config: {
        text: "What property configuration are you looking for?",
        buttons: [
          { reply_id: "2bhk", title: "2 BHK", next_node_key: "ask_budget" },
          { reply_id: "3bhk", title: "3 BHK", next_node_key: "ask_budget" },
          { reply_id: "4bhk_villa", title: "4 BHK / Villa", next_node_key: "ask_budget" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "ask_budget",
      node_type: "collect_input",
      config: {
        prompt_text: "What is your approximate budget (numbers only, e.g. 20000000)?",
        var_key: "budget",
        validation: "number",
        retry_prompt: "Please share a numeric budget amount (e.g. 20000000).",
        next_node_key: "ask_timeline",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_timeline",
      node_type: "send_buttons",
      config: {
        text: "When are you planning to move in or finalize?",
        buttons: [
          { reply_id: "immediate", title: "Immediate", next_node_key: "handoff" },
          { reply_id: "3_6m", title: "3–6 Months", next_node_key: "handoff" },
          { reply_id: "6m_plus", title: "6+ Months", next_node_key: "handoff" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "Qualified Inquiry — Area: {{vars.preferred_area}}, Budget: {{vars.budget}}",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 9. Real Estate: Property Owner / Seller Listing Intake
// ============================================================
const REAL_ESTATE_SELLER_LISTING: FlowTemplate = {
  slug: "real_estate_seller_listing",
  name: "Real Estate — Owner / Seller Listing Intake",
  description:
    "Captures resale and rental listings directly from property owners: property type, location, expected price, and owner email.",
  icon: "UserPlus",
  trigger_type: "keyword",
  trigger_config: { keywords: ["sell", "list property", "rent out", "owner"] },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "ask_listing_type" },
    },
    {
      node_key: "ask_listing_type",
      node_type: "send_buttons",
      config: {
        text: "We'd love to help market your property! Are you looking to sell or rent it out?",
        buttons: [
          { reply_id: "sell_prop", title: "Sell Property", next_node_key: "ask_prop_details" },
          { reply_id: "rent_out", title: "Rent Out", next_node_key: "ask_prop_details" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "ask_prop_details",
      node_type: "collect_input",
      config: {
        prompt_text: "Please share your property type, size (sq. ft.), and society/location.",
        var_key: "property_details",
        next_node_key: "ask_expected_price",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_expected_price",
      node_type: "collect_input",
      config: {
        prompt_text: "What is your expected selling price or monthly rent (numeric)?",
        var_key: "expected_price",
        validation: "number",
        retry_prompt: "Please enter a valid number for your expected price/rent.",
        next_node_key: "ask_owner_email",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_owner_email",
      node_type: "collect_input",
      config: {
        prompt_text: "Finally, share your email address so our listing team can send the valuation & mandate.",
        var_key: "owner_email",
        validation: "email",
        retry_prompt: "Please enter a valid email address (e.g. name@example.com).",
        save_to_field: "email",
        next_node_key: "handoff",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "Owner Listing Intake — Details: {{vars.property_details}}, Expected: {{vars.expected_price}}, Email: {{vars.owner_email}}",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 10. Real Estate: Home Loan & EMI Eligibility Pre-Check
// ============================================================
const REAL_ESTATE_HOME_LOAN_EMI: FlowTemplate = {
  slug: "real_estate_home_loan_emi",
  name: "Real Estate — Home Loan & EMI Pre-Check",
  description:
    "Pre-qualifies buyers needing home financing: employment type, loan amount, down-payment readiness, and callback time.",
  icon: "HelpCircle",
  trigger_type: "keyword",
  trigger_config: { keywords: ["loan", "emi", "finance", "mortgage"] },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "ask_employment" },
    },
    {
      node_key: "ask_employment",
      node_type: "send_buttons",
      config: {
        text: "We can connect you with our banking partners for fast home loan pre-approval. What is your employment profile?",
        buttons: [
          { reply_id: "salaried", title: "Salaried", next_node_key: "ask_loan_amount" },
          { reply_id: "self_emp", title: "Self-Employed", next_node_key: "ask_loan_amount" },
          { reply_id: "business", title: "Business Owner", next_node_key: "ask_loan_amount" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "ask_loan_amount",
      node_type: "collect_input",
      config: {
        prompt_text: "What approximate home loan amount are you looking for?",
        var_key: "loan_amount",
        validation: "number",
        retry_prompt: "Please enter a numeric loan amount (e.g. 15000000).",
        next_node_key: "ask_callback",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_callback",
      node_type: "collect_input",
      config: {
        prompt_text: "What time works best for our home-loan advisor to call you?",
        var_key: "callback_time",
        next_node_key: "handoff",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "Home Loan Pre-Check — Loan Amount: {{vars.loan_amount}}, Callback: {{vars.callback_time}}",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 11. Real Estate: NRI / Outstation Virtual Tour Concierge
// ============================================================
const REAL_ESTATE_NRI_VIRTUAL_TOUR: FlowTemplate = {
  slug: "real_estate_nri_virtual_tour",
  name: "Real Estate — NRI / Virtual Tour Concierge",
  description:
    "Tailored for overseas and outstation buyers: captures country/timezone, live vs. recorded video tour preference, and email for e-brochures.",
  icon: "MessageSquare",
  trigger_type: "keyword",
  trigger_config: { keywords: ["nri", "virtual tour", "video call", "overseas"] },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "ask_country" },
    },
    {
      node_key: "ask_country",
      node_type: "collect_input",
      config: {
        prompt_text: "Welcome! Which country / time zone are you messaging from so we schedule at your convenience?",
        var_key: "buyer_timezone",
        next_node_key: "ask_tour_type",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "ask_tour_type",
      node_type: "send_buttons",
      config: {
        text: "How would you like to view the property?",
        buttons: [
          { reply_id: "live_tour", title: "Live Video Tour", next_node_key: "ask_email" },
          { reply_id: "recorded_tour", title: "Recorded Tour + PDF", next_node_key: "ask_email" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "ask_email",
      node_type: "collect_input",
      config: {
        prompt_text: "Share your email address so we can send the e-brochure, RERA docs, and video-call invite.",
        var_key: "buyer_email",
        validation: "email",
        retry_prompt: "Please provide a valid email address.",
        save_to_field: "email",
        next_node_key: "handoff",
      } as CollectInputNodeConfig,
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "NRI / Virtual Tour Lead — Timezone: {{vars.buyer_timezone}}, Email: {{vars.buyer_email}}",
      } as HandoffNodeConfig,
    },
  ],
};

// ============================================================
// 12. Real Estate: No-Reply 3-Day Drip & Re-Engagement (Meta Compliant)
// ============================================================
const REAL_ESTATE_3DAY_DRIP: FlowTemplate = {
  slug: "real_estate_3day_drip",
  name: "Real Estate — 3-Day Drip & Re-Engagement",
  description:
    "Waits 4 hours after brochure delivery (interrupts immediately into AI Q&A if buyer replies), then sends an approved Meta template after 3 days of silence.",
  icon: "MessageSquare",
  trigger_type: "template_reply",
  trigger_config: {
    template_names: ["project_launch_brochure"],
    button_payloads: ["Get Brochure"],
  },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "send_intro" },
    },
    {
      node_key: "send_intro",
      node_type: "send_message",
      config: {
        text: "Thank you for your interest in {{vars.project_name}}! Let us know if you have any questions about floor plans or pricing.",
        next_node_key: "wait_4h",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "wait_4h",
      node_type: "wait",
      config: {
        amount: 4,
        unit: "hours",
        on_timeout_next: "check_in_same_day",
        on_reply_next: "ai_qa_reply",
      },
    },
    {
      node_key: "check_in_same_day",
      node_type: "send_message",
      config: {
        text: "Just checking in — did you get a chance to review the brochure? Reply anytime and we'll be happy to arrange a private site tour.",
        next_node_key: "wait_3d",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "wait_3d",
      node_type: "wait",
      config: {
        amount: 3,
        unit: "days",
        on_timeout_next: "send_day3_template",
        on_reply_next: "ai_qa_reply",
      },
    },
    {
      node_key: "send_day3_template",
      node_type: "send_template",
      config: {
        template_name: "project_followup_checkin",
        language: "en_US",
        next_node_key: "done",
      },
    },
    {
      node_key: "ai_qa_reply",
      node_type: "ai_qa",
      config: {
        prompt_text: "Happy to help! Ask anything about the project, or reply 'agent' to talk with our advisor.",
        max_turns: 3,
        exit_keywords: ["agent", "call", "visit"],
        next_node_key: "handoff",
      },
    },
    {
      node_key: "handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "Re-engaged lead from 3-Day Drip — Project: {{vars.project_name}}",
      } as HandoffNodeConfig,
    },
    {
      node_key: "done",
      node_type: "end",
      config: {},
    },
  ],
};

// ============================================================
// 13. Real Estate: Post-Site-Visit Feedback & Booking Push
// ============================================================
const REAL_ESTATE_POST_VISIT_FEEDBACK: FlowTemplate = {
  slug: "real_estate_post_visit_feedback",
  name: "Real Estate — Post-Site-Visit Feedback",
  description:
    "Triggers when a deal moves to Site Visit Completed. Waits 3 hours, collects feedback via buttons, and routes hot buyers to closing.",
  icon: "HelpCircle",
  trigger_type: "deal_stage_changed",
  trigger_config: { stage_id: "replace-with-visit-completed-stage-id" },
  entry_node_id: "start",
  nodes: [
    {
      node_key: "start",
      node_type: "start",
      config: { next_node_key: "wait_3h" },
    },
    {
      node_key: "wait_3h",
      node_type: "wait",
      config: {
        amount: 3,
        unit: "hours",
        on_timeout_next: "ask_feedback",
        on_reply_next: "ask_feedback",
      },
    },
    {
      node_key: "ask_feedback",
      node_type: "send_buttons",
      config: {
        text: "Thank you for visiting us today! How did you like the property?",
        buttons: [
          { reply_id: "loved_it", title: "Loved It - Pricing", next_node_key: "hot_handoff" },
          { reply_id: "other_opts", title: "See Other Options", next_node_key: "other_options_qa" },
          { reply_id: "need_time", title: "Need More Time", next_node_key: "polite_close" },
        ],
      } as SendButtonsNodeConfig,
    },
    {
      node_key: "hot_handoff",
      node_type: "handoff",
      config: {
        assign_to: "round_robin",
        note: "HOT POST-VISIT BUYER — Requested final pricing & payment plan!",
      } as HandoffNodeConfig,
    },
    {
      node_key: "other_options_qa",
      node_type: "ai_qa",
      config: {
        prompt_text: "Tell us what you'd prefer differently (location, budget, or size) and we'll suggest matching projects!",
        max_turns: 2,
        exit_keywords: ["agent", "call"],
        next_node_key: "hot_handoff",
      },
    },
    {
      node_key: "polite_close",
      node_type: "send_message",
      config: {
        text: "Take all the time you need! Feel free to message us anytime whenever you're ready to discuss next steps.",
        next_node_key: "done",
      } as SendMessageNodeConfig,
    },
    {
      node_key: "done",
      node_type: "end",
      config: {},
    },
  ],
};

// ============================================================
// Registry
// ============================================================

const TEMPLATES: Record<string, FlowTemplate> = {
  welcome_menu: WELCOME_MENU,
  faq_bot: FAQ_BOT,
  lead_capture: LEAD_CAPTURE,
  real_estate_project_inquiry: REAL_ESTATE_PROJECT_INQUIRY,
  real_estate_site_visit: REAL_ESTATE_SITE_VISIT,
  real_estate_master_router: REAL_ESTATE_MASTER_ROUTER,
  real_estate_ctwa_ad_concierge: REAL_ESTATE_CTWA_AD_CONCIERGE,
  real_estate_buy_rent_invest: REAL_ESTATE_BUY_RENT_INVEST,
  real_estate_seller_listing: REAL_ESTATE_SELLER_LISTING,
  real_estate_home_loan_emi: REAL_ESTATE_HOME_LOAN_EMI,
  real_estate_nri_virtual_tour: REAL_ESTATE_NRI_VIRTUAL_TOUR,
  real_estate_3day_drip: REAL_ESTATE_3DAY_DRIP,
  real_estate_post_visit_feedback: REAL_ESTATE_POST_VISIT_FEEDBACK,
};

export function getFlowTemplate(slug: string): FlowTemplate | null {
  return TEMPLATES[slug] ?? null;
}

export function listFlowTemplates(): FlowTemplate[] {
  return Object.values(TEMPLATES);
}
