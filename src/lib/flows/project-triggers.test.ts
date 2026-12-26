import { describe, expect, it } from "vitest";
import {
  matchesAdReferralTrigger,
  matchesTemplateReplyTrigger,
} from "./engine";
import { validateFlowForActivation } from "./validate";
import { validateStepsForActivation } from "@/lib/automations/validate";

describe("matchesTemplateReplyTrigger", () => {
  const buttonTap = {
    kind: "interactive_reply" as const,
    reply_id: "Get Brochure",
    reply_title: "Get Brochure",
    meta_message_id: "wamid.1",
  };
  const textReply = {
    kind: "text" as const,
    text: "Yes, please send details",
    meta_message_id: "wamid.2",
  };

  it("matches case-insensitively on template_name when no button_payloads filter is set", () => {
    expect(
      matchesTemplateReplyTrigger(
        { template_name: "Skyline_Launch_Brochure", button_payload: null },
        textReply,
        { template_names: ["skyline_launch_brochure"] },
      ),
    ).toBe(true);
  });

  it("narrows matching by button_payloads when configured", () => {
    const cfg = {
      template_names: ["skyline_launch_brochure"],
      button_payloads: ["get brochure", "book site visit"],
    };
    expect(
      matchesTemplateReplyTrigger(
        { template_name: "skyline_launch_brochure", button_payload: "Get Brochure" },
        buttonTap,
        cfg,
      ),
    ).toBe(true);
    expect(
      matchesTemplateReplyTrigger(
        { template_name: "skyline_launch_brochure", button_payload: "Not Interested" },
        { ...buttonTap, reply_id: "Not Interested", reply_title: "Not Interested" },
        cfg,
      ),
    ).toBe(false);
  });

  it("returns false when template_name does not match", () => {
    expect(
      matchesTemplateReplyTrigger(
        { template_name: "other_template" },
        buttonTap,
        { template_names: ["skyline_launch_brochure"] },
      ),
    ).toBe(false);
  });
});

describe("matchesAdReferralTrigger", () => {
  it("matches exact Meta Ad source_id", () => {
    expect(
      matchesAdReferralTrigger(
        { source_id: "120210000123456789", headline: "Skyline 3BHK" },
        { ad_ids: ["120210000123456789"] },
      ),
    ).toBe(true);
    expect(
      matchesAdReferralTrigger(
        { source_id: "999999999", headline: "Other Project" },
        { ad_ids: ["120210000123456789"] },
      ),
    ).toBe(false);
  });

  it("matches case-insensitive headline_contains across headline and body", () => {
    expect(
      matchesAdReferralTrigger(
        { headline: "Luxury 3 BHK at Skyline Towers", body: "Book a site visit" },
        { headline_contains: ["skyline towers"] },
      ),
    ).toBe(true);
  });

  it("matches any non-empty referral when match_any is true", () => {
    expect(
      matchesAdReferralTrigger({ source_id: "abc" }, { match_any: true }),
    ).toBe(true);
    expect(matchesAdReferralTrigger(null, { match_any: true })).toBe(false);
  });
});

describe("Phase 1 validation rules", () => {
  const minimalNodes = [
    { node_key: "start", node_type: "start", config: { next_node_key: "done" } },
    { node_key: "done", node_type: "end", config: {} },
  ];

  it("validates template_reply trigger requires at least one template name", () => {
    const bad = validateFlowForActivation(
      {
        name: "Skyline Followup",
        trigger_type: "template_reply",
        trigger_config: { template_names: [] },
        entry_node_id: "start",
      },
      minimalNodes,
    );
    expect(bad.some((i) => i.severity === "error" && i.scope === "trigger")).toBe(true);

    const good = validateFlowForActivation(
      {
        name: "Skyline Followup",
        trigger_type: "template_reply",
        trigger_config: { template_names: ["skyline_launch"] },
        entry_node_id: "start",
      },
      minimalNodes,
    );
    expect(good.filter((i) => i.severity === "error")).toHaveLength(0);
  });

  it("validates ad_referral trigger requires ad_ids, headline_contains, or match_any", () => {
    const bad = validateFlowForActivation(
      {
        name: "Ad Entry",
        trigger_type: "ad_referral",
        trigger_config: {},
        entry_node_id: "start",
      },
      minimalNodes,
    );
    expect(bad.some((i) => i.severity === "error" && i.scope === "trigger")).toBe(true);

    const good = validateFlowForActivation(
      {
        name: "Ad Entry",
        trigger_type: "ad_referral",
        trigger_config: { ad_ids: ["12345"] },
        entry_node_id: "start",
      },
      minimalNodes,
    );
    expect(good.filter((i) => i.severity === "error")).toHaveLength(0);
  });

  it("validates new automation step types (send_media, start_flow, set_opt_out)", () => {
    expect(
      validateStepsForActivation([
        {
          step_type: "send_media",
          step_config: { media_type: "document", media_url: "https://example.com/b.pdf" },
        },
        { step_type: "start_flow", step_config: { flow_id: "flow-uuid-1" } },
        { step_type: "set_opt_out", step_config: { opted_out: true } },
      ]),
    ).toHaveLength(0);

    const invalid = validateStepsForActivation([
      { step_type: "send_media", step_config: { media_type: "invalid", media_url: "" } },
      { step_type: "start_flow", step_config: { flow_id: "" } },
    ]);
    expect(invalid.length).toBeGreaterThanOrEqual(3);
  });
});
