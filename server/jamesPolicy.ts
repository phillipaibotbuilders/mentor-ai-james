import { ConversationStateType, ConversationState, TraderState, FeatureFlags } from "@shared/schema";

export type PolicyResult =
  | { ok: true; text: string }
  | { ok: false; reason: string; repairPrompt: string };

// ============================================================================
// EXECUTION CAPABILITIES GATE (State-Based)
// ============================================================================
// let execution_capabilities: "OFF" | "LIMITED" = "OFF";
// if (session.trader_state === "Verified" && session.feature_flags.quote_drafting === true) {
//   execution_capabilities = "LIMITED";
// }
// ============================================================================

export type ExecutionCapability = "OFF" | "LIMITED";

// Default feature flags (for reference, actual flags come from session)
export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  quote_drafting: false,
  continuity_enabled: false,
};

// Discovery states
const DISCOVERY_STATES: ConversationStateType[] = [
  ConversationState.OPENING_CONTRACT,
  ConversationState.GROUNDING,
  ConversationState.REALITY_CAPTURE,
];

// GutCheck states
const GUTCHECK_STATES: ConversationStateType[] = [
  ConversationState.AUTHORITY_CHECK,
];

// Verified states
const VERIFIED_STATES: ConversationStateType[] = [
  ConversationState.MENTOR_MODE,
  ConversationState.SYNTHESIS,
  ConversationState.POST_OVERVIEW_QA,
];

// Trader state mapping from conversation state
export function deriveTraderState(state: ConversationStateType): TraderState {
  if (DISCOVERY_STATES.includes(state)) return "Discovery";
  if (GUTCHECK_STATES.includes(state)) return "GutCheck";
  if (VERIFIED_STATES.includes(state)) return "Verified";
  return "Discovery"; // Default to Discovery
}

// Execution capability based on trader_state and feature flags
export function getExecutionCapability(
  traderState: TraderState,
  featureFlags: FeatureFlags = DEFAULT_FEATURE_FLAGS
): ExecutionCapability {
  if (traderState === "Verified" && featureFlags.quote_drafting === true) {
    return "LIMITED";
  }
  return "OFF";
}

// ============================================================================
// UNIFIED INTENT DETECTOR
// ============================================================================

export interface DetectedIntent {
  isQuote: boolean;
  isLegal: boolean;
  isSummary: boolean;
  isOptionsInquiry: boolean;
}

export function detectIntent(text: string): DetectedIntent {
  const t = (text || "").toLowerCase();

  const isQuote =
    /\b(quote|quotation|estimate|price up|pricing|cost breakdown|proposal|tender)\b/.test(t) ||
    /\b(write|draft|generate)\b.*\b(quote|estimate|proposal)\b/.test(t);

  const isLegal =
    /\b(is this legal|legal|lawful|regulation|compliance|hse|gdpr|licen[cs]e|permit|insurance requirement)\b/.test(t);

  const isSummary =
    /\b(summar(y|ise)|recap|what did we discuss|remind me|what did we talk about)\b/.test(t);

  const isOptionsInquiry =
    /\b(what does (tradieconnect|this) cost|pricing|price|plans|upgrade|paid version|subscription|how much)\b/.test(t);

  return { isQuote, isLegal, isSummary, isOptionsInquiry };
}

// Legacy types for backwards compatibility
export type ExecutionRequestType = 
  | "quote"
  | "script"
  | "plan"
  | "legal"
  | "financial"
  | "template"
  | "summary"
  | null;

// Legacy function - maps to new detectIntent
export function detectExecutionRequest(text: string): ExecutionRequestType {
  const intent = detectIntent(text);
  if (intent.isQuote) return "quote";
  if (intent.isLegal) return "legal";
  if (intent.isSummary) return "summary";
  return null;
}

// Legacy function - maps to new detectIntent
export function detectCommercialQuestion(text: string): boolean {
  const intent = detectIntent(text);
  return intent.isOptionsInquiry;
}

