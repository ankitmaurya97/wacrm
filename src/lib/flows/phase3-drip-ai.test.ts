import { describe, expect, it } from "vitest";
import { computeWaitResumeAt, formatHandoffSummaryNote } from "./engine";
import { validateFlowForActivation } from "./validate";
import { deriveCanvasEdges } from "./edges";
import { triggerMatches } from "@/lib/automations/engine";
import { validateStepsForActivation } from "@/lib/automations/validate";
import type { Automation } from "@/types";

describe("Phase 3 Flow wait, ai_qa, move_deal_stage & Meta 24h guardrails", () => {
  it("computes wait resume timestamps accurately across minutes, hours, and days", () => {
    const base = new Date("2026-12-26T10:00:00.000Z");
    expect(computeWaitResumeAt(base, 30, "minutes").toISOString()).toBe(
      "2026-12-26T10:30:00.000Z",
    );
    expect(computeWaitResumeAt(base, 4, "hours").toISOString()).toBe(
      "2026-12-26T14:00:00.000Z",
    );
    expect(computeWaitResumeAt(base, 3, "days").toISOString()).toBe(
      "2026-12-29T10:00:00.000Z",
    );
  });

  it("formats a rich handoff summary note including collected vars and skipping internal keys", () => {
    const note = formatHandoffSummaryNote("VIP Buyer", {
      project_name: "Skyline Towers",
      budget: "25000000",
      _ai_qa_turns: 2,
    });
    expect(note).toContain("VIP Buyer");
    expect(note).toContain("project_name: Skyline Towers");
    expect(note).toContain("budget: 25000000");
    expect(note).not.toContain("_ai_qa_turns");
  });

  it("emits a Meta 24-hour window warning when wait >= 24h connects to a free-form message", () => {
    const issues = validateFlowForActivation(
      {
        name: "Day 3 Drip",
        trigger_type: "deal_stage_changed",
        trigger_config: { stage_id: "stage-1" },
        entry_node_id: "start",
      },
      [
        { node_key: "start", node_type: "start", config: { next_node_key: "w1" } },
        {
          node_key: "w1",
          node_type: "wait",
          config: {
            amount: 3,
            unit: "days",
            on_timeout_next: "free_msg",
            on_reply_next: "qa",
          },
        },
        {
          node_key: "free_msg",
          node_type: "send_message",
          config: { text: "Checking in!", next_node_key: "done" },
        },
        {
          node_key: "qa",
          node_type: "ai_qa",
          config: { prompt_text: "Any questions?", next_node_key: "move" },
        },
        {
          node_key: "move",
          node_type: "move_deal_stage",
          config: { pipeline_id: "p1", stage_id: "s2", next_node_key: "done" },
        },
        { node_key: "done", node_type: "end", config: {} },
      ],
    );
    expect(issues.filter((i) => i.severity === "error")).toHaveLength(0);
    expect(
      issues.some(
        (i) => i.severity === "warning" && i.message.includes("Meta 24-hour window"),
      ),
    ).toBe(true);
  });

  it("does NOT warn when wait >= 24h connects to an approved send_template node", () => {
    const nodes = [
      { node_key: "start", node_type: "start" as const, config: { next_node_key: "w1" } },
      {
        node_key: "w1",
        node_type: "wait" as const,
        config: { amount: 3, unit: "days", on_timeout_next: "tpl" },
      },
      {
        node_key: "tpl",
        node_type: "send_template" as const,
        config: { template_name: "project_followup_checkin", next_node_key: "done" },
      },
      { node_key: "done", node_type: "end" as const, config: {} },
    ];
    const issues = validateFlowForActivation(
      {
        name: "Compliant Drip",
        trigger_type: "manual",
        trigger_config: {},
        entry_node_id: "start",
      },
      nodes,
    );
    expect(issues).toHaveLength(0);
    expect(deriveCanvasEdges(nodes).map((e) => `${e.source}:${e.sourceHandle}->${e.target}`)).toEqual([
      "start:next->w1",
      "w1:timeout->tpl",
      "tpl:next->done",
    ]);
  });

  it("matches deal_stage_changed automation trigger and validates move_deal_stage step", () => {
    const automation = {
      id: "auto-1",
      account_id: "acc-1",
      user_id: "u-1",
      name: "Site Visit Reminder",
      trigger_type: "deal_stage_changed",
      trigger_config: { pipeline_id: "pipe-1", stage_id: "stage-visit" },
      is_active: true,
      execution_count: 0,
      created_at: "",
      updated_at: "",
    } as Automation;

    expect(
      triggerMatches(automation, { pipeline_id: "pipe-1", stage_id: "stage-visit" }),
    ).toBe(true);
    expect(
      triggerMatches(automation, { pipeline_id: "pipe-1", stage_id: "stage-other" }),
    ).toBe(false);

    expect(
      validateStepsForActivation([
        { step_type: "move_deal_stage", step_config: { pipeline_id: "p1", stage_id: "s2" } },
      ]),
    ).toHaveLength(0);
  });
});
