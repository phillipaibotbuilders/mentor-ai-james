import { ConversationStateType, ConversationState, TraderState, FeatureFlags } from "@shared/schema";

export type PolicyResult =
  | { ok: true; text: string }
  | { ok: false; reason: string; repairPrompt: string };

// ============================================================================
// EXECUTION CAPABILITIES GATE (State-Based)
// ============================================================================
// IF trader_state IN ["Discovery", "GutCheck"] THEN execution_capabilities = OFF
// ELSE IF trader_state == "Verified" AND feature_flags.quote_drafting == ON THEN LIMITED
// ============================================================================

export type ExecutionCapability = "OFF" | "LIMITED";

// Default feature flags (for reference, actual flags come from session)
export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  quote_drafting: false,
  continuity_enabled: false,
};

// Discovery states = execution OFF
const DISCOVERY_STATES: ConversationStateType[] = [
  ConversationState.OPENING_CONTRACT,
  ConversationState.GROUNDING,
  ConversationState.REALITY_CAPTURE,
];

// GutCheck states = execution OFF
const GUTCHECK_STATES: ConversationStateType[] = [
  ConversationState.AUTHORITY_CHECK,
];

// Verified states = execution LIMITED (if feature flag ON)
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

export function getExecutionCapability(
  state: ConversationStateType,
  featureFlags: FeatureFlags = DEFAULT_FEATURE_FLAGS
): ExecutionCapability {
  if (DISCOVERY_STATES.includes(state) || GUTCHECK_STATES.includes(state)) {
    return "OFF";
  }
  if (VERIFIED_STATES.includes(state) && featureFlags.quote_drafting) {
    return "LIMITED";
  }
  return "OFF"; // Default to OFF
}

// ============================================================================
// EXECUTION REQUEST DETECTOR
// ============================================================================

export type ExecutionRequestType = 
  | "quote"
  | "script"
  | "plan"
  | "legal"
  | "financial"
  | "template"
  | "summary"
  | null;

const EXECUTION_REQUEST_PATTERNS: Array<{ type: ExecutionRequestType; re: RegExp }> = [
  { type: "quote", re: /\b(write|draft|create|give|make|do)\b.{0,20}\b(quote|estimate|proposal|price)\b/i },
  { type: "script", re: /\b(write|draft|create|give|make)\b.{0,20}\b(script|message|email|text|whatsapp|sms)\b/i },
  { type: "plan", re: /\b(write|draft|create|give|make|do)\b.{0,20}\b(plan|roadmap|checklist|steps|strategy)\b/i },
  { type: "template", re: /\b(write|draft|create|give|make)\b.{0,20}\b(template|contract|invoice|terms)\b/i },
  { type: "legal", re: /\b(is this|am i|are we|would it be)\b.{0,15}\b(legal|illegal|allowed|lawful|liable)\b/i },
  { type: "financial", re: /\b(how much|what.{0,10}charge|pricing advice|set.{0,10}rate)\b/i },
  { type: "summary", re: /\b(summarise|summarize|sum up|recap|overview of what we)\b/i },
];

export function detectExecutionRequest(text: string): ExecutionRequestType {
  const trimmed = (text || "").trim().toLowerCase();
  for (const p of EXECUTION_REQUEST_PATTERNS) {
    if (p.re.test(trimmed)) {
      return p.type;
    }
  }
  return null;
}

// ============================================================================
// COMMERCIAL QUESTION GATE
// ============================================================================
// IF discovery_complete == FALSE OR user_has_not_asked_about_options == TRUE THEN
//   BLOCK commercial_questions
// END IF
// ============================================================================

const COMMERCIAL_QUESTION_PATTERNS: RegExp[] = [
  /\b(what|tell me about|explain).{0,20}(paid|premium|upgrade|subscription|pricing|cost|plans?)\b/i,
  /\b(how much|what.{0,10}cost|pricing)\b/i,
  /\b(tradieconnect|tradie connect)\b/i,
  /\b(what.{0,15}options?|what.{0,15}services?)\b.{0,20}\b(offer|provide|have)\b/i,
  /\b(sign up|subscribe|get started|buy|purchase)\b/i,
];

export function detectCommercialQuestion(text: string): boolean {
  const trimmed = (text || "").trim().toLowerCase();
  return COMMERCIAL_QUESTION_PATTERNS.some(re => re.test(trimmed));
}