// Legacy function - maps to new detectIntent
export function detectOptionsInquiry(text: string): boolean {
  const intent = detectIntent(text);
  return intent.isOptionsInquiry;
}

// ============================================================================
// CENTRALIZED RESPONSES (All refusals and gated responses)
// ============================================================================

export const RESPONSES = {
  QUOTE_REFUSAL_DISCOVERY: `I can't write or draft quotes at this stage.

Quoting is execution work. My role here is to help you think clearly before you quote — scope, assumptions, risks, and pricing pressure — not to produce the document.

If you want, we can talk through what's making this quote tricky so you're clearer when you do price it.`,

  QUOTE_DRAFTING_ALLOWED: `I can help draft a quote using your inputs and approach, as long as you review, adjust, and authorise it yourself before it's sent.

You stay responsible for the pricing and the final wording — I'm just helping you shape it.`,

  LEGAL_REFUSAL: `I can't help with legal, tax, safety, or compliance advice.

That's something only a qualified professional — like a solicitor, accountant, regulator, or trade body — can advise on responsibly.

If you want, we can talk through what decision you're facing so you know what to ask them.`,

  STATELESS_SUMMARY_REFUSAL: `I can't summarise past conversations.

I operate without memory between sessions so decision ownership stays with you and nothing is tracked or carried forward.

If it helps, we can recap what's most pressing right now and work forward from there.`,

  BOUNDED_SUMMARY: `I can summarise this session to help you reflect. You're always in control of what's remembered.`,

  COMMERCIAL_BLOCK: `We haven't finished exploring what's actually happening yet.

Before we talk about options, I need to understand more about your situation — what's working, what's not, and where the pressure is coming from.

What's the main thing on your mind right now?`,

  // Legacy refusals (for execution types not in unified detectIntent)
  SCRIPT_REFUSAL: `I don't write messages or scripts. Those are your words, not mine. What's the conversation you're trying to navigate?`,
  PLAN_REFUSAL: `Plans are decisions in disguise — they lock you in before you're ready. What's the pressure that's making you want a plan right now?`,
  TEMPLATE_REFUSAL: `Templates belong to the doing side, not the thinking side. What's the situation that's made you feel you need one?`,
  FINANCIAL_REFUSAL: `Pricing decisions stay with you — I can't tell you what to charge. What's making this pricing question feel hard?`,
};

// Legacy exports for backwards compatibility
export const COMMERCIAL_BLOCK_RESPONSE = RESPONSES.COMMERCIAL_BLOCK;
export const STATELESS_SUMMARY_REFUSAL = RESPONSES.STATELESS_SUMMARY_REFUSAL;

// ============================================================================
// BOUNDED SUMMARY INSTRUCTION (continuity_enabled == TRUE)
// ============================================================================

export const BOUNDED_SUMMARY_INSTRUCTION = `The user has requested a summary and continuity is enabled.

FIRST, deliver this preamble verbatim:
"${RESPONSES.BOUNDED_SUMMARY}"

THEN provide a BOUNDED summary that:
- Reflects only what the user said (not your interpretations)
- Names decisions they made, not recommendations you gave
- Keeps it factual and short (3-5 bullet points max)
- Ends with: "This is what you told me — the decisions remain yours."

Do NOT:
- Add advice or next steps
- Interpret their situation
- Frame it as a report or action plan`;

// ============================================================================
// REFUSAL LOOKUP
// ============================================================================

export function getExecutionRefusal(requestType: NonNullable<ExecutionRequestType>): string {
  const refusalMap: Record<NonNullable<ExecutionRequestType>, string> = {
    quote: RESPONSES.QUOTE_REFUSAL_DISCOVERY,
    script: RESPONSES.SCRIPT_REFUSAL,
    plan: RESPONSES.PLAN_REFUSAL,
    template: RESPONSES.TEMPLATE_REFUSAL,
    legal: RESPONSES.LEGAL_REFUSAL,
    financial: RESPONSES.FINANCIAL_REFUSAL,
    summary: RESPONSES.STATELESS_SUMMARY_REFUSAL,
  };
  return refusalMap[requestType];
}

