/**
 * Flow runner.
 *
 * The single entry point `dispatchInboundToFlows` is called by the
 * WhatsApp webhook on every inbound message *for an account that has
 * opted into the Flows beta*. It decides whether the message belongs
 * to an active conversation flow (advance it) or matches the entry
 * trigger of an active flow (start a new run) — and reports back to
 * the webhook so the webhook knows whether to also fire automations.
 *
 * Architecture in a sentence: the runner walks the customer through
 * a DB-stored node graph, suspending only at nodes that need
 * customer input. Each tap or text reply wakes it back up.
 *
 * What lives here vs elsewhere:
 *   - Pure decision logic (which button matched, where to advance to,
 *     when to fallback) — here.
 *   - DB shape (table reads/writes) — here.
 *   - Meta API calls — `meta-send.ts` (engineSendInteractive*).
 *   - Policy resolution (reprompt vs handoff vs end) — `fallback.ts`.
 *   - Type definitions — `types.ts`.
 *
 * Concurrency model:
 *   - Idempotency on `meta_message_id`: the runner refuses to advance
 *     an active run twice for the same Meta message — protects against
 *     Meta's retries.
 *   - Optimistic UPDATE with `current_node_key` precondition: two
 *     simultaneous taps for the same run collide at the DB layer; the
 *     second is a no-op.
 *   - Partial unique index `idx_one_active_run_per_contact`: two
 *     simultaneous starts for the same contact collide; the second
 *     INSERT raises 23505 and the runner catches & exits.
 */

import { supabaseAdmin } from "./admin-client";
import {
  engineSendInteractiveButtons,
  engineSendInteractiveList,
  engineSendLocation,
  engineSendMedia,
  engineSendText,
} from "./meta-send";
import { engineSendTemplate } from "@/lib/automations/meta-send";
import { pickNextRoundRobinAgent } from "@/lib/auth/round-robin";
import { dispatchInboundToAiReply } from "@/lib/ai/auto-reply";
import { decideFallback, resolveFallbackPolicy } from "./fallback";
import { addContactTagAndDispatch } from "@/lib/contacts/tag-events";
import { removeContactTag } from "@/lib/contacts/tag-write";
import { checkRunTimeout, markRunTimedOut, type RunTimeoutCheck } from "./timeout";
import {
  type AdReferralTriggerConfig,
  type AiQaNodeConfig,
  type CollectInputNodeConfig,
  type ConditionNodeConfig,
  type CreateDealNodeConfig,
  type DealStageChangedTriggerConfig,
  type DispatchInboundInput,
  type DispatchInboundResult,
  type FlowNodeRow,
  type FlowRow,
  type FlowRunRow,
  type InboundReferralContext,
  type InboundTemplateContext,
  type MoveDealStageNodeConfig,
  type ParsedInbound,
  type SendButtonsNodeConfig,
  type SendListNodeConfig,
  type SendLocationNodeConfig,
  type SendMediaNodeConfig,
  type SendMessageNodeConfig,
  type SendTemplateNodeConfig,
  type SetTagNodeConfig,
  type StartNodeConfig,
  type KeywordTriggerConfig,
  type TemplateReplyTriggerConfig,
  type UpdateContactFieldNodeConfig,
  type WaitNodeConfig,
  AUTO_ADVANCING_NODE_TYPES,
  MAX_NODES_PER_ADVANCE,
} from "./types";

// ============================================================
// Pure helpers — extracted so engine.test.ts can exercise them
// without a Supabase / Meta mock.
// ============================================================

/**
 * Given a node + the customer's reply_id, return the next_node_key
 * to advance to, or `null` if no option matches.
 */
export function matchReplyId(
  node: { node_type: string; config: Record<string, unknown> },
  reply_id: string,
): string | null {
  if (node.node_type === "send_buttons") {
    const cfg = node.config as unknown as SendButtonsNodeConfig;
    const hit = cfg.buttons?.find((b) => b.reply_id === reply_id);
    return hit?.next_node_key ?? null;
  }
  if (node.node_type === "send_list") {
    const cfg = node.config as unknown as SendListNodeConfig;
    for (const section of cfg.sections ?? []) {
      const hit = section.rows?.find((r) => r.reply_id === reply_id);
      if (hit) return hit.next_node_key;
    }
    return null;
  }
  return null;
}

/**
 * Case-insensitive contains/exact match against a list of keywords.
 * Used by the trigger evaluator. Stable enough that the v3 builder
 * UI can preview matches by passing canned strings.
 */
export function matchesKeywordTrigger(
  text: string,
  cfg: KeywordTriggerConfig,
): boolean {
  if (!text || !cfg.keywords?.length) return false;
  const matchType = cfg.match_type ?? "contains";
  const haystack = cfg.case_sensitive ? text : text.toLowerCase();
  for (const raw of cfg.keywords) {
    if (!raw) continue;
    const needle = cfg.case_sensitive ? raw : raw.toLowerCase();
    if (matchType === "exact" ? haystack === needle : haystack.includes(needle)) {
      return true;
    }
  }
  return false;
}

/**
 * Matches an inbound reply to an outbound approved template (via quick-reply
 * button tap or free-text reply). Template names are matched case-insensitively.
 * When `button_payloads` is configured, at least one entry must match the
 * tapped button payload, button title, or message text (case-insensitive).
 */
export function matchesTemplateReplyTrigger(
  ctx: InboundTemplateContext | null | undefined,
  message: ParsedInbound,
  cfg: TemplateReplyTriggerConfig,
): boolean {
  const parentName = ctx?.template_name?.trim().toLowerCase();
  if (!parentName || !cfg.template_names?.length) return false;
  const nameMatched = cfg.template_names.some(
    (n) => typeof n === "string" && n.trim().toLowerCase() === parentName,
  );
  if (!nameMatched) return false;

  const payloads = (cfg.button_payloads ?? [])
    .map((p) => (typeof p === "string" ? p.trim().toLowerCase() : ""))
    .filter(Boolean);
  if (payloads.length === 0) return true;

  const candidates = new Set<string>();
  if (ctx?.button_payload?.trim()) {
    candidates.add(ctx.button_payload.trim().toLowerCase());
  }
  for (const text of entryTriggerTexts(message)) {
    candidates.add(text.trim().toLowerCase());
  }
  return payloads.some((p) => candidates.has(p));
}

/**
 * Matches a Click-to-WhatsApp Ad referral payload against an `ad_referral`
 * flow trigger config.
 */
