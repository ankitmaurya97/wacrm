import { describe, expect, it } from "vitest";
import { validateFlowForActivation } from "./validate";
import { getFlowTemplate, listFlowTemplates } from "./templates";
import {
  AUTOMATION_TEMPLATES,
  getTemplate,
  type TemplateSlug,
} from "@/lib/automations/templates";
import { validateInteractivePayload } from "@/lib/whatsapp/interactive";

const REAL_ESTATE_FLOW_SLUGS = [
  "real_estate_project_inquiry",
  "real_estate_site_visit",
  "real_estate_master_router",
  "real_estate_ctwa_ad_concierge",
  "real_estate_buy_rent_invest",
  "real_estate_seller_listing",
  "real_estate_home_loan_emi",
  "real_estate_nri_virtual_tour",
  "real_estate_3day_drip",
  "real_estate_post_visit_feedback",
] as const;

const REAL_ESTATE_AUTOMATION_SLUGS: TemplateSlug[] = [
  "real_estate_opt_out",
  "real_estate_site_visit_reminders",
  "real_estate_brochure_to_flow",
  "real_estate_after_hours_concierge",
  "real_estate_portal_lead_welcome",
  "real_estate_hot_buyer_escalation",
  "real_estate_booking_doc_checklist",
];

describe("Real Estate Flow templates", () => {
  it("lists all 10 real estate flow templates in listFlowTemplates()", () => {
    const listed = new Set(listFlowTemplates().map((t) => t.slug));
    for (const slug of REAL_ESTATE_FLOW_SLUGS) {
      expect(listed.has(slug)).toBe(true);
    }
  });

  it.each(REAL_ESTATE_FLOW_SLUGS)(
    "flow template %s passes activation validation with 0 errors",
    (slug) => {
      const tpl = getFlowTemplate(slug);
      expect(tpl).not.toBeNull();
      const issues = validateFlowForActivation(
        {
          name: tpl!.name,
          trigger_type: tpl!.trigger_type,
          trigger_config: tpl!.trigger_config as Record<string, unknown>,
          entry_node_id: tpl!.entry_node_id,
        },
        tpl!.nodes as Array<{
          node_key: string;
          node_type: string;
          config: Record<string, unknown>;
        }>,
      );
      const errors = issues.filter((i) => i.severity === "error");
      expect(errors).toEqual([]);
    },
  );

  it("real_estate_3day_drip complies with the Meta 24h window guardrail (0 warnings)", () => {
    const tpl = getFlowTemplate("real_estate_3day_drip");
    expect(tpl).not.toBeNull();
    const issues = validateFlowForActivation(
      {
        name: tpl!.name,
        trigger_type: tpl!.trigger_type,
        trigger_config: tpl!.trigger_config as Record<string, unknown>,
        entry_node_id: tpl!.entry_node_id,
      },
      tpl!.nodes as Array<{
        node_key: string;
        node_type: string;
        config: Record<string, unknown>;
      }>,
    );
    expect(issues).toEqual([]);
  });
});

describe("Real Estate Automation templates", () => {
  it.each(REAL_ESTATE_AUTOMATION_SLUGS)(
    "automation template %s is registered and has valid structure",
    (slug) => {
      const tpl = getTemplate(slug);
      expect(tpl).not.toBeNull();
      expect(AUTOMATION_TEMPLATES[slug]).toBe(tpl);
      expect(tpl!.name.trim().length).toBeGreaterThan(0);
      expect(tpl!.description.trim().length).toBeGreaterThan(0);
      expect(tpl!.steps.length).toBeGreaterThan(0);

      for (const step of tpl!.steps) {
        if (step.parent_index != null) {
          expect(step.parent_index).toBeGreaterThanOrEqual(0);
          expect(step.parent_index).toBeLessThan(tpl!.steps.length);
          expect(tpl!.steps[step.parent_index].step_type).toBe("condition");
        }
        if (step.step_type === "send_buttons" || step.step_type === "send_list") {
          const check = validateInteractivePayload(step.step_config);
          expect(check.ok).toBe(true);
        }
      }
    },
  );
});
