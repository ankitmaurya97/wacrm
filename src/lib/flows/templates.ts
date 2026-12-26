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
// Registry
// ============================================================

const TEMPLATES: Record<string, FlowTemplate> = {
  welcome_menu: WELCOME_MENU,
  faq_bot: FAQ_BOT,
  lead_capture: LEAD_CAPTURE,
  real_estate_project_inquiry: REAL_ESTATE_PROJECT_INQUIRY,
  real_estate_site_visit: REAL_ESTATE_SITE_VISIT,
  real_estate_master_router: REAL_ESTATE_MASTER_ROUTER,
};

export function getFlowTemplate(slug: string): FlowTemplate | null {
  return TEMPLATES[slug] ?? null;
}

export function listFlowTemplates(): FlowTemplate[] {
  return Object.values(TEMPLATES);
}