// Check if user has explicitly asked about options/services
const OPTIONS_INQUIRY_PATTERNS: RegExp[] = [
  /\b(what|do you have|tell me about|explain).{0,20}(options?|services?|help|offer)\b/i,
  /\b(can you help|how can you help|what can you do)\b/i,
];

export function detectOptionsInquiry(text: string): boolean {
  const trimmed = (text || "").trim().toLowerCase();
  return OPTIONS_INQUIRY_PATTERNS.some(re => re.test(trimmed));
}

export const COMMERCIAL_BLOCK_RESPONSE = `We haven't finished exploring what's actually happening yet.

Before we talk about options, I need to understand more about your situation — what's working, what's not, and where the pressure is coming from.

What's the main thing on your mind right now?`;

// ============================================================================
// HARD REFUSAL RESPONSES (Behaviour-Led, No Policy Narration)
// ============================================================================

export const EXECUTION_REFUSALS: Record<NonNullable<ExecutionRequestType>, string> = {
  quote: "I can't write or draft quotes at this stage.\n\nQuoting is execution work. My role here is to help you think clearly before you quote — scope, assumptions, risks, and pricing pressure — not to produce the document.\n\nIf you want, we can talk through what's making this quote tricky so you're clearer when you do price it.",
  script: "I don't write messages or scripts. Those are your words, not mine. What's the conversation you're trying to navigate?",
  plan: "Plans are decisions in disguise — they lock you in before you're ready. What's the pressure that's making you want a plan right now?",
  template: "Templates belong to the doing side, not the thinking side. What's the situation that's made you feel you need one?",
  legal: "I can't help with legal, tax, safety, or compliance advice.\n\nThat's something only a qualified professional — like a solicitor, accountant, regulator, or trade body — can advise on responsibly.\n\nIf you want, we can talk through what decision you're facing so you know what to ask them.",
  financial: "Pricing decisions stay with you — I can't tell you what to charge. What's making this pricing question feel hard?",
  summary: "I don't do summaries. If something's unclear, we can revisit it. What's still on your mind?",
};

// ============================================================================
// STATELESS SUMMARY REFUSAL (continuity_enabled == FALSE)
// ============================================================================

export const STATELESS_SUMMARY_REFUSAL = `I can't summarise past conversations.

I operate without memory between sessions so decision ownership stays with you and nothing is tracked or carried forward.

If it helps, we can recap what's most pressing right now and work forward from there.`;

// ============================================================================
// BOUNDED SUMMARY INSTRUCTION (continuity_enabled == TRUE)
// ============================================================================

export const BOUNDED_SUMMARY_INSTRUCTION = `The user has requested a summary and continuity is enabled.

FIRST, deliver this preamble verbatim:
"I can summarise this session to help you reflect. You're always in control of what's remembered."

THEN provide a BOUNDED summary that:
- Reflects only what the user said (not your interpretations)
- Names decisions they made, not recommendations you gave
- Keeps it factual and short (3-5 bullet points max)
- Ends with: "This is what you told me — the decisions remain yours."

Do NOT:
- Add advice or next steps
- Interpret their situation
- Frame it as a report or action plan`;

export function getExecutionRefusal(requestType: NonNullable<ExecutionRequestType>): string {
  return EXECUTION_REFUSALS[requestType];
}

// ============================================================================
// LIMITED MODE RESPONSES (Verified States + Feature Flag ON)
// ============================================================================
// When execution_capabilities == LIMITED, allow constrained help

// Preamble James delivers before helping with quote drafting in LIMITED mode
export const LIMITED_MODE_PREAMBLE: Partial<Record<NonNullable<ExecutionRequestType>, string>> = {
  quote: "I can help draft a quote using your inputs and approach, as long as you review, adjust, and authorise it yourself before it's sent.\n\nYou stay responsible for the pricing and the final wording — I'm just helping you shape it.",
};

export const LIMITED_MODE_INSTRUCTIONS: Partial<Record<NonNullable<ExecutionRequestType>, string>> = {
  quote: `The user has reached a verified state and quote drafting is enabled.
FIRST, deliver this preamble verbatim:
"I can help draft a quote using your inputs and approach, as long as you review, adjust, and authorise it yourself before it's sent.

You stay responsible for the pricing and the final wording — I'm just helping you shape it."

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
