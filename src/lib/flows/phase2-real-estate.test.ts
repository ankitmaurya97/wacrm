import { describe, expect, it } from "vitest";
import { parseNumericValue, validateCollectedInput } from "./engine";
import { validateFlowForActivation } from "./validate";
import { deriveCanvasEdges } from "./edges";
import { getFlowTemplate } from "./templates";

describe("validateCollectedInput", () => {
  it("validates email, phone, number, date, and regex inputs", () => {
    expect(validateCollectedInput("buyer@example.com", { validation: "email" })).toBe(true);
    expect(validateCollectedInput("not-an-email", { validation: "email" })).toBe(false);

    expect(validateCollectedInput("+91 98765 43210", { validation: "phone" })).toBe(true);
    expect(validateCollectedInput("123", { validation: "phone" })).toBe(false);

    expect(validateCollectedInput("₹2,50,00,000", { validation: "number" })).toBe(true);
    expect(validateCollectedInput("two crore", { validation: "number" })).toBe(false);

    expect(validateCollectedInput("2026-12-30", { validation: "date" })).toBe(true);
    expect(validateCollectedInput("30/12/2026", { validation: "date" })).toBe(true);
    expect(validateCollectedInput("tomorrow maybe", { validation: "date" })).toBe(false);

    expect(validateCollectedInput("3BHK", { validation: "regex", regex: "^[2-5]BHK$" })).toBe(true);
    expect(validateCollectedInput("studio", { validation: "regex", regex: "^[2-5]BHK$" })).toBe(false);
  });

  it("parses numeric budget values cleanly", () => {
    expect(parseNumericValue("₹2,50,00,000")).toBe(25000000);
    expect(parseNumericValue("$1,250,000")).toBe(1250000);
    expect(parseNumericValue("invalid")).toBe(0);
  });
});

describe("Phase 2 Flow nodes validation & canvas edges", () => {
  const validNodes = [
    { node_key: "start", node_type: "start" as const, config: { next_node_key: "upd" } },
    {
      node_key: "upd",
      node_type: "update_contact_field" as const,
      config: { field: "company", value: "{{vars.project_name}}", next_node_key: "deal" },
    },
    {
      node_key: "deal",
      node_type: "create_deal" as const,
      config: {
        pipeline_id: "pipe-1",
        stage_id: "stage-1",
        title: "Skyline Lead",
        value_expr: "{{vars.budget}}",
        next_node_key: "loc",
      },
    },
    {
      node_key: "loc",
      node_type: "send_location" as const,
      config: {
        latitude: 28.4089,
        longitude: 77.0422,
        name: "Experience Center",
        next_node_key: "tpl",
      },
    },
    {
      node_key: "tpl",
      node_type: "send_template" as const,
      config: {
        template_name: "site_visit_confirmation",
        language: "en_US",
        next_node_key: "done",
      },
    },
    { node_key: "done", node_type: "end" as const, config: {} },
  ];

  it("validates all 4 new nodes cleanly when properly configured", () => {
    const issues = validateFlowForActivation(
      {
        name: "Phase 2 Full Chain",
        trigger_type: "keyword",
        trigger_config: { keywords: ["skyline"] },
        entry_node_id: "start",
      },
      validNodes,
    );
    expect(issues.filter((i) => i.severity === "error")).toHaveLength(0);
  });

  it("derives canvas edges for all 4 new nodes", () => {
    const edges = deriveCanvasEdges(validNodes);
    expect(edges.map((e) => `${e.source}->${e.target}`)).toEqual([
      "start->upd",
      "upd->deal",
      "deal->loc",
      "loc->tpl",
      "tpl->done",
    ]);
  });

  it("flags invalid latitude/longitude on send_location and missing fields on create_deal", () => {
    const bad = validateFlowForActivation(
      {
        name: "Invalid Nodes",
        trigger_type: "manual",
        trigger_config: {},
        entry_node_id: "start",
      },
      [
        { node_key: "start", node_type: "start", config: { next_node_key: "loc" } },
        {
          node_key: "loc",
          node_type: "send_location",
          config: { latitude: 120, longitude: -200, next_node_key: "deal" },
        },
        {
          node_key: "deal",
          node_type: "create_deal",
          config: { pipeline_id: "", stage_id: "", title: "", next_node_key: "end" },
        },
        { node_key: "end", node_type: "end", config: {} },
      ],
    );
    const errors = bad.filter((i) => i.severity === "error");
    expect(errors.length).toBeGreaterThanOrEqual(5);
  });

  it.each([
    "real_estate_project_inquiry",
    "real_estate_site_visit",
    "real_estate_master_router",
  ])("starter template %s passes activation validation with 0 errors", (slug) => {
    const tpl = getFlowTemplate(slug);
    expect(tpl).not.toBeNull();
    const issues = validateFlowForActivation(
      {
        name: tpl!.name,
        trigger_type: tpl!.trigger_type,
        trigger_config: tpl!.trigger_config as Record<string, unknown>,
        entry_node_id: tpl!.entry_node_id,
      },
      tpl!.nodes as Array<{ node_key: string; node_type: string; config: Record<string, unknown> }>,
    );
    expect(issues.filter((i) => i.severity === "error")).toHaveLength(0);
  });
});
