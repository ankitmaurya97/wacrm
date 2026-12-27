import type {
  AutomationStepConfig,
  AutomationStepType,
  AutomationTriggerConfig,
  AutomationTriggerType,
} from '@/types'
import { getT } from '@/lib/i18n/translate'

export type TemplateSlug =
  | 'welcome_message'
  | 'out_of_office'
  | 'lead_qualifier'
  | 'follow_up_reminder'
  | 'real_estate_opt_out'
  | 'real_estate_site_visit_reminders'
  | 'real_estate_brochure_to_flow'
  | 'real_estate_after_hours_concierge'
  | 'real_estate_portal_lead_welcome'
  | 'real_estate_hot_buyer_escalation'
  | 'real_estate_booking_doc_checklist'

export interface TemplateStepSeed {
  step_type: AutomationStepType
  step_config: AutomationStepConfig
  branch?: 'yes' | 'no' | null
  /** Index (within this seed list) of the Condition parent, if nested. */
  parent_index?: number | null
}

export interface AutomationTemplateDefinition {
  slug: TemplateSlug
  name: string
  description: string
  trigger_type: AutomationTriggerType
  trigger_config: AutomationTriggerConfig
  steps: TemplateStepSeed[]
}

const t = getT('StarterAutomations')

/** Comma-separated keyword list from the catalogue → trimmed array. */
function keywords(key: string): string[] {
  return t(key)
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
}