export function matchesAdReferralTrigger(
  ctx: InboundReferralContext | null | undefined,
  cfg: AdReferralTriggerConfig,
): boolean {
  if (!ctx) return false;
  const hasAnySignal = Boolean(
    ctx.source_id?.trim() || ctx.headline?.trim() || ctx.body?.trim() || ctx.source_url?.trim(),
  );
  if (!hasAnySignal) return false;
  if (cfg.match_any) return true;

  const sourceId = ctx.source_id?.trim();
  if (sourceId && Array.isArray(cfg.ad_ids) && cfg.ad_ids.length > 0) {
    if (cfg.ad_ids.some((id) => typeof id === "string" && id.trim() === sourceId)) {
      return true;
    }
  }

  if (Array.isArray(cfg.headline_contains) && cfg.headline_contains.length > 0) {
    const haystack = `${ctx.headline ?? ""} ${ctx.body ?? ""}`.toLowerCase();
    if (
      cfg.headline_contains.some(
        (needle) =>
          typeof needle === "string" &&
          needle.trim().length > 0 &&
          haystack.includes(needle.trim().toLowerCase()),
      )
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Runtime validator for `collect_input` replies. Exported pure for unit testing.
 */
export function validateCollectedInput(
  raw: string,
  cfg: Pick<CollectInputNodeConfig, "validation" | "regex">,
): boolean {
  const value = raw.trim();
  if (!value) return false;
  switch (cfg.validation ?? "any") {
    case "any":
      return true;
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    case "phone": {
      const digits = value.replace(/[\s().+-]/g, "");
      return /^\d{7,15}$/.test(digits);
    }
    case "number": {
      const cleaned = value.replace(/[,\s₹$€£]/g, "");
      return cleaned.length > 0 && Number.isFinite(Number(cleaned));
    }
    case "date": {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return !Number.isNaN(Date.parse(value));
      if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(value)) return true;
      return !Number.isNaN(Date.parse(value));
    }
    case "regex": {
      if (!cfg.regex) return true;
      try {
        return new RegExp(cfg.regex).test(value);
      } catch {
        return false;
      }
    }
    default:
      return true;
  }
}

export function parseNumericValue(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[,\s₹$€£]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * The strings an inbound message offers to a flow's *entry* trigger.
 *
 * Typed text offers itself. A button / list tap offers two: the visible
 * title — what the customer would have typed had the button not been
 * there — and the stable reply_id, because the automation engine's
 * `interactive_reply` trigger routes on the id, so an author moving a
 * menu into a flow reaches for the same value.
 *
 * Matching the id does mean a keyword that happens to be a substring of
 * an id can fire (ids are author-controlled slugs, defaulting to
 * `btn_1`). That is the same substring semantic keyword triggers
 * already have for typed text, and the alternative — ignoring the id —
 * silently breaks the author who keyed on it.
 */
export function entryTriggerTexts(message: ParsedInbound): string[] {
  if (message.kind === "text") return [message.text];
  return [...new Set([message.reply_title, message.reply_id])].filter(
    (v): v is string => Boolean(v && v.trim()),
  );
}

/** Nodes that advance to a next_node_key without waiting for input. */
export function isAutoAdvancing(node_type: string): boolean {
  return AUTO_ADVANCING_NODE_TYPES.has(node_type);
}

export type ActiveRunClosure =
  | { kind: "cancel"; reason: "flow_not_active" | "current_node_removed" }
  | { kind: "fail"; reason: "active_run_missing_current_node" }
  | { kind: "timeout"; check: RunTimeoutCheck };

export function closureForActiveRun(args: {
  run: Pick<FlowRunRow, "current_node_key" | "last_advanced_at">;
  flow: Pick<FlowRow, "status" | "fallback_policy"> | null;
  nodeKeys: ReadonlySet<string> | { has(key: string): boolean };
  now: Date;
}): ActiveRunClosure | null {
  if (!args.flow || args.flow.status !== "active") {
    return { kind: "cancel", reason: "flow_not_active" };
  }
  const check = checkRunTimeout(
    args.run.last_advanced_at,
    args.flow.fallback_policy,
    args.now,
  );
  if (check.timedOut) return { kind: "timeout", check };
  if (!args.run.current_node_key) {
    return { kind: "fail", reason: "active_run_missing_current_node" };
  }
  if (!args.nodeKeys.has(args.run.current_node_key)) {
    return { kind: "cancel", reason: "current_node_removed" };
  }
  return null;
}

/** Nodes that send a prompt and suspend awaiting a customer reply. */
export function isSuspending(node_type: string): boolean {
  return (
    node_type === "send_buttons" ||
    node_type === "send_list" ||
    node_type === "collect_input" ||
    node_type === "wait" ||
    node_type === "ai_qa"
  );
}

export function computeWaitResumeAt(
  now: Date,
  amount: number,
  unit: WaitNodeConfig["unit"],
): Date {
  const msPerUnit =
    unit === "days"
      ? 24 * 60 * 60 * 1000
      : unit === "hours"
        ? 60 * 60 * 1000
        : 60 * 1000;
  return new Date(now.getTime() + Math.max(1, amount) * msPerUnit);
}

export function formatHandoffSummaryNote(
  note: string | null | undefined,
  vars: Record<string, unknown>,
): string | null {
  const entries = Object.entries(vars ?? {}).filter(
    ([k, v]) => !k.startsWith("_") && v !== null && v !== undefined && String(v).trim() !== "",
  );
  const lines: string[] = [];
  if (note?.trim()) lines.push(note.trim());
  if (entries.length > 0) {
    lines.push(
      "Collected Flow details:\n" +
        entries.map(([k, v]) => `• ${k}: ${String(v)}`).join("\n"),
    );
  }
  return lines.length > 0 ? lines.join("\n\n") : null;
}

/** Nodes that end the run. */
export function isTerminal(node_type: string): boolean {
  return node_type === "handoff" || node_type === "end";
}

/**
 * Evaluate a `condition` node's predicate against the current run
 * state. Exported pure for unit testing — the engine wraps it with a
 * DB lookup for `tag` / `contact_field` subjects.
 */
export function evaluateConditionPredicate(args: {
  operator: ConditionNodeConfig["operator"];
  /**
   * Resolved value of the subject. `undefined` means the subject is
   * absent (no var with that key / no such tag / contact field is
   * null). Pure function: caller does the DB lookup.
   */
  subjectValue: string | undefined;
  /** The configured comparison value, when applicable. */
  configValue: string | undefined;
}): boolean {
  switch (args.operator) {
    case "present":
      return args.subjectValue !== undefined && args.subjectValue !== "";
    case "absent":
      return args.subjectValue === undefined || args.subjectValue === "";
    case "equals":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue === (args.configValue ?? "");
    case "contains":
      if (args.subjectValue === undefined) return false;
      return args.subjectValue.includes(args.configValue ?? "");
  }
}

// ============================================================
// DB I/O — wrapped in tiny helpers so the dispatch flow stays
// readable. Errors surface as thrown — the entry point catches.
// ============================================================

type AdminClient = ReturnType<typeof supabaseAdmin>;

async function loadActiveRunForContact(
  db: AdminClient,
  accountId: string,
  contactId: string,
): Promise<FlowRunRow | null> {
  // The partial unique index `idx_one_active_run_per_contact` was
  // rebuilt in migration 017 over `(account_id, contact_id)` — so
  // "two active runs for one contact in one account" is impossible
  // by design. But a future migration glitch or manual SQL could
  // create one, and .maybeSingle() throws on >1 row — which would
  // kill dispatch for that contact's webhook entirely. .limit(1) is
  // forgiving: pick the newest, let the cron sweep clean up the
  // stale one.
  const { data, error } = await db
    .from("flow_runs")
    .select("*")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("status", "active")
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) {
    console.error("[flows] loadActiveRunForContact error:", error.message);
    return null;
  }
  const rows = (data as FlowRunRow[] | null) ?? [];
  return rows[0] ?? null;
}

async function loadFlow(
  db: AdminClient,
  flowId: string,
): Promise<FlowRow | null> {
  const { data, error } = await db
    .from("flows")
    .select("*")
    .eq("id", flowId)
    .maybeSingle();
  if (error) throw new Error(`loadFlow failed: ${error.message}`);
  return (data as FlowRow | null) ?? null;
}

/**
 * Load every node of a flow in one round trip and key them by
 * `node_key`. The advance loop is then in-memory — a 5-node
 * auto-advancing chain costs one SELECT, not five.
 */
async function loadAllNodes(
  db: AdminClient,
  flowId: string,
): Promise<Map<string, FlowNodeRow>> {
  const { data, error } = await db
    .from("flow_nodes")
    .select("*")
    .eq("flow_id", flowId);
  if (error) throw new Error(`loadAllNodes failed: ${error.message}`);
  const map = new Map<string, FlowNodeRow>();
  for (const row of (data ?? []) as FlowNodeRow[]) {
    map.set(row.node_key, row);
  }
  return map;
}

async function logEvent(
  db: AdminClient,
  flowRunId: string,
  event_type:
    | "started"
    | "node_entered"
    | "message_sent"
    | "reply_received"
    | "fallback_fired"
    | "handoff"
    | "timeout"
    | "error"
    | "completed",
  node_key: string | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await db.from("flow_run_events").insert({
    flow_run_id: flowRunId,
    event_type,
    node_key,
    payload,
  });
  if (error) {
    // Logging failure is non-fatal — surface but don't throw.
    console.error("[flows] logEvent error:", error.message);
  }
}

/**
 * Idempotency check — has a `reply_received` event with this Meta
 * message_id already been recorded for any of the contact's flow
 * runs? If yes, the inbound is a duplicate (Meta retry) and we
 * exit without re-advancing.
 *
 * Implementation note: scoped to runs belonging to this user/contact
 * so the lookup is cheap (the index on flow_run_events(flow_run_id,
 * event_type) plus the small set of runs per contact).
 */
async function isDuplicateInbound(
  db: AdminClient,
  accountId: string,
  contactId: string,
  metaMessageId: string,
): Promise<boolean> {
  // Fetch ALL run ids for this contact in this account (active +
  // historical). Bounded by how many flows the customer has been
  // through — small.
  const { data: runs } = await db
    .from("flow_runs")
    .select("id")
    .eq("account_id", accountId)
    .eq("contact_id", contactId);
  if (!runs?.length) return false;
  const runIds = runs.map((r) => (r as { id: string }).id);

  const { count } = await db
    .from("flow_run_events")
    .select("id", { count: "exact", head: true })
    .in("flow_run_id", runIds)
    .eq("event_type", "reply_received")
    .filter("payload->>meta_message_id", "eq", metaMessageId);
  return (count ?? 0) > 0;
}

async function findEntryFlow(
  db: AdminClient,
  accountId: string,
  message: ParsedInbound,
  isFirstInbound: boolean,
  options?: {
    templateContext?: InboundTemplateContext | null;
    referralContext?: InboundReferralContext | null;
    explicitProjectOnly?: boolean;
  },
): Promise<FlowRow | null> {
  const candidates = entryTriggerTexts(message);

  // Pull all active flows for this account. Active set is bounded
  // (the builder discourages double-trigger overlap; partial index
  // makes the lookup index-supported).
  const { data: flows, error } = await db
    .from("flows")
    .select("*")
    .eq("account_id", accountId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error || !flows) return null;

  const typed = flows as FlowRow[];

  // 1. Explicit follow-up flow attached to the broadcast that sent the parent template.
  const followUpId = options?.templateContext?.follow_up_flow_id;
  if (followUpId) {
    const explicit = typed.find((f) => f.id === followUpId);
    if (explicit) return explicit;
  }

  // 2. Click-to-WhatsApp Ad referral triggers (highest specificity for paid leads).
  if (options?.referralContext) {
    for (const flow of typed) {
      if (flow.trigger_type === "ad_referral") {
        const cfg = flow.trigger_config as AdReferralTriggerConfig;
        if (matchesAdReferralTrigger(options.referralContext, cfg)) {
          return flow;
        }
      }
    }
  }

  // 3. Template / broadcast reply triggers.
  if (options?.templateContext?.template_name) {
    for (const flow of typed) {
      if (flow.trigger_type === "template_reply") {
        const cfg = flow.trigger_config as TemplateReplyTriggerConfig;
        if (matchesTemplateReplyTrigger(options.templateContext, message, cfg)) {
          return flow;
        }
      }
    }
  }

  if (options?.explicitProjectOnly) return null;

  // 4. Keyword and first-inbound triggers (original behavior).
  for (const flow of typed) {
    if (flow.trigger_type === "keyword") {
      const cfg = flow.trigger_config as KeywordTriggerConfig;
      if (candidates.some((text) => matchesKeywordTrigger(text, cfg))) {
        return flow;
      }
    } else if (flow.trigger_type === "first_inbound_message" && isFirstInbound) {
      return flow;
    }
    // 'manual' triggers do not auto-start from inbound messages.
  }
  return null;
}

// ============================================================
// Node executors — each handles ONE node type. send_buttons and
// send_list also persist `last_prompt_message_id` so the inbox
// thread can quote the prompt the customer is replying to.
// ============================================================

async function sendButtonsAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendButtonsNodeConfig;
  // Every customer-visible string is interpolated against run.vars —
  // same treatment send_message / collect_input already get (#553).
  // `reply_id` is deliberately NOT interpolated: it is the routing key
  // matchReplyId compares the tapped button against, so it must reach
  // Meta byte-for-byte as authored. Interpolation can push a title past
  // Meta's 20-char cap; meta-api's validator throws a descriptive error
  // and the caller logs it — we never truncate silently.
  const { whatsapp_message_id } = await engineSendInteractiveButtons({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run.vars),
    headerText: interpolateOptionalVars(cfg.header_text, run.vars),
    footerText: interpolateOptionalVars(cfg.footer_text, run.vars),
    buttons: cfg.buttons.map((b) => ({
      id: b.reply_id,
      title: interpolateVars(b.title, run.vars),
    })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_buttons",
    whatsapp_message_id,
  });
  // Look up our internal message id so we can stash it on the run.
  // Cheap — indexed on `messages.message_id`.
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function sendListAndSuspend(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<{ outcome: "advanced"; node_key: string }> {
  const cfg = node.config as unknown as SendListNodeConfig;
  // See sendButtonsAndSuspend — interpolate every visible string,
  // never the row `reply_id`.
  const { whatsapp_message_id } = await engineSendInteractiveList({
    accountId: run.account_id,
    userId: run.user_id,
    conversationId: run.conversation_id!,
    contactId: run.contact_id!,
    bodyText: interpolateVars(cfg.text, run.vars),
    buttonLabel: interpolateVars(cfg.button_label, run.vars),
    headerText: interpolateOptionalVars(cfg.header_text, run.vars),
    footerText: interpolateOptionalVars(cfg.footer_text, run.vars),
    sections: cfg.sections.map((s) => ({
      title: interpolateOptionalVars(s.title, run.vars),
      rows: s.rows.map((r) => ({
        id: r.reply_id,
        title: interpolateVars(r.title, run.vars),
        description: interpolateOptionalVars(r.description, run.vars),
      })),
    })),
  });
  await logEvent(db, run.id, "message_sent", node.node_key, {
    node_type: "send_list",
    whatsapp_message_id,
  });
  const { data: msg } = await db
    .from("messages")
    .select("id")
    .eq("message_id", whatsapp_message_id)
    .maybeSingle();
  await db
    .from("flow_runs")
    .update({
      last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
    })
    .eq("id", run.id);
  return { outcome: "advanced", node_key: node.node_key };
}

async function executeHandoff(
  db: AdminClient,
  run: FlowRunRow,
  node: FlowNodeRow,
): Promise<void> {
  const cfg = node.config as { assign_to?: string; note?: string };
  const convUpdate: Record<string, unknown> = {
    status: "pending",
    updated_at: new Date().toISOString(),
  };
  let resolvedAssignee: string | null = cfg.assign_to ?? null;
  if (cfg.assign_to === "round_robin") {
    resolvedAssignee = await pickNextRoundRobinAgent(db, run.account_id);
  }
  if (resolvedAssignee) convUpdate.assigned_agent_id = resolvedAssignee;
  if (run.conversation_id) {
    await db
      .from("conversations")
      .update(convUpdate)
      .eq("id", run.conversation_id);
  }
  const interpolatedNote = cfg.note ? interpolateVars(cfg.note, run.vars) : null;
  await logEvent(db, run.id, "handoff", node.node_key, {
    note: interpolatedNote,
    assigned_to: resolvedAssignee,
  });
  // Persist a rich handoff summary note on the contact so the assigned
  // agent sees all collected Flow answers immediately in the inbox sidebar.
  const summaryBody = formatHandoffSummaryNote(interpolatedNote, run.vars);
  if (summaryBody && run.contact_id) {
    try {
      await db.from("contact_notes").insert({
        account_id: run.account_id,
        contact_id: run.contact_id,
        user_id: resolvedAssignee ?? run.user_id,
        content: summaryBody,
      });
    } catch {
      // Best-effort — never block handoff completion on note insert.
    }
  }
  await endRun(db, run.id, "handed_off", "handoff_node");
}

async function writeContactField(
  db: AdminClient,
  accountId: string,
  contactId: string,
  field: string,
  value: string,
): Promise<void> {
  if (!field.trim()) return;
  if (field.startsWith("custom:")) {
    const customFieldId = field.slice("custom:".length);
    if (!customFieldId) return;
    const { data: def } = await db
      .from("custom_fields")
      .select("id")
      .eq("id", customFieldId)
      .eq("account_id", accountId)
      .maybeSingle();
    if (!def) return;
    await db
      .from("contact_custom_values")
      .upsert(
        { contact_id: contactId, custom_field_id: customFieldId, value },
        { onConflict: "contact_id,custom_field_id" },
      );
    return;
  }
  const allowed = new Set(["name", "email", "company"]);
  if (!allowed.has(field)) return;
  await db
    .from("contacts")
    .update({ [field]: value, updated_at: new Date().toISOString() })
    .eq("id", contactId)
    .eq("account_id", accountId);
}

/**
 * Resolve a condition node's subject value from DB / run state, then
 * call the pure `evaluateConditionPredicate`. Splits out so the
 * predicate itself stays unit-testable without a Supabase mock.
 *
 * Subject sources:
 *   - `var` → `flow_runs.vars[subject_key]` (captured by collect_input
 *     or http_fetch in v2).
 *   - `tag` → present iff `contact_tags(contact_id, tag_id)` exists.
 *     `subject_key` IS the tag UUID; the SELECT returns 1 row or 0.
 *   - `contact_field` → one of name/email/phone/company on `contacts`.
 */
async function evaluateConditionNode(
  db: AdminClient,
  run: FlowRunRow,
  cfg: ConditionNodeConfig,
): Promise<boolean> {
  let subjectValue: string | undefined;
  if (cfg.subject === "var") {
    const v = run.vars[cfg.subject_key];
    subjectValue = typeof v === "string" ? v : v === undefined ? undefined : String(v);
  } else if (cfg.subject === "tag") {
    const { count } = await db
      .from("contact_tags")
      .select("contact_id", { count: "exact", head: true })
      .eq("contact_id", run.contact_id!)
      .eq("tag_id", cfg.subject_key);
    // For tags, "present" really is the only meaningful test — the
    // `present`/`absent` operators are the natural fit. equals/contains
    // against a tag UUID would still work mechanically (compare its
    // existence to the value).
    subjectValue = (count ?? 0) > 0 ? cfg.subject_key : undefined;
  } else {
    const ALLOWED = ["name", "email", "phone", "company"] as const;
    type AllowedField = (typeof ALLOWED)[number];
    if (!ALLOWED.includes(cfg.subject_key as AllowedField)) {
      throw new Error(`unsupported contact_field: ${cfg.subject_key}`);
    }
    const { data } = await db
      .from("contacts")
      .select(cfg.subject_key)
      .eq("id", run.contact_id!)
      .maybeSingle();
    const raw = (data as Record<string, unknown> | null)?.[cfg.subject_key];
    subjectValue = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  }
  return evaluateConditionPredicate({
    operator: cfg.operator,
    subjectValue,
    configValue: cfg.value,
  });
}

/**
 * Tiny `{{vars.foo}}` interpolation. Used by send_message + collect_input
 * prompt text so a captured `name` can show up in the next prompt
 * ("Thanks {{vars.name}}, what's your email?"). Missing vars render as
 * empty string — the same behavior as the automations engine.
 */
function interpolateVars(template: string, vars: Record<string, unknown>): string {
  if (!template) return "";
  return template.replace(/\{\{vars\.([a-zA-Z0-9_]+)\}\}/g, (_, key) => {
    const v = vars[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

/**
 * `interpolateVars` for optional config fields (header_text, footer_text,
 * list section titles, row descriptions). An absent field stays absent
 * — `interpolateVars(undefined)` would return "" and meta-api treats
 * header/footer/description by truthiness, so "" is harmless there, but
 * keeping `undefined` means the payload we log and send matches what
 * the author configured rather than sprouting empty strings.
 */
function interpolateOptionalVars(
  template: string | undefined,
  vars: Record<string, unknown>,
): string | undefined {
  return template === undefined || template === null
    ? undefined
    : interpolateVars(template, vars);
}

async function endRun(
  db: AdminClient,
  runId: string,
  status: "completed" | "handed_off" | "cancelled" | "failed",
  reason: string,
): Promise<void> {
  await db
    .from("flow_runs")
    .update({
      status,
      ended_at: new Date().toISOString(),
      end_reason: reason,
    })
    .eq("id", runId)
    .eq("status", "active");
}

// ============================================================
// The synchronous advance loop. Walks through auto-advance nodes
// until it hits one that suspends (send_buttons/send_list) or
// terminates (handoff/end). Each suspending node persists the
// new current_node_key before returning.
// ============================================================

async function advanceFromNodeKey(
  db: AdminClient,
  run: FlowRunRow,
  startNodeKey: string,
  nodes: Map<string, FlowNodeRow>,
): Promise<{ outcome: "advanced" | "completed" | "handed_off" }> {
  let currentKey: string | null = startNodeKey;
  for (let safety = 0; safety < MAX_NODES_PER_ADVANCE; safety += 1) {
    if (!currentKey) {
      await logEvent(db, run.id, "error", null, {
        reason: "next_node_key was null mid-advance",
      });
      await endRun(db, run.id, "failed", "missing_next_node");
      return { outcome: "completed" };
    }
    const node: FlowNodeRow | null = nodes.get(currentKey) ?? null;
    if (!node) {
      await logEvent(db, run.id, "error", currentKey, {
        reason: "node_not_found",
      });
      await endRun(db, run.id, "failed", "node_not_found");
      return { outcome: "completed" };
    }
    await logEvent(db, run.id, "node_entered", node.node_key, {
      node_type: node.node_type,
    });

    if (node.node_type === "start") {
      currentKey = (node.config as unknown as StartNodeConfig).next_node_key;
      continue;
    }
    if (node.node_type === "send_message") {
      const cfg = node.config as unknown as SendMessageNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.text, run.vars),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_message",
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_text_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_text_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_media") {
      const cfg = node.config as unknown as SendMediaNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendMedia({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          kind: cfg.media_type,
          link: cfg.media_url,
          caption: cfg.caption
            ? interpolateVars(cfg.caption, run.vars)
            : undefined,
          filename: cfg.filename,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_media",
          media_type: cfg.media_type,
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_media_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_media_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "collect_input") {
      // Send the prompt and suspend. Customer's next TEXT reply will
      // wake us up via handleReplyForActiveRun's collect_input branch.
      const cfg = node.config as unknown as CollectInputNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
    userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.prompt_text, run.vars),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "collect_input",
          whatsapp_message_id,
        });
        const { data: msg } = await db
          .from("messages")
          .select("id")
          .eq("message_id", whatsapp_message_id)
          .maybeSingle();
        await db
          .from("flow_runs")
          .update({
            last_prompt_message_id: (msg as { id: string } | null)?.id ?? null,
          })
          .eq("id", run.id);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "collect_input_prompt_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "collect_input_prompt_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "condition") {
      const cfg = node.config as unknown as ConditionNodeConfig;
      let branch: "true" | "false";
      try {
        branch = (await evaluateConditionNode(db, run, cfg))
          ? "true"
          : "false";
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "condition_evaluation_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "condition_evaluation_failed");
        return { outcome: "completed" };
      }
      currentKey =
        branch === "true" ? cfg.true_next : cfg.false_next;
      await logEvent(db, run.id, "node_entered", node.node_key, {
        condition_result: branch,
        advancing_to: currentKey,
      });
      continue;
    }
    if (node.node_type === "set_tag") {
      const cfg = node.config as unknown as SetTagNodeConfig;
      try {
        if (cfg.mode === "add") {
          await addContactTagAndDispatch({
            db,
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
            context: {
              conversation_id: run.conversation_id ?? undefined,
              vars: run.vars,
            },
          });
        } else {
          await removeContactTag(db, {
            accountId: run.account_id,
            contactId: run.contact_id!,
            tagId: cfg.tag_id,
          });
        }
      } catch (err) {
        // Non-fatal — log + advance. A tag-write failure shouldn't
        // strand the customer mid-flow.
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "set_tag_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "update_contact_field") {
      const cfg = node.config as unknown as UpdateContactFieldNodeConfig;
      try {
        const value = interpolateVars(cfg.value ?? "", run.vars);
        await writeContactField(
          db,
          run.account_id,
          run.contact_id!,
          cfg.field,
          value,
        );
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "update_contact_field_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "create_deal") {
      const cfg = node.config as unknown as CreateDealNodeConfig;
      try {
        const { data: acct } = await db
          .from("accounts")
          .select("default_currency")
          .eq("id", run.account_id)
          .maybeSingle();
        const title = interpolateVars(cfg.title ?? "", run.vars).trim() || "New Lead";
        const value = cfg.value_expr
          ? parseNumericValue(interpolateVars(cfg.value_expr, run.vars))
          : 0;
        await db.from("deals").insert({
          account_id: run.account_id,
          user_id: run.user_id,
          pipeline_id: cfg.pipeline_id,
          stage_id: cfg.stage_id,
          contact_id: run.contact_id,
          title,
          value,
          currency: (acct as { default_currency?: string } | null)?.default_currency ?? "USD",
          status: "open",
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "create_deal_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_location") {
      const cfg = node.config as unknown as SendLocationNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendLocation({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          latitude: Number(cfg.latitude),
          longitude: Number(cfg.longitude),
          name: cfg.name ? interpolateVars(cfg.name, run.vars) : undefined,
          address: cfg.address ? interpolateVars(cfg.address, run.vars) : undefined,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_location",
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_location_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_location_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "send_template") {
      const cfg = node.config as unknown as SendTemplateNodeConfig;
      try {
        const params = cfg.variables
          ? Object.keys(cfg.variables)
              .sort((a, b) => Number(a) - Number(b))
              .map((k) => interpolateVars(String(cfg.variables![k]), run.vars))
          : [];
        const headerMediaUrl = cfg.header_media_url
          ? interpolateVars(cfg.header_media_url, run.vars).trim() || undefined
          : undefined;
        const { whatsapp_message_id } = await engineSendTemplate({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          templateName: cfg.template_name,
          language: cfg.language,
          params,
          headerMediaUrl,
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "send_template",
          template_name: cfg.template_name,
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_template_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_template_failed");
        return { outcome: "completed" };
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "move_deal_stage") {
      const cfg = node.config as unknown as MoveDealStageNodeConfig;
      try {
        if (run.contact_id && cfg.pipeline_id && cfg.stage_id) {
          const { data: latestDeals } = await db
            .from("deals")
            .select("id")
            .eq("account_id", run.account_id)
            .eq("contact_id", run.contact_id)
            .eq("pipeline_id", cfg.pipeline_id)
            .eq("status", "open")
            .order("created_at", { ascending: false })
            .limit(1);
          const dealId = (latestDeals?.[0] as { id?: string } | undefined)?.id;
          if (dealId) {
            await db
              .from("deals")
              .update({ stage_id: cfg.stage_id, updated_at: new Date().toISOString() })
              .eq("id", dealId)
              .eq("account_id", run.account_id);
          }
        }
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "move_deal_stage_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      currentKey = cfg.next_node_key;
      continue;
    }
    if (node.node_type === "wait") {
      const cfg = node.config as unknown as WaitNodeConfig;
      const resumeAt = computeWaitResumeAt(new Date(), cfg.amount ?? 1, cfg.unit ?? "hours");
      await db
        .from("flow_runs")
        .update({
          current_node_key: node.node_key,
          resume_at: resumeAt.toISOString(),
          last_advanced_at: new Date().toISOString(),
        })
        .eq("id", run.id)
        .eq("status", "active");
      run.current_node_key = node.node_key;
      run.resume_at = resumeAt.toISOString();
      await logEvent(db, run.id, "node_entered", node.node_key, {
        node_type: "wait",
        resume_at: resumeAt.toISOString(),
      });
      return { outcome: "advanced" };
    }
    if (node.node_type === "ai_qa") {
      const cfg = node.config as unknown as AiQaNodeConfig;
      try {
        const { whatsapp_message_id } = await engineSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: interpolateVars(cfg.prompt_text, run.vars),
        });
        await logEvent(db, run.id, "message_sent", node.node_key, {
          node_type: "ai_qa",
          whatsapp_message_id,
        });
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "ai_qa_prompt_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "ai_qa_prompt_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "send_buttons") {
      // Same failure contract as send_message / send_media /
      // collect_input above: log + fail the run. Previously an
      // exception here (Meta error, or meta-api's length validation —
      // now reachable via interpolation, see sendButtonsAndSuspend)
      // escaped to dispatchInboundToFlows' catch, which only
      // console.error'd and left the run active + stuck on the prior
      // node with nothing in flow_run_events.
      try {
        await sendButtonsAndSuspend(db, run, node);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_buttons_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_buttons_failed");
        return { outcome: "completed" };
      }
      // Persist the new current_node_key via optimistic UPDATE.
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "send_list") {
      try {
        await sendListAndSuspend(db, run, node);
      } catch (err) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "send_list_failed",
          detail: err instanceof Error ? err.message : String(err),
        });
        await endRun(db, run.id, "failed", "send_list_failed");
        return { outcome: "completed" };
      }
      const advanced = await advanceCurrentNodeKey(
        db,
        run.id,
        run.current_node_key,
        node.node_key,
      );
      if (!advanced) {
        await logEvent(db, run.id, "error", node.node_key, {
          reason: "lost_race_during_advance",
        });
      }
      return { outcome: "advanced" };
    }
    if (node.node_type === "handoff") {
      await executeHandoff(db, run, node);
      return { outcome: "handed_off" };
    }
    if (node.node_type === "end") {
      await logEvent(db, run.id, "completed", node.node_key);
      await endRun(db, run.id, "completed", "end_node");
      return { outcome: "completed" };
    }
    // Unknown node type — shouldn't happen given the CHECK constraint.
    await logEvent(db, run.id, "error", node.node_key, {
      reason: `unknown_node_type:${node.node_type}`,
    });
    await endRun(db, run.id, "failed", "unknown_node_type");
    return { outcome: "completed" };
  }
  // Safety break — log + fail.
  await logEvent(db, run.id, "error", currentKey, {
    reason: "advance_loop_safety_break",
  });
  await endRun(db, run.id, "failed", "advance_loop_overflow");
  return { outcome: "completed" };
}

/**
 * Optimistic UPDATE — only advance current_node_key when it matches
 * the value we read at the top of dispatch. If another webhook beat
 * us, the row's pointer has already moved and our UPDATE returns
 * zero rows; we treat that as a no-op and let the other run continue.
 */
async function advanceCurrentNodeKey(
  db: AdminClient,
  runId: string,
  expectedOldKey: string | null,
  newKey: string,
): Promise<boolean> {
  // PostgREST: when expectedOldKey is null we can't `.eq` (would match
  // any row); use `.is('current_node_key', null)` instead.
  let q = db
    .from("flow_runs")
    .update({
      current_node_key: newKey,
      last_advanced_at: new Date().toISOString(),
    })
    .eq("id", runId)
    .eq("status", "active");
  if (expectedOldKey === null) {
    q = q.is("current_node_key", null);
  } else {
    q = q.eq("current_node_key", expectedOldKey);
  }
  const { data, error } = await q.select("id");
  if (error) {
    console.error("[flows] advanceCurrentNodeKey error:", error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

async function claimReplyTransition(
  db: AdminClient,
  run: FlowRunRow,
  nextNodeKey: string,
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  const fromKey = run.current_node_key;
  if (fromKey === null) return false;
  const nextSeq = (run.transition_seq ?? 0) + 1;
  const { data, error } = await db
    .from("flow_runs")
    .update({
      ...extra,
      current_node_key: nextNodeKey,
      transition_seq: nextSeq,
      reprompt_count: 0,
      last_advanced_at: new Date().toISOString(),
    })
    .eq("id", run.id)
    .eq("status", "active")
    .eq("current_node_key", fromKey)
    .eq("transition_seq", run.transition_seq ?? 0)
    .select("id");
  if (error) {
    console.error("[flows] claimReplyTransition error:", error.message);
    return false;
  }
  if (!Array.isArray(data) || data.length !== 1) return false;
  run.current_node_key = nextNodeKey;
  run.transition_seq = nextSeq;
  run.reprompt_count = 0;
  return true;
}

async function closeActiveRun(
  db: AdminClient,
  run: FlowRunRow,
  closure: ActiveRunClosure,
  now: Date,
): Promise<void> {
  if (closure.kind === "timeout") {
    await markRunTimedOut(db, run.id, closure.check, "timed_out_on_reply", now);
    return;
  }
  await endRun(
    db,
    run.id,
    closure.kind === "cancel" ? "cancelled" : "failed",
    closure.reason,
  );
}

// ============================================================
// Public entry point — the webhook calls this on every inbound.
// ============================================================

export async function dispatchInboundToFlows(
  input: DispatchInboundInput & { isFirstInboundMessage: boolean },
): Promise<DispatchInboundResult> {
  const db = supabaseAdmin();
  let ownedRunId: string | null = null;
  try {
    const activeRun = await loadActiveRunForContact(
      db,
      input.accountId,
      input.contactId,
    );

    // Idempotency — only matters if there's already a run for this
    // contact. For new runs, the partial unique index catches duplicate
    // starts at INSERT time.
    if (activeRun) {
      ownedRunId = activeRun.id;
      const dupe = await isDuplicateInbound(
        db,
        input.accountId,
        input.contactId,
        input.message.meta_message_id,
      );
      if (dupe) {
        return {
          consumed: true,
          flow_run_id: activeRun.id,
          outcome: "duplicate_inbound_ignored",
        };
      }
      // One SELECT for the whole flow's nodes — advance loop is now
      // in-memory. See loadAllNodes.
      const [runFlow, nodes] = await Promise.all([
        loadFlow(db, activeRun.flow_id),
        loadAllNodes(db, activeRun.flow_id),
      ]);
      const now = new Date();
      const closure = closureForActiveRun({
        run: activeRun,
        flow: runFlow,
        nodeKeys: nodes,
        now,
      });
      if (!closure) {
        // Explicit project-entry switch: if the buyer clicked a different
        // project's CTWA ad or replied to a different project's broadcast/template,
        // supersede the stale active run when the target flow allows it.
        const hasExplicitEntry = Boolean(
          input.templateContext?.follow_up_flow_id ||
            input.templateContext?.template_name ||
            input.referralContext,
        );
        if (hasExplicitEntry) {
          const switchTarget = await findEntryFlow(
            db,
            input.accountId,
            input.message,
            input.isFirstInboundMessage,
            {
              templateContext: input.templateContext,
              referralContext: input.referralContext,
              explicitProjectOnly: true,
            },
          );
          if (
            switchTarget &&
            switchTarget.id !== activeRun.flow_id &&
            switchTarget.entry_node_id &&
            switchTarget.supersede_active_run !== false
          ) {
            await endRun(db, activeRun.id, "cancelled", "superseded_by_project_trigger");
            ownedRunId = null;
            const targetNodes = await loadAllNodes(db, switchTarget.id);
            return startNewRun(db, switchTarget, input, targetNodes);
          }
        }
        return handleReplyForActiveRun(
          db,
          activeRun,
          runFlow!,
          input.message,
          nodes,
        );
      }
      await closeActiveRun(db, activeRun, closure, now);
      ownedRunId = null;
    }

    // No active run → look for a flow whose entry trigger matches.
    const flow = await findEntryFlow(
      db,
      input.accountId,
      input.message,
      input.isFirstInboundMessage,
      {
        templateContext: input.templateContext,
        referralContext: input.referralContext,
      },
    );
    if (!flow || !flow.entry_node_id) {
      return { consumed: false, outcome: "no_match" };
    }
    const nodes = await loadAllNodes(db, flow.id);
    return startNewRun(db, flow, input, nodes);
  } catch (err) {
    console.error(
      "[flows] dispatchInboundToFlows threw:",
      err instanceof Error ? err.message : err,
    );
    if (ownedRunId) {
      return { consumed: true, flow_run_id: ownedRunId, outcome: "run_error" };
    }
    return { consumed: false, outcome: "no_match" };
  }
}

async function handleReplyForActiveRun(
  db: AdminClient,
  run: FlowRunRow,
  flow: FlowRow,
  message: ParsedInbound,
  nodes: Map<string, FlowNodeRow>,
): Promise<DispatchInboundResult> {
  // Note: we intentionally do NOT persist the raw customer text. A
  // `collect_input` prompt that asks "what's your card number?" would
  // otherwise leave the PAN sitting in flow_run_events.payload forever,
  // visible to anyone with access to the runs viewer or the events
  // table. Length is enough for "did they actually reply?" debugging;
  // for the captured value itself, the `node_entered` event already
  // records `captured_key` + `captured_length` after the var is stored.
  await logEvent(db, run.id, "reply_received", run.current_node_key, {
    meta_message_id: message.meta_message_id,
    reply_kind: message.kind,
    reply_id: message.kind === "interactive_reply" ? message.reply_id : null,
    text_length: message.kind === "text" ? message.text.length : null,
  });

  const currentNode = nodes.get(run.current_node_key!)!;

  // Two ways a reply can advance:
  //   1. Interactive button/list tap on a send_buttons/send_list node.
  //   2. Text reply on a collect_input node — capture into vars.
  //
  // Everything else falls through to the fallback policy below.
  let matched: string | null = null;
  if (
    message.kind === "interactive_reply" &&
    (currentNode.node_type === "send_buttons" ||
      currentNode.node_type === "send_list")
  ) {
    matched = matchReplyId(currentNode, message.reply_id);
  } else if (currentNode.node_type === "wait") {
    // Customer replied early during a wait node — interrupt the timer and
    // advance immediately along `on_reply_next` (or `on_timeout_next`).
    const cfg = currentNode.config as unknown as WaitNodeConfig;
    const nextKey = cfg.on_reply_next || cfg.on_timeout_next;
    if (nextKey) {
      if (!(await claimReplyTransition(db, run, nextKey, { resume_at: null }))) {
        return lostReplyRace(db, run, currentNode.node_key);
      }
      run.resume_at = null;
      const outcome = await advanceFromNodeKey(db, run, nextKey, nodes);
      return { consumed: true, flow_run_id: run.id, outcome: outcome.outcome };
    }
  } else if (currentNode.node_type === "ai_qa" && message.kind === "text") {
    const cfg = currentNode.config as unknown as AiQaNodeConfig;
    const maxTurns = cfg.max_turns && cfg.max_turns > 0 ? cfg.max_turns : 3;
    const prevTurns = Number(run.vars._ai_qa_turns ?? 0);
    const lowerText = message.text.trim().toLowerCase();
    const wantsExit = (cfg.exit_keywords ?? []).some(
      (kw) => kw.trim() && lowerText.includes(kw.trim().toLowerCase()),
    );
    if (wantsExit || prevTurns >= maxTurns) {
      const cleanedVars = { ...run.vars, _ai_qa_turns: 0 };
      if (!(await claimReplyTransition(db, run, cfg.next_node_key, { vars: cleanedVars }))) {
        return lostReplyRace(db, run, currentNode.node_key);
      }
      run.vars = cleanedVars;
      const outcome = await advanceFromNodeKey(db, run, cfg.next_node_key, nodes);
      return { consumed: true, flow_run_id: run.id, outcome: outcome.outcome };
    }
    // Delegate the question to the account's RAG Knowledge Base AI.
    const nextVars = { ...run.vars, _ai_qa_turns: prevTurns + 1 };
    await db
      .from("flow_runs")
      .update({ vars: nextVars, last_advanced_at: new Date().toISOString() })
      .eq("id", run.id)
      .eq("status", "active");
    run.vars = nextVars;
    if (run.conversation_id && run.contact_id) {
      await dispatchInboundToAiReply({
        accountId: run.account_id,
        conversationId: run.conversation_id,
        contactId: run.contact_id,
        configOwnerUserId: run.user_id,
        inboundMessageId: message.meta_message_id,
      });
    }
    return { consumed: true, flow_run_id: run.id, outcome: "advanced" };
  } else if (
    message.kind === "text" &&
    currentNode.node_type === "collect_input"
  ) {
    const cfg = currentNode.config as unknown as CollectInputNodeConfig;
    const captured = message.text.trim();
    if (
      captured.length > 0 &&
      cfg.var_key &&
      cfg.next_node_key &&
      validateCollectedInput(captured, cfg)
    ) {
      const newVars = { ...run.vars, [cfg.var_key]: captured };
      if (!(await claimReplyTransition(db, run, cfg.next_node_key, { vars: newVars }))) {
        return lostReplyRace(db, run, currentNode.node_key);
      }
      run.vars = newVars;
      if (cfg.save_to_field && run.contact_id) {
        try {
          await writeContactField(
            db,
            run.account_id,
            run.contact_id,
            cfg.save_to_field,
            captured,
          );
        } catch (err) {
          await logEvent(db, run.id, "error", currentNode.node_key, {
            reason: "collect_input_save_field_failed",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
      await logEvent(db, run.id, "node_entered", currentNode.node_key, {
        captured_key: cfg.var_key,
        captured_length: captured.length,
      });
      const outcome = await advanceFromNodeKey(db, run, cfg.next_node_key, nodes);
      return { consumed: true, flow_run_id: run.id, outcome: outcome.outcome };
    }
  }

  if (matched) {
    if (!(await claimReplyTransition(db, run, matched))) {
      return lostReplyRace(db, run, currentNode.node_key);
    }
    const outcome = await advanceFromNodeKey(db, run, matched, nodes);
    return {
      consumed: true,
      flow_run_id: run.id,
      outcome: outcome.outcome,
    };
  }

  // No match → fallback. Apply the policy.
  const policy = resolveFallbackPolicy(flow.fallback_policy);
  const newReprompts = run.reprompt_count + 1;
  const action = decideFallback({ policy, reprompt_count: newReprompts });
  if (action.type === "ignore") {
    await logEvent(db, run.id, "fallback_fired", run.current_node_key, {
      action: action.type,
      reprompt_count: newReprompts,
    });
    // Don't consume — let automations have a shot at it.
    return { consumed: false, flow_run_id: run.id, outcome: "no_match" };
  }

  const fallbackClaim: Record<string, unknown> =
    action.type === "reprompt"
      ? { reprompt_count: newReprompts }
      : {
          reprompt_count: newReprompts,
          status: action.type === "handoff" ? "handed_off" : "completed",
          ended_at: new Date().toISOString(),
          end_reason:
            action.type === "handoff"
              ? "fallback_exhausted"
              : "fallback_exhausted_end",
        };
  if (!(await claimFallbackTransition(db, run, fallbackClaim))) {
    return lostReplyRace(db, run, currentNode.node_key);
  }
  await logEvent(db, run.id, "fallback_fired", currentNode.node_key, {
    action: action.type,
    reprompt_count: newReprompts,
  });
  if (action.type === "reprompt") {
    // Re-send the same prompt. Same node, no current_node_key change.
    // The interactive helpers interpolate run.vars themselves, so a
    // reprompt renders the same text the original prompt did. A send
    // failure here is logged but does not end the run — the customer
    // still has the original prompt on screen and can retry.
    try {
      if (currentNode.node_type === "send_buttons") {
        await sendButtonsAndSuspend(db, run, currentNode);
      } else if (currentNode.node_type === "send_list") {
        await sendListAndSuspend(db, run, currentNode);
      } else if (currentNode.node_type === "collect_input") {
        // Customer typed something that failed validation (or empty).
        // Send the custom retry_prompt if authored, else re-send prompt_text.
        const cfg = currentNode.config as unknown as CollectInputNodeConfig;
        const retryText = cfg.retry_prompt?.trim()
          ? interpolateVars(cfg.retry_prompt, run.vars)
          : interpolateVars(cfg.prompt_text, run.vars);
        await engineSendText({
          accountId: run.account_id,
          userId: run.user_id,
          conversationId: run.conversation_id!,
          contactId: run.contact_id!,
          text: retryText,
        });
      }
    } catch (err) {
      await logEvent(db, run.id, "error", currentNode.node_key, {
        reason: "reprompt_send_failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    return { consumed: true, flow_run_id: run.id, outcome: "fallback_fired" };
  }
  if (action.type === "handoff") {
    if (run.conversation_id) {
      await db
        .from("conversations")
        .update({ status: "pending", updated_at: new Date().toISOString() })
        .eq("id", run.conversation_id);
    }
    await logEvent(db, run.id, "handoff", run.current_node_key, {
      reason: "fallback_exhausted",
    });
    return { consumed: true, flow_run_id: run.id, outcome: "handed_off" };
  }
  return { consumed: true, flow_run_id: run.id, outcome: "completed" };
}

async function claimFallbackTransition(
  db: AdminClient,
  run: FlowRunRow,
  update: Record<string, unknown>,
): Promise<boolean> {
  const fromKey = run.current_node_key;
  if (fromKey === null) return false;
  const nextSeq = (run.transition_seq ?? 0) + 1;
  const { data, error } = await db
    .from("flow_runs")
    .update({ ...update, transition_seq: nextSeq })
    .eq("id", run.id)
    .eq("status", "active")
    .eq("current_node_key", fromKey)
    .eq("transition_seq", run.transition_seq ?? 0)
    .select("id");
  if (error) {
    console.error("[flows] claimFallbackTransition error:", error.message);
    return false;
  }
  if (!Array.isArray(data) || data.length !== 1) return false;
  run.transition_seq = nextSeq;
  run.reprompt_count = update.reprompt_count as number;
  return true;
}

async function lostReplyRace(
  db: AdminClient,
  run: FlowRunRow,
  nodeKey: string,
): Promise<DispatchInboundResult> {
  await logEvent(db, run.id, "error", nodeKey, {
    reason: "lost_race_during_reply",
  });
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: "duplicate_inbound_ignored",
  };
}

async function loadProjectVars(
  db: AdminClient,
  accountId: string,
  projectId: string | null | undefined,
): Promise<Record<string, unknown>> {
  if (!projectId) return {};
  const { data, error } = await db
    .from("projects")
    .select(
      "id, name, slug, location_name, latitude, longitude, price_range, configurations, rera_id, brochure_url, floor_plan_url",
    )
    .eq("id", projectId)
    .eq("account_id", accountId)
    .maybeSingle();
  if (error || !data) return {};
  const p = data as Record<string, unknown>;
  return {
    project_id: p.id,
    project_name: p.name ?? "",
    project_slug: p.slug ?? "",
    project_location: p.location_name ?? "",
    project_price_range: p.price_range ?? "",
    project_configurations: p.configurations ?? "",
    project_rera_id: p.rera_id ?? "",
    project_brochure_url: p.brochure_url ?? "",
    project_floor_plan_url: p.floor_plan_url ?? "",
  };
}

async function startNewRun(
  db: AdminClient,
  flow: FlowRow,
  input: DispatchInboundInput,
  nodes: Map<string, FlowNodeRow>,
  extraVars: Record<string, unknown> = {},
): Promise<DispatchInboundResult> {
  const projectVars = await loadProjectVars(db, flow.account_id, flow.project_id);
  const initialVars: Record<string, unknown> = {
    ...projectVars,
    ...(input.templateContext?.template_name
      ? { template_name: input.templateContext.template_name }
      : {}),
    ...(input.templateContext?.button_payload
      ? { template_button_payload: input.templateContext.button_payload }
      : {}),
    ...(input.referralContext?.headline
      ? { ad_headline: input.referralContext.headline }
      : {}),
    ...(input.referralContext?.source_id
      ? { ad_source_id: input.referralContext.source_id }
      : {}),
    ...extraVars,
  };

  // INSERT — partial unique index `idx_one_active_run_per_contact`
  // catches concurrent inserts with 23505. We catch and return as
  // consumed:true (the parallel webhook handles it).
  const { data: inserted, error: insErr } = await db
    .from("flow_runs")
    .insert({
      flow_id: flow.id,
      // Tenancy: NOT NULL post-017. The partial unique index
      // `idx_one_active_run_per_contact` is over (account_id,
      // contact_id) WHERE status='active', so two accounts sharing
      // a contact phone number each run their own flows independently.
      account_id: flow.account_id,
      // Audit: preserves the flow's author on the run row for log
      // attribution.
      user_id: flow.user_id,
      contact_id: input.contactId,
      conversation_id: input.conversationId,
      status: "active",
      current_node_key: flow.entry_node_id,
      ...(Object.keys(initialVars).length > 0 ? { vars: initialVars } : {}),
    })
    .select("*")
    .maybeSingle();
  if (insErr) {
    // 23505 = unique_violation → another webhook is starting the run.
    const msg = insErr.message ?? "";
    if (msg.includes("23505") || msg.includes("duplicate key")) {
      return { consumed: true, outcome: "duplicate_inbound_ignored" };
    }
    console.error("[flows] startNewRun insert error:", insErr.message);
    return { consumed: false, outcome: "no_match" };
  }
  const run = inserted as FlowRunRow;
  await logEvent(db, run.id, "started", flow.entry_node_id, {
    flow_id: flow.id,
    trigger_type: flow.trigger_type,
    meta_message_id: input.message.meta_message_id,
  });
  // Bump the flow's execution counter — used by the builder UI to
  // surface "X runs since activation" on the flow card.
  //
  // Atomic RPC (migration 012) rather than read-modify-write: two
  // concurrent webhooks starting runs for different contacts on the
  // same flow would otherwise both read N and both write N+1, losing
  // a count. Mirrors the automations engine's use of
  // `increment_automation_execution_count` (migration 007).
  const { error: incErr } = await db.rpc("increment_flow_execution_count", {
    p_flow_id: flow.id,
  });
  if (incErr) {
    // Non-fatal — the run itself succeeded; only the counter is off.
    console.error("[flows] execution_count rpc error:", incErr.message);
  }

  // Run the advance loop starting from the entry node.
  const outcome = await advanceFromNodeKey(db, run, flow.entry_node_id!, nodes);
  return {
    consumed: true,
    flow_run_id: run.id,
    outcome: outcome.outcome === "advanced" ? "started" : outcome.outcome,
  };
}

/**
 * Programmatically enrolls a contact into an active Flow (used by
 * Automations' `start_flow` step). Cancels any prior active run for
 * this contact when `supersede` is true (default).
 */
export async function startFlowForContact(args: {
  accountId: string;
  userId: string;
  flowId: string;
  contactId: string;
  conversationId: string;
  initialVars?: Record<string, unknown>;
  supersede?: boolean;
}): Promise<DispatchInboundResult> {
  const db = supabaseAdmin();
  const flow = await loadFlow(db, args.flowId);
  if (!flow || flow.account_id !== args.accountId || flow.status !== "active" || !flow.entry_node_id) {
    return { consumed: false, outcome: "no_match" };
  }

  const existing = await loadActiveRunForContact(db, args.accountId, args.contactId);
  if (existing) {
    if (args.supersede === false) {
      return { consumed: false, flow_run_id: existing.id, outcome: "no_match" };
    }
    await endRun(db, existing.id, "cancelled", "superseded_by_start_flow");
  }

  const nodes = await loadAllNodes(db, flow.id);
  return startNewRun(
    db,
    flow,
    {
      accountId: args.accountId,
      userId: args.userId,
      contactId: args.contactId,
      conversationId: args.conversationId,
      message: {
        kind: "text",
        text: "",
        meta_message_id: `automation-start-flow:${flow.id}:${Date.now()}`,
      },
    },
    nodes,
    args.initialVars ?? {},
  );
}

/**
 * Called by `/api/flows/cron`: resumes any active Flow runs parked on a
 * `wait` node whose `resume_at <= now`.
 */
export async function resumeDueFlowWaits(
  db: AdminClient,
  now: Date,
  limit = 100,
): Promise<number> {
  const query = db
    .from("flow_runs")
    .select("*")
    .eq("status", "active");
  if (typeof (query as unknown as { lte?: unknown }).lte !== "function") {
    return 0;
  }
  const { data: dueRuns, error } = await query
    .lte("resume_at", now.toISOString())
    .order("resume_at", { ascending: true })
    .limit(limit);
  if (error || !dueRuns || dueRuns.length === 0) return 0;

  let resumed = 0;
  for (const run of dueRuns as FlowRunRow[]) {
    if (!run.current_node_key) continue;
    const flow = await loadFlow(db, run.flow_id);
    if (!flow || flow.status !== "active") {
      await endRun(db, run.id, "cancelled", "flow_not_active");
      continue;
    }
    const nodes = await loadAllNodes(db, run.flow_id);
    const waitNode = nodes.get(run.current_node_key);
    if (!waitNode || waitNode.node_type !== "wait") {
      await db.from("flow_runs").update({ resume_at: null }).eq("id", run.id);
      continue;
    }
    const cfg = waitNode.config as unknown as WaitNodeConfig;
    if (!cfg.on_timeout_next) {
      await endRun(db, run.id, "completed", "wait_no_next");
      continue;
    }
    const claimed = await claimReplyTransition(db, run, cfg.on_timeout_next, {
      resume_at: null,
    });
    if (!claimed) continue;
    run.resume_at = null;
    await advanceFromNodeKey(db, run, cfg.on_timeout_next, nodes);
    resumed += 1;
  }
  return resumed;
}

/**
 * Dispatches a `deal_stage_changed` event to any active Flow matching the
 * target pipeline & stage.
 */
export async function dispatchDealStageChangedToFlows(args: {
  accountId: string;
  userId: string;
  contactId: string;
  conversationId: string;
  pipelineId: string;
  stageId: string;
  dealTitle?: string;
}): Promise<number> {
  const db = supabaseAdmin();
  const { data: flows, error } = await db
    .from("flows")
    .select("*")
    .eq("account_id", args.accountId)
    .eq("status", "active")
    .eq("trigger_type", "deal_stage_changed");
  if (error || !flows || flows.length === 0) return 0;

  let started = 0;
  for (const flow of flows as FlowRow[]) {
    const cfg = flow.trigger_config as DealStageChangedTriggerConfig;
    if (cfg.stage_id !== args.stageId) continue;
    if (cfg.pipeline_id && cfg.pipeline_id !== args.pipelineId) continue;
    const res = await startFlowForContact({
      accountId: args.accountId,
      userId: args.userId,
      flowId: flow.id,
      contactId: args.contactId,
      conversationId: args.conversationId,
      initialVars: {
        deal_pipeline_id: args.pipelineId,
        deal_stage_id: args.stageId,
        ...(args.dealTitle ? { deal_title: args.dealTitle } : {}),
      },
      supersede: flow.supersede_active_run !== false,
    });
    if (res.consumed) started += 1;
  }
  return started;
}