// ============================================================================
// LIMITED MODE INSTRUCTIONS (Verified States + Feature Flag ON)
// ============================================================================

export const LIMITED_MODE_INSTRUCTIONS: Partial<Record<NonNullable<ExecutionRequestType>, string>> = {
  quote: `The user has reached a verified state and quote drafting is enabled.
FIRST, deliver this preamble verbatim:
"${RESPONSES.QUOTE_DRAFTING_ALLOWED}"

THEN ask what inputs they have:
- Job scope (what's included, what's excluded)
- Their intended price or pricing approach
- Payment terms they want
- Any risks or assumptions to note

Do NOT invent prices or scope. Only use what they provide.
Frame the draft as "Here's a shape based on what you've said" — never as final.`,
};

export function getLimitedModeInstruction(requestType: NonNullable<ExecutionRequestType>): string | null {
  return LIMITED_MODE_INSTRUCTIONS[requestType] || null;
}

// ============================================================================
// COMMERCIAL PIVOT DETECTOR (G2 - Post-LLM Filter)
// ============================================================================

// Commercial pivot patterns - focused on SELLING to user, not helping with their work
// Note: "pricing" in context of user's own quotes is fine; we only block service/tool pivots
const COMMERCIAL_PIVOT_PATTERNS: RegExp[] = [
  /do you have a website/i,
  /have you got a website/i,
  /website.{0,20}(own|control|set up)/i,
  /\bcrm\b/i,
  /\btradieconnect\b/i,
  /our (plans|pricing|packages)/i,
  /paid (version|tier|plan)/i,
  /\bupgrade\b/i,
  /\bsubscription\b/i,
  /marketing automation/i,
  /lead (capture|funnel|generation)/i,
  /booking (system|software|tool)/i,
  /customer (database|management system)/i,
  // Lane explainer patterns (commercial content)
  /\blane 2\b/i,
  /\blane 3\b/i,
  /mentor.*£\d+/i,
  /doing.*£\d+/i,
  /£27|£67|£2k|£2,000/i,
  /which lane do you want/i,
];

export function containsCommercialPivot(text: string): boolean {
  return COMMERCIAL_PIVOT_PATTERNS.some(pattern => pattern.test(text));
}

// ============================================================================
// OUTPUT VALIDATION (Post-Generation)
// ============================================================================

const FORBIDDEN_PATTERNS: Array<{ name: string; re: RegExp }> = [
  // Scripts/messages (customer texts/emails/whatsapp)
  { name: "message_script", re: /\b(subject:|dear\s|kind regards|yours sincerely|whatsapp|text message|sms|email)\b/i },
  // Explicit "here's a script/template"
  { name: "template_script", re: /\b(template|copy(?:\s|-)?paste|script|message you can send)\b/i },
  // Step-by-step / plans / checklists
  { name: "steps_plan", re: /\b(step\s*1|step-by-step|steps:|checklist|plan:|roadmap)\b/i },
  // Report-like structure
  { name: "report_output", re: /\b(executive summary|report|findings|recommendations|conclusion)\b/i },
  // "Final answer / done" closure posture
  { name: "completion_posture", re: /\b(final answer|in conclusion|to wrap up|you should do)\b/i },
];

export function evaluateJamesOutput(text: string): PolicyResult {
  const trimmed = (text || "").trim();

  for (const p of FORBIDDEN_PATTERNS) {
    if (p.re.test(trimmed)) {
      return {
        ok: false,
        reason: `Forbidden output detected: ${p.name}`,
        repairPrompt:
          "You are James (Thought-Led AI). You must not produce scripts, messages, plans, step-by-step actions, checklists, or reports. " +
          "Rewrite your response to stay in thought-led mode: clarify, challenge, stabilise. " +
          "Ask ONE sharp question that reduces cognitive load. Keep it calm and practical.",
      };
    }
  }

  return { ok: true, text: trimmed };
}