export const AUTOMATION_TEMPLATES: Record<TemplateSlug, AutomationTemplateDefinition> = {
  welcome_message: {
    slug: 'welcome_message',
    name: t('welcome_message.name'),
    description: t('welcome_message.description'),
    // first_inbound_message (added in PR #33) catches both brand-new
    // contacts AND manually-added/imported contacts on their first-ever
    // reply, which is what a user setting up a "welcome" automation
    // almost always wants. new_contact_created would miss the
    // manually-imported case.
    trigger_type: 'first_inbound_message',
    trigger_config: {},
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: t('welcome_message.text'),
        },
      },
      {
        step_type: 'add_tag',
        step_config: { tag_id: '' },
      },
    ],
  },
  out_of_office: {
    slug: 'out_of_office',
    name: t('out_of_office.name'),
    description: t('out_of_office.description'),
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'condition',
        step_config: {
          subject: 'time_of_day',
          operand: '18:00-09:00',
        },
      },
      {
        step_type: 'send_message',
        step_config: {
          text: t('out_of_office.text'),
        },
        parent_index: 0,
        branch: 'yes',
      },
    ],
  },
  lead_qualifier: {
    slug: 'lead_qualifier',
    name: t('lead_qualifier.name'),
    description: t('lead_qualifier.description'),
    trigger_type: 'keyword_match',
    trigger_config: {
      keywords: keywords('lead_qualifier.keywords'),
      match_type: 'contains',
    },
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: t('lead_qualifier.text'),
        },
      },
      {
        step_type: 'wait',
        step_config: { amount: 10, unit: 'minutes' },
      },
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
      },
    ],
  },
  follow_up_reminder: {
    slug: 'follow_up_reminder',
    name: t('follow_up_reminder.name'),
    description: t('follow_up_reminder.description'),
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'wait',
        step_config: { amount: 1, unit: 'days' },
      },
      {
        step_type: 'send_message',
        step_config: {
          text: t('follow_up_reminder.text'),
        },
      },
    ],
  },
  real_estate_opt_out: {
    slug: 'real_estate_opt_out',
    name: 'Real Estate: Instant Marketing Opt-Out',
    description:
      'Meta compliance handler — when a prospect taps "Stop Updates", immediately sets marketing opt-out and confirms.',
    trigger_type: 'interactive_reply',
    trigger_config: {
      reply_ids: ['Stop Updates', 'Not Interested', 'Unsubscribe'],
    },
    steps: [
      {
        step_type: 'set_opt_out',
        step_config: { opted_out: true },
      },
      {
        step_type: 'send_message',
        step_config: {
          text: "You've been unsubscribed from property updates and broadcasts. If you'd ever like to explore projects again, just send us a message anytime.",
        },
      },
    ],
  },
  real_estate_site_visit_reminders: {
    slug: 'real_estate_site_visit_reminders',
    name: 'Real Estate: Site Visit Reminders',
    description:
      'When a deal enters "Site Visit Scheduled", sends a confirmation template followed by a next-day reminder.',
    trigger_type: 'deal_stage_changed',
    trigger_config: {
      stage_id: '',
    },
    steps: [
      {
        step_type: 'send_template',
        step_config: {
          template_name: 'site_visit_confirmation',
          language: 'en',
          variables: {
            '1': '{{contact.name}}',
            '2': '{{project.name}}',
            '3': '{{project.location_name}}',
          },
        },
      },
      {
        step_type: 'wait',
        step_config: { amount: 1, unit: 'days' },
      },
      {
        step_type: 'send_template',
        step_config: {
          template_name: 'site_visit_reminder',
          language: 'en',
          variables: {
            '1': '{{contact.name}}',
            '2': '{{project.name}}',
          },
        },
      },
    ],
  },
  real_estate_brochure_to_flow: {
    slug: 'real_estate_brochure_to_flow',
    name: 'Real Estate: Brochure PDF → Qualification Flow',
    description:
      'When a lead taps "Get Brochure" on a campaign, delivers the brochure PDF and launches your qualification Flow 2 minutes later.',
    trigger_type: 'interactive_reply',
    trigger_config: {
      reply_ids: ['Get Brochure'],
    },
    steps: [
      {
        step_type: 'send_media',
        step_config: {
          media_type: 'document',
          media_url: '{{project.brochure_url}}',
          filename: 'Project-Brochure.pdf',
          caption:
            'Here is the brochure you requested! Reply anytime if you would like floor plans, pricing, or a site visit.',
        },
      },
      {
        step_type: 'wait',
        step_config: { amount: 2, unit: 'minutes' },
      },
      {
        step_type: 'start_flow',
        step_config: {
          flow_id: '',
          supersede: true,
        },
      },
    ],
  },
  real_estate_after_hours_concierge: {
    slug: 'real_estate_after_hours_concierge',
    name: 'Real Estate: After-Hours Concierge',
    description:
      'Outside office hours (8 PM – 9 AM), sends quick-reply options for a brochure or morning callback and assigns an advisor.',
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'condition',
        step_config: {
          subject: 'time_of_day',
          operand: '20:00-09:00',
        },
      },
      {
        step_type: 'send_buttons',
        step_config: {
          kind: 'buttons',
          body: 'Thanks for reaching out! Our property advisors are currently offline (9 AM – 8 PM). How can we help right now?',
          footer: 'Tap an option below',
          buttons: [
            { id: 'Get Brochure', title: 'Get Brochure' },
            { id: 'Morning Callback', title: 'Morning Callback' },
          ],
        },
        parent_index: 0,
        branch: 'yes',
      },
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
        parent_index: 0,
        branch: 'yes',
      },
    ],
  },
  real_estate_portal_lead_welcome: {
    slug: 'real_estate_portal_lead_welcome',
    name: 'Real Estate: Portal / Webhook Lead Welcome',
    description:
      'Instantly greets new contacts from property portals or Zapier with an approved launch template and assigns an advisor.',
    trigger_type: 'new_contact_created',
    trigger_config: {},
    steps: [
      {
        step_type: 'send_template',
        step_config: {
          template_name: 'project_launch_brochure',
          language: 'en',
          variables: {
            '1': '{{contact.name}}',
            '2': '{{project.name}}',
          },
          wait_for_reply: true,
        },
      },
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
      },
    ],
  },
  real_estate_hot_buyer_escalation: {
    slug: 'real_estate_hot_buyer_escalation',
    name: 'Real Estate: Hot Buyer Keyword Escalation',
    description:
      'Detects high-intent words ("booking", "token amount", "floor plan", "discount"), assigns an advisor, tags the lead, and advances the deal.',
    trigger_type: 'keyword_match',
    trigger_config: {
      keywords: [
        'token amount',
        'booking',
        'floor plan',
        'negotiate',
        'discount',
        'ready to move',
      ],
      match_type: 'contains',
    },
    steps: [
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
      },
      {
        step_type: 'add_tag',
        step_config: { tag_id: '' },
      },
      {
        step_type: 'move_deal_stage',
        step_config: { pipeline_id: '', stage_id: '' },
      },
    ],
  },
  real_estate_booking_doc_checklist: {
    slug: 'real_estate_booking_doc_checklist',
    name: 'Real Estate: Booking Document Checklist',
    description:
      'When a deal moves to "Booking / Negotiation", sends an approved utility template listing KYC and booking documents.',
    trigger_type: 'deal_stage_changed',
    trigger_config: {
      stage_id: '',
    },
    steps: [
      {
        step_type: 'send_template',
        step_config: {
          template_name: 'booking_document_checklist',
          language: 'en',
          variables: {
            '1': '{{contact.name}}',
            '2': '{{project.name}}',
          },
        },
      },
    ],
  },
}

export function getTemplate(slug: string): AutomationTemplateDefinition | null {
  return AUTOMATION_TEMPLATES[slug as TemplateSlug] ?? null
}
