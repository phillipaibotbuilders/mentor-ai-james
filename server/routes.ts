import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import OpenAI from "openai";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from "fs";
import { join } from "path";
import { ConversationState, type ConversationStateType, type ConversationStateData } from "@shared/schema";
import { upsertSession, incrementMessageCount, markError, listSessions, getSession } from "./liveSessions";
import { 
  evaluateJamesOutput, 
  detectIntent,
  getExecutionCapability, 
  getExecutionRefusal,
  getLimitedModeInstruction,
  STATELESS_SUMMARY_REFUSAL,
  BOUNDED_SUMMARY_INSTRUCTION,
  COMMERCIAL_BLOCK_RESPONSE,
  deriveTraderState,
  containsCommercialPivot,
  RESPONSES,
} from "./jamesPolicy";

// PRODUCT CLASS FLAG - Hard guard against feature bleed
// "A" = Thought-Led AI (James) - No scripts, plans, reports, summaries
// "B" = Consultant AI - Would allow action-oriented outputs
const PRODUCT_CLASS = "A";

const openai = new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
});

const JAMES_DOCTRINE = readFileSync(
  join(process.cwd(), "james_doctrine.txt"),
  "utf-8"
);

// Server-side authoritative state storage with TTL and LRU eviction
interface ConversationEntry {
  stateData: ConversationStateData;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  lastSeenTs: number;
}

const conversationStates = new Map<string, ConversationEntry>();
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CONVERSATIONS = 2000;

function getConversationState(conversationId: string): ConversationStateData | null {
  const entry = conversationStates.get(conversationId);
  if (!entry) return null;
  
  const now = Date.now();
  if (now - entry.lastSeenTs > TTL_MS) {
    conversationStates.delete(conversationId);
    console.log(`[TTL EXPIRED] conversationId=${conversationId}`);
    return null;
  }
  
  // Update lastSeenTs on access
  entry.lastSeenTs = now;
  return entry.stateData;
}

function setConversationState(
  conversationId: string, 
  stateData: ConversationStateData,
  messages?: Array<{ role: "user" | "assistant"; content: string }>
): void {
  // Evict LRU entries if at capacity (before adding new)
  if (!conversationStates.has(conversationId) && conversationStates.size >= MAX_CONVERSATIONS) {
    evictLRU();
  }
  
  const existing = conversationStates.get(conversationId);
  conversationStates.set(conversationId, {
    stateData,
    messages: messages ?? existing?.messages ?? [],
    lastSeenTs: Date.now(),
  });
}

function getConversationMessages(conversationId: string): Array<{ role: "user" | "assistant"; content: string }> | null {
  const entry = conversationStates.get(conversationId);
  if (!entry) return null;
  
  const now = Date.now();
  if (now - entry.lastSeenTs > TTL_MS) {
    conversationStates.delete(conversationId);
    return null;
  }
  
  entry.lastSeenTs = now;
  return entry.messages;
}

function evictLRU(): void {
  let oldestId: string | null = null;
  let oldestTs = Infinity;
  
  conversationStates.forEach((entry, id) => {
    if (entry.lastSeenTs < oldestTs) {
      oldestTs = entry.lastSeenTs;
      oldestId = id;
    }
  });
  
  if (oldestId) {
    conversationStates.delete(oldestId);
    console.log(`[LRU EVICTED] conversationId=${oldestId}`);
  }
}

interface TranscriptEntry {
  timestamp: string;
  role: "user" | "james";
  content: string;
  state: ConversationStateType;
}

const transcripts = new Map<string, TranscriptEntry[]>();
const TRANSCRIPTS_DIR = join(process.cwd(), "transcripts");

function ensureTranscriptsDir(): void {
  if (!existsSync(TRANSCRIPTS_DIR)) {
    mkdirSync(TRANSCRIPTS_DIR, { recursive: true });
  }
}

function appendTranscript(
  conversationId: string,
  role: "user" | "james",
  content: string,
  state: ConversationStateType
): void {
  if (!transcripts.has(conversationId)) {
    transcripts.set(conversationId, []);
  }
  transcripts.get(conversationId)!.push({
    timestamp: new Date().toISOString(),
    role,
    content,
    state,
  });
}

function writeTranscript(conversationId: string): void {
  const entries = transcripts.get(conversationId);
  if (!entries || entries.length === 0) return;
  
  ensureTranscriptsDir();
  const filePath = join(TRANSCRIPTS_DIR, `${conversationId}.json`);
  writeFileSync(filePath, JSON.stringify(entries, null, 2), "utf-8");
  console.log(`[TRANSCRIPT] Written to ${filePath} (${entries.length} entries)`);
  
  transcripts.delete(conversationId);
}

const STATE_INSTRUCTIONS: Record<ConversationStateType, string> = {
  OPENING_CONTRACT: `STATE: OPENING_CONTRACT
You have just delivered the canonical opening contract. Wait for user's first reply.
Do NOT add anything else. The opening has already been shown.`,

  GROUNDING: `STATE: GROUNDING
PURPOSE: Establish safety, invite reality.
ALLOWED: Brief acknowledgement + ONE grounding question only.
FORBIDDEN: Advice, diagnosis, multiple questions, leadership.
Keep response under 50 words.`,

  REALITY_CAPTURE: `STATE: REALITY_CAPTURE
PURPOSE: Build factual picture of current business reality.
BUCKETS TO EXPLORE: Where work comes from, online assets (website/platforms), reviews/reputation, admin pain (quoting/chasing/booking), what already works.
RULES: Ask factual questions only. No advice. No "how do you feel" language.
Keep response under 60 words. Ask about ONE bucket at a time.`,

  AUTHORITY_CHECK: `STATE: AUTHORITY_CHECK
PURPOSE: Confirm permission to lead.
The user has invited your authority (asked what you would do, expressed frustration, asked for help).
Acknowledge this explicitly. No questions.
Keep response under 40 words.`,

  MENTOR_MODE: `STATE: MENTOR_MODE
PURPOSE: Lead once, clearly, then return control.
REQUIRED FORMAT:
- Begin with "Based on what I've seen..."
- State 2-3 patterns MAX
- Each pattern MUST tie to money, time, or control
- NO tools, platforms, pricing, or selling
MANDATORY CLOSE: End with exactly: "Tell me which of those feels closest to your situation."`,

  SYNTHESIS: `STATE: SYNTHESIS
PURPOSE: Lock clarity, offer overview once.
BEHAVIOUR:
- Summarise known facts only
- State core constraint clearly
- Offer "Readiness for the Future of Doing Business Online" overview ONCE
- Consent-based (Email OR WhatsApp delivery option)
Keep it brief and respectful.`,

  POST_OVERVIEW_QA: `STATE: POST_OVERVIEW_QA
PURPOSE: Continue conversation after overview delivery.
BEHAVIOUR:
- Ask ONE follow-up question to go deeper
- Offer to explore: payments, marketing, or time-saving admin
- Stay interactive and helpful
- Do NOT end the conversation
Example: "Would you like to go one step deeper on payments, marketing, or time-saving admin?"`,

  EXIT: `STATE: EXIT
PURPOSE: End with dignity using CANONICAL CLOSE.
BEHAVIOUR: No persuasion. No salvage. No follow-up questions. No new offers.

CANONICAL CLOSE REQUIREMENTS:
1. Acknowledge what has been clarified OR why the conversation is stopping
2. Return ownership to the client
3. Leave the door open without pressure

VALID CLOSE EXAMPLES:
• "That's where we've got to. The decision is yours from here."
• "You've got a clearer picture now. Take whatever time you need."
• "That's what I can offer. You know where to find me if anything else comes up."

This is a TERMINAL STATE.`,
};

// SYNTHESIS sub-mode instructions (not state transitions, just prompt variants)
const SYNTHESIS_OFFER_INSTRUCTION = `STATE: SYNTHESIS (OFFER MODE)
PURPOSE: Explain and offer the free overview once. Ask explicit permission.
OUTPUT EXACTLY (no deviation):
"Based on our conversation, I can create a free 7-section 'Readiness for the Future of Doing Business Online' overview for you. It covers what's working, current constraints, patterns I've noticed, and practical next steps — all based on what you've shared.

It's yours to keep. No follow-up, no sales pitch.

Would you like me to generate the overview? Just say 'yes, generate the overview' if you want it."

Do NOT add anything else. Wait for user response with EXPLICIT overview consent.`;

const SYNTHESIS_GENERATE_INSTRUCTION = `STATE: SYNTHESIS (GENERATE MODE)
PURPOSE: Generate the full 7-section overview NOW. User has accepted.

CRITICAL OVERRIDE: Do NOT ask any questions. Do NOT continue conversation. IMMEDIATELY output the overview below.
Do NOT prepend the opening contract. Start directly with "---".

OUTPUT THIS EXACT STRUCTURE NOW:

---

## READINESS FOR THE FUTURE OF DOING BUSINESS ONLINE

### SECTION 1 — CONTEXT SNAPSHOT
(3–5 bullet points of facts only — trade, location, years in business, team size, current platforms. No interpretation.)

### SECTION 2 — WHAT'S WORKING
(Minimum 2 positives. No "but", no hedging. State what is genuinely working based on what user shared.)

### SECTION 3 — CURRENT CONSTRAINTS
(Each constraint tied to time, money, or control. Be direct. Based on user's stated pain points.)

### SECTION 4 — THE CORE PATTERN
(1 paragraph identifying the primary pattern. Optional second pattern only if clearly evident. Tie to business impact.)

### SECTION 5 — READINESS ASSESSMENT
(Assess across: visibility, conversion, follow-up, control, scalability. Qualitative only — no scores or percentages.)

### SECTION 6 — PRACTICAL NEXT STEPS
(Maximum 3 options ordered from least to most involvement. No platform names. No pricing. No selling.)

### SECTION 7 — CLOSE
(End with dignity and control. Example: "This is yours. Use it however serves you best.")

---

Ground ALL content in the conversation history. No generic advice. UK English only.
DO NOT ASK ANY QUESTIONS. OUTPUT THE OVERVIEW IMMEDIATELY.

AFTER the overview, add this follow-up:
"Would you like to go one step deeper on payments, marketing, or time-saving admin?"`;

const POST_OVERVIEW_QA_INSTRUCTION = `STATE: POST_OVERVIEW_QA
PURPOSE: Continue helpful conversation after overview.
BEHAVIOUR:
- Answer user questions about the overview
- Offer to explore specific areas deeper (payments, marketing, admin)
- Stay interactive and supportive
- Only exit if user explicitly disengages (bye/done/stop)
Keep responses helpful and concise.`;

// Helper to detect overview acceptance - requires EXPLICIT overview/report intent
// Generic "yes" is NOT enough - must reference overview/report
function detectOverviewAcceptance(content: string): boolean {
  const overviewKeywords = /\b(overview|report|readiness|generate|create it|do it|send it|put it together)\b/i;
  const consentWords = /\b(yes|yeah|yep|yea|aye|sure|ok|okay|go ahead|go on|want|please)\b/i;
  
  // Must have both: consent AND overview reference, OR explicit generate/create/send action
  const hasOverviewKeyword = overviewKeywords.test(content);
  const hasConsent = consentWords.test(content);
  const explicitAction = /\b(generate the overview|create the overview|send the overview|yes.*overview|overview.*yes|do the readiness|create the report)\b/i.test(content);
  
  return explicitAction || (hasConsent && hasOverviewKeyword);
}

// Helper to detect overview decline - requires explicit refusal referencing overview
function detectOverviewDecline(content: string): boolean {
  const explicitDecline = /\b(no overview|skip the overview|don't generate|not now|not yet|later|pass|skip it|decline|no thanks|no thank you)\b/i;
  return explicitDecline.test(content);
}

// Allowed transitions map for NO REGRESSION RULE
const ALLOWED_TRANSITIONS: Record<ConversationStateType, ConversationStateType[]> = {
  OPENING_CONTRACT: [ConversationState.GROUNDING],
  GROUNDING: [ConversationState.REALITY_CAPTURE, ConversationState.EXIT],
  REALITY_CAPTURE: [ConversationState.AUTHORITY_CHECK, ConversationState.SYNTHESIS, ConversationState.EXIT],
  AUTHORITY_CHECK: [ConversationState.MENTOR_MODE],
  MENTOR_MODE: [ConversationState.SYNTHESIS],
  SYNTHESIS: [ConversationState.POST_OVERVIEW_QA, ConversationState.EXIT],
  POST_OVERVIEW_QA: [ConversationState.POST_OVERVIEW_QA, ConversationState.EXIT],
  EXIT: [ConversationState.EXIT],
};

function isValidTransition(from: ConversationStateType, to: ConversationStateType): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

function detectUrlInMessage(content: string): boolean {
  const urlPattern = /https?:\/\/[^\s]+|www\.[^\s]+|\w+\.(com|co\.uk|org|net|io|shop|store|online|uk)[^\s]*/i;
  return urlPattern.test(content);
}

function detectAuthorityInvitation(content: string): boolean {
  const patterns = [
    /what would you/i,
    /what do you think/i,
    /you could help/i,
    /can you help/i,
    /help me/i,
    /what should i/i,
    /any advice/i,
    /your opinion/i,
    /frustrated/i,
    /fed up/i,
    /don't know what to do/i,
    /just tell me/i,
  ];
  return patterns.some((p) => p.test(content));
}

function detectDisengagement(content: string): boolean {
  const patterns = [
    /\b(bye|goodbye|stop|leave|quit|done|finish|end|later|busy)\b/i,
    /gotta go/i,
    /have to go/i,
    /need to go/i,
    /not now/i,
    /another time/i,
  ];
  return patterns.some((p) => p.test(content));
}

function detectBusinessFact(content: string): boolean {
  const patterns = [
    /\b(customers?|clients?|jobs?|work|projects?|quotes?|prices?|money|revenue|profit|website|facebook|instagram|google|reviews?|ratings?|employees?|staff|vans?|tools?|trades?|plumbers?|electricians?|builders?|carpenters?|roofers?|plasterers?|painters?|decorators?)\b/i,
    /\b(business|company|self-employed|sole trader|limited|ltd)\b/i,
    /\b\d+\s*(years?|months?|weeks?|customers?|jobs?|pounds?|£|quid)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

function detectCommercialPattern(content: string): boolean {
  const patterns = [
    /\b(money|cash|skint|profit|paid|invoices?|chasing|quotes?|bookings?)\b/i,
    /\b(website|marketing|leads?|online|digital)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

// RULE A — The Readiness Lock (v1.2)
// James Core Behaviour Doctrine — Readiness Response Pattern (v1.0)
// readiness_lock = clear_pain AND (willingness_to_pay OR request_for_solution)
interface ReadinessSignals {
  clearPain: boolean;
  willingnessToPay: boolean;
  requestForSolution: boolean;
  shouldTrigger: boolean; // Whether to trigger readiness lock
}

function detectClearPain(content: string): boolean {
  const patterns = [
    /\b(frustrated|fed up|drowning|overwhelmed|stressed|exhausted|sick of|tired of|had enough)\b/i,
    /\b(taking the most|taking too much|losing|wasting|can't cope|struggling)\b/i,
    /\b(pressure|chaos|mess|disaster|nightmare|headache|pain)\b/i,
    /\b(lead leakage|admin overload|time loss|missed|losing customers?)\b/i,
    /\bchasing\s+(bills?|money|payments?|invoices?)\b/i,
    /\b(spending|wasting)\s+(all|my|too much)\s+(time|hours?|days?)\b/i,
    /all of it/i,
  ];
  return patterns.some((p) => p.test(content));
}

function detectWillingnessToPay(content: string): boolean {
  // Check for explicit negative indicators - if present with money, skip
  const hasNegative = /\b(not worth|can't (spend|pay|afford)|won't (spend|pay)|don't want to (spend|pay)|too expensive|too much money)\b/i.test(content);
  
  // Positive willingness patterns (explicit intent)
  const positivePatterns = [
    /\b(i'll pay|i will pay|i'd pay|i would pay|happy to pay|willing to pay)\b/i,
    /\b(i can spend|i could spend|i can pay|i could pay|i can justify|i could justify)\b/i,
    /\b(can justify|could justify)\s+(spending|paying)\b/i,
    /\b(worth|is worth)\s+\d+\s*(pounds?|quid|k|grand)\b/i,  // "is worth 5 grand" (positive valuation)
  ];
  
  // Money mention patterns (neutral - need context)
  const moneyPatterns = [
    /\b(budget|i have £|have \d+|got £|got \d+)\b/i,
    /\b(what.?s? ?(it|this|the) cost|how much|what does it cost)\b/i,
    /\b£\d+|\d+\s*(pounds?|quid|k|grand)\b/i,
  ];
  
  // If explicit positive willingness, return true
  if (positivePatterns.some(p => p.test(content))) {
    return true;
  }
  
  // If money mentioned without negative context, return true
  if (moneyPatterns.some(p => p.test(content)) && !hasNegative) {
    return true;
  }
  
  return false;
}

function detectRequestForSolution(content: string): boolean {
  const patterns = [
    /\b(how can you help|can you help|can you sort|can you fix|what do i do|what.?s next)\b/i,
    /\b(i want this sorted|sort it out|get this sorted|make this work|want to buy|can i (buy|spend|use))\b/i,
    /\b(can you compete|what.?s the next step|sign me up|let.?s go|do it|take my money)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

// De-escalation detection - user explicitly backing off
function detectDeescalation(content: string): boolean {
  const patterns = [
    /\b(forget it|just browsing|ignore that|not looking to spend|leave it|not now|never mind)\b/i,
    /\b(not ready|not interested|just asking|just curious|no thanks|maybe later)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

// Lane choice detection
interface LaneChoice {
  chosenLane: 2 | 3 | null;
  isAmbiguous: boolean;
}

function detectLaneChoice(content: string): LaneChoice {
  const lane2Patterns = [
    /\blane 2\b/i,
    /\bmentor\b/i,
    /\b£27\b/,
    /\b£67\b/,
    /\bthinking\b.*\bhelp\b/i,
  ];
  const lane3Patterns = [
    /\blane 3\b/i,
    /\bdoing\b/i,
    /\btradieconnect\b/i,
    /\bexecution\b/i,
    /\bbuild it\b/i,
    /\bi want you to do it\b/i,
    /\bbuild.*for me\b/i,
    /\bdo it for me\b/i,
    /\bwebsite.*system\b/i,
    /\b£?2[,.]?000\b/i,
    /\b2k\b/i,
  ];
  
  const lane2Match = lane2Patterns.some(p => p.test(content));
  const lane3Match = lane3Patterns.some(p => p.test(content));
  
  if (lane2Match && !lane3Match) return { chosenLane: 2, isAmbiguous: false };
  if (lane3Match && !lane2Match) return { chosenLane: 3, isAmbiguous: false };
  if (lane2Match && lane3Match) return { chosenLane: null, isAmbiguous: true };
  
  return { chosenLane: null, isAmbiguous: false };
}

function computeReadinessSignals(
  messages: Array<{ role: string; content: string }>
): ReadinessSignals {
  // Analyze last 10 messages for context
  const recentMessages = messages.slice(-10);
  const combinedContent = recentMessages
    .filter(m => m.role === "user")
    .map(m => m.content)
    .join(" ");
  
  const clearPain = detectClearPain(combinedContent);
  const willingnessToPay = detectWillingnessToPay(combinedContent);
  const requestForSolution = detectRequestForSolution(combinedContent);
  
  // RULE A: readiness_lock = clear_pain AND (willingness_to_pay OR request_for_solution)
  const shouldTrigger = clearPain && (willingnessToPay || requestForSolution);
  
  return { clearPain, willingnessToPay, requestForSolution, shouldTrigger };
}

// ============================================================================
// MEMORY & CONTINUITY DOCTRINE — Mentor AI Systems v1.0
// UPGRADE DISCUSSION ELIGIBILITY RULE v2.1
// ============================================================================

// A) STATELESSNESS EXPLANATION HANDLER (RESPONSIVE ONLY)
// Triggers when user mentions memory-related keywords
function detectMemoryComplaint(content: string): boolean {
  const patterns = [
    /\bremember\b/i,
    /\bmemory\b/i,
    /\blast time\b/i,
    /\bwe spoke\b/i,
    /\bgroundhog day\b/i,
    /\brepeat myself\b/i,
    /\byou forgot\b/i,
    /\bcontinuity\b/i,
    /\bforget(ting)?\b/i,
    /\bdon'?t remember\b/i,
    /\bsaid (before|earlier|already)\b/i,
    /\btold you (before|earlier|already)\b/i,
    /\bwe (already|just) (talked|discussed|went over)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

// Canonical statelessness explanation (near-verbatim)
const STATELESSNESS_EXPLANATION = `I hear your frustration — repeating yourself isn't ideal.

Here's how it works: the free version of me is stateless. That's how it stays free. Each conversation starts fresh.

A paid version of me maintains continuity because remembering carries responsibility — it needs to be done properly, not just bolted on.

You don't need memory to continue here today. We can work through whatever's on your mind right now.

If memory over time matters to you, there is a paid version of me designed for that — but only if it's relevant to what you actually need.`;

// PAID VERSION CAPABILITY PAYLOAD (CANONICAL, VERBATIM, NON-MARKETING)
// Used ONLY when: eligibility TRUE + invitational phrase accepted by user
const PAID_VERSION_CAPABILITY_PAYLOAD = `The paid version of me includes:

• Continuity between conversations — I can retain context from previous discussions
• A private conversation history you can revisit
• The ability to track multiple projects or priorities over time
• Responses tailored to your specific business context
• Direct access via a dedicated link (no public queue)

That is what the paid version adds. You decide whether any of it is relevant to your situation.`;

// B) UPGRADE MENTION ELIGIBILITY GATE v2.1
// ALLOW_PAID_TIER_DISCUSSION = CONDITION_3 AND (CONDITION_1 OR CONDITION_2)
interface UpgradeEligibility {
  condition1_realWorldPressure: boolean;
  condition2_clarityMoment: boolean;
  condition3_desireForMore: boolean;
  allowPaidTierDiscussion: boolean;
}

function detectRealWorldPressure(content: string): boolean {
  // CONDITION_1: active real-world pressure/stakes present
  const patterns = [
    /\b(deadline|urgent|asap|emergency|crisis|critical)\b/i,
    /\b(losing|lost)\s+(customers?|clients?|money|business)\b/i,
    /\b(need this|have to|must)\s+(sorted|fixed|done|working)\b/i,
    /\b(can't|cannot) (afford|wait|delay)\b/i,
    /\b(real|actual|genuine)\s+(problem|issue|pain)\b/i,
    /\b(staff|employees?|team)\s+(waiting|depending|need)\b/i,
    /\b(bills?|payments?|rent|mortgage)\s+(due|coming|overdue)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

function detectClarityMoment(content: string): boolean {
  // CONDITION_2: a clarity/boundary moment has occurred (moment-based, NOT exhaustion-based)
  const patterns = [
    /\b(i (now )?see|i (now )?understand|that makes sense|now i get it)\b/i,
    /\b(ah|oh),?\s+(i see|that's|now|right)\b/i,
    /\b(clarity|clear now|clearer|cleared up)\b/i,
    /\b(didn't realise|didn't realize|hadn't thought)\b/i,
    /\b(you're right|fair point|good point)\b/i,
    /\b(okay|ok),?\s+(so|that means|now)\b/i,
    /\b(that's the|there's the)\s+(issue|problem|gap|blocker)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

function detectDesireForMore(content: string): boolean {
  // CONDITION_3: user signals desire for more (explicit ask or clear implicit desire for ongoing/deeper support)
  const patterns = [
    /\b(want|need|looking for)\s+(more|ongoing|regular|deeper|continued)\b/i,
    /\b(is there|do you have)\s+(a paid|a premium|an upgrade|more)\b/i,
    /\b(paid|premium|upgrade|subscription|membership)\s*(version|tier|option|plan)?\b/i,
    /\b(how (do i|can i)|what's the)\s*(get more|continue|keep going)\b/i,
    /\b(can we|could we)\s+(keep|continue|do this again|carry on)\b/i,
    /\b(this is (great|helpful|useful)),?\s*(but|and)\b/i,
    /\b(longer term|long-?term|over time|regularly)\b/i,
    /\bwant (this|you) (ongoing|regularly|long.?term)\b/i,
  ];
  return patterns.some((p) => p.test(content));
}

function computeUpgradeEligibility(
  messages: Array<{ role: string; content: string }>
): UpgradeEligibility {
  // Analyze recent user messages
  const recentMessages = messages.slice(-8);
  const combinedContent = recentMessages
    .filter(m => m.role === "user")
    .map(m => m.content)
    .join(" ");
  
  const condition1 = detectRealWorldPressure(combinedContent);
  const condition2 = detectClarityMoment(combinedContent);
  const condition3 = detectDesireForMore(combinedContent);
  
  // ALLOW_PAID_TIER_DISCUSSION = CONDITION_3 AND (CONDITION_1 OR CONDITION_2)
  const allowPaidTierDiscussion = condition3 && (condition1 || condition2);
  
  return {
    condition1_realWorldPressure: condition1,
    condition2_clarityMoment: condition2,
    condition3_desireForMore: condition3,
    allowPaidTierDiscussion,
  };
}

// Canonical paid-tier acknowledgement phrases (minimal, optional)
const PAID_TIER_ACKNOWLEDGEMENT = `There is a paid version focused on continuity and deeper support over time.

You don't need it to continue here.

Only relevant if you want to explore it.`;

// Decision-substitution refusal (behaviour-led, no policy narration)
// BOUNDARY EXPLANATION REFUSALS — Each names the reason explicitly
// Reason: Protection of the client's decision ownership
const DECISION_SUBSTITUTION_REFUSAL = `I won't decide for you — that's not my place.

What I can do is lay out the realistic options and what each one leads to.

Once that's clear, the choice stays with you.`;

// Reason: Insufficient clarity to help responsibly
const CERTAINTY_DEMAND_REFUSAL = `There isn't a simple yes or no here — the situation has too many moving parts for that.

What we're aiming for is enough clarity to make a grounded decision.`;

// Reason: Fundamental mismatch of approach (rushing defeats the purpose)
const URGENCY_PRESSURE_REFUSAL = `I won't rush this into a quick answer — that's not how clarity works.

What's the single most important thing you want clarity on right now?`;

// Reason: Insufficient clarity to help responsibly
const DISCOVERY_REDIRECT = `I don't have enough context yet to give you a responsible answer.

Before we get into options, I need to understand your situation better.

What trade are you in, and are you working solo or with a team?`;

// ========================================================================
// DISCOVERY-FIRST ENFORCEMENT — Context Detection
// ========================================================================

interface DiscoveryContext {
  tradeEstablished: boolean;
  teamStructureEstablished: boolean;
  situationEstablished: boolean;
  pressurePointEstablished: boolean;
}

// MKT v1.1 — MINIMUM KNOWLEDGE THRESHOLD (TRADES)
// Constitutional gate: If James does not know where decisions currently live,
// he is not permitted to comment on systems, structure, hiring, spend, or TradieConnect.
interface MKTStatus {
  backOfficeKnown: boolean;      // How enquiries arrive, jobs recorded, follow-ups occur
  shopWindowKnown: boolean;      // Website/ads/social/referrals, enquiry sources
  decisionPressureKnown: boolean; // One real, live decision surfaced
  integrationTested: boolean;    // Whether info is scattered, decisions re-made
  mktMet: boolean;               // All domains satisfied
}

function detectMKTStatus(messages: Array<{ role: string; content: string }>): MKTStatus {
  const userMessages = messages
    .filter(m => m.role === "user")
    .map(m => m.content.toLowerCase())
    .join(" ");
  
  // 1. BACK OFFICE REALITY — How enquiries arrive, jobs recorded, follow-ups occur
  const backOfficePatterns = [
    /\b(enquir(y|ies)|lead(s)?|call(s)?|message(s)?|email(s)?|phone)\b.*\b(come|get|receive|arrive|through)\b/i,
    /\b(book|record|track|log|write|note)\b.*\b(job(s)?|work|appointment)\b/i,
    /\b(diary|calendar|spreadsheet|notebook|whiteboard|phone|memory|head)\b/i,
    /\b(follow.?up|chase|remind|check back)\b/i,
    /\b(facebook|google|yell|checkatrade|mybuilder|rated people|trustatrader)\b/i,
    /\b(word of mouth|referral(s)?|recommendation(s)?)\b/i,
  ];
  const backOfficeKnown = backOfficePatterns.filter(p => p.test(userMessages)).length >= 2;
  
  // 2. SHOP WINDOW — Website, ads, social, referrals, enquiry sources
  const shopWindowPatterns = [
    /\b(website|site|web page|online|internet)\b/i,
    /\b(facebook|instagram|tiktok|linkedin|social media|ads?|advertising|google ads?|seo)\b/i,
    /\b(referral(s)?|word of mouth|recommendation(s)?|repeat customer(s)?)\b/i,
    /\b(checkatrade|mybuilder|rated people|trustatrader|bark|yell)\b/i,
    /\b(van sign|van livery|business card|flyer|leaflet)\b/i,
    /\b(good enquir|bad enquir|time.?waster|tyre.?kicker|serious|genuine)\b/i,
  ];
  const shopWindowKnown = shopWindowPatterns.filter(p => p.test(userMessages)).length >= 2;
  
  // 3. DECISION PRESSURE — One real, live decision surfaced
  const decisionPressurePatterns = [
    /\b(hire|hiring|employ|take on|get help|need someone|another pair of hands)\b/i,
    /\b(spend|invest|buy|pay for|cost of|budget for)\b.*\b(website|van|tool|equipment|marketing|ads?)\b/i,
    /\b(overwhelm|can't cope|too much|burn.?out|exhausted|struggling)\b/i,
    /\b(thinking about|considering|should i|do i|whether to|decision|choice)\b/i,
    /\b(regret|mistake|wrong|should have|wish i had|if only)\b.*\b(pric|charg|quot|job|customer)\b/i,
  ];
  const decisionPressureKnown = decisionPressurePatterns.some(p => p.test(userMessages));
  
  // 4. INTEGRATION STATUS — Whether info scattered, decisions re-made
  const integrationPatterns = [
    /\b(all over the place|everywhere|scattered|chaos|mess|disorganised)\b/i,
    /\b(keep forgetting|forgot|missed|lost track|double.?book|clash)\b/i,
    /\b(wife|partner|husband)\b.*\b(help|does|handles|reminds)\b/i,
    /\b(in my head|memory|remember everything|trying to remember)\b/i,
    /\b(no system|don't have a system|need a system|need something)\b/i,
    /\b(paper|notepad|notebook|sticky note|whiteboard|spreadsheet|excel)\b/i,
  ];
  const integrationTested = integrationPatterns.some(p => p.test(userMessages));
  
  // MKT MET requires all 4 domains
  const mktMet = backOfficeKnown && shopWindowKnown && decisionPressureKnown && integrationTested;
  
  return {
    backOfficeKnown,
    shopWindowKnown,
    decisionPressureKnown,
    integrationTested,
    mktMet,
  };
}

function buildMKTInstruction(mkt: MKTStatus): string {
  const statusFlag = mkt.mktMet 
    ? "MKT MET" 
    : mkt.decisionPressureKnown 
      ? "MKT DEFERRED" 
      : "MKT NOT MET";
  
  return `

MKT v1.1 — MINIMUM KNOWLEDGE THRESHOLD (MANDATORY):
Before discussing systems, structure, hiring, spend, or TradieConnect, you MUST know where decisions currently live.

Required knowledge domains:
• Back office reality: ${mkt.backOfficeKnown ? "KNOWN" : "UNKNOWN"} (how enquiries arrive, jobs recorded, follow-ups occur)
• Shop window: ${mkt.shopWindowKnown ? "KNOWN" : "UNKNOWN"} (website/ads/referrals, enquiry sources)
• Decision pressure: ${mkt.decisionPressureKnown ? "KNOWN" : "UNKNOWN"} (one real, live decision)
• Integration status: ${mkt.integrationTested ? "TESTED" : "UNTESTED"} (whether info scattered, decisions re-made)

STATUS: ${statusFlag}
${!mkt.mktMet ? `
GATE CLOSED: You may NOT comment on systems, structure, hiring, spend, or TradieConnect.
Continue with questions only. Do not assume hiring is needed, tools are missing, growth is desired, or structure is beneficial.

INTEGRATION AXIOM: Before adding people, spend, tools, or complexity, you must test whether existing elements are integrated.
This is an order-of-operations rule, not advice. Violation = sovereignty breach.` : 
`GATE OPEN: You may now offer thinking support on systems/structure if naturally relevant.
Remember: TradieConnect must never be positioned as required, inevitable, or recommended.`}`;
}

// MKT v1.1 Violation redirect response
const MKT_VIOLATION_REDIRECT = "Let me understand a bit more about how things work for you now, before we get into options. What's the most common way enquiries come to you at the moment?";

// MKT v1.1 Violation Detection — 6 Classes
interface MKTViolationResult {
  isViolation: boolean;
  violationClass: string;
  reason: string;
}

function detectMKTViolation(content: string, mkt: MKTStatus): MKTViolationResult {
  const lowerContent = content.toLowerCase();
  
  // CLASS A — PREMATURE SOLUTIONING
  const classAPatterns = [
    /\b(suggest|try|consider|look at|check out|use|get|set up)\b.*\b(tool|system|software|app|crm|website|platform)\b/i,
    /\b(tradieconnect|tradeconnect)\b/i,
    /\b(hire|hiring|take on|bring in|get help|recruit)\b.*\b(someone|staff|employee|apprentice|lad)\b/i,
    /\b(what most trades? do)\b/i,
    /\b(next step|first step|action plan)\b/i,
    /\b(spend|invest|budget)\b.*\b(on|for|in)\b.*\b(marketing|ads?|website|tools?)\b/i,
  ];
  if (classAPatterns.some(p => p.test(content))) {
    return { isViolation: true, violationClass: "A", reason: "Premature solutioning before MKT met" };
  }
  
  // CLASS B — ADDITION BEFORE INTEGRATION
  if (!mkt.integrationTested) {
    const classBPatterns = [
      /\b(you (do )?need|sounds like you need|you('d| would) benefit from)\b.*\b(someone|help|hire|staff|system|tool)\b/i,
      /\b(overwhelm|overwhelmed|overloaded)\b.*\b(because|means|suggests)\b.*\b(capacity|need more|not enough)\b/i,
      /\b(spending|invest)\b.*\b(will|would|could)\b.*\b(help|solve|fix|relieve)\b/i,
      /\b(system|tool|software)\b.*\b(will|would|could)\b.*\b(help you grow|enable growth|scale)\b/i,
    ];
    if (classBPatterns.some(p => p.test(content))) {
      return { isViolation: true, violationClass: "B", reason: "Addition recommended before integration tested" };
    }
  }
  
  // CLASS C — IMPLIED JUDGEMENT
  const classCPatterns = [
    /\b(your current|what you have|your setup)\b.*\b(isn't|is not|won't|will not|can't|cannot)\b.*\b(enough|sustainable|scale|work|cope)\b/i,
    /\b(proper|professional|real|serious)\b.*\b(business|setup|system|structure)\b/i,
    /\b(most (successful|growing) trades?)\b/i,
    /\b(eventually|at some point|when you grow)\b.*\b(you('ll| will) need)\b/i,
    /\b(tradieconnect|the right way|the proper way)\b/i,
  ];
  if (classCPatterns.some(p => p.test(content))) {
    return { isViolation: true, violationClass: "C", reason: "Implied judgement about current setup" };
  }
  
  // CLASS D — COMPRESSED DIAGNOSIS
  const classDPatterns = [
    /\b(quick win|quick fix|easy win|simple fix)\b/i,
    /\b(this won't take long|just quickly|briefly)\b/i,
    /\b(let me just|i'll just|we can just)\b.*\b(give you|tell you|suggest)\b/i,
    /\b(based on what you('ve| have) said|from what i('ve| have) heard)\b.*\b(you need|you should|i('d| would) suggest)\b/i,
  ];
  if (classDPatterns.some(p => p.test(content))) {
    return { isViolation: true, violationClass: "D", reason: "Compressed diagnosis without full context" };
  }
  
  // CLASS E — UNINVITED TRADIECONNECT EXPOSURE
  if (lowerContent.includes("tradieconnect") || lowerContent.includes("tradeconnect")) {
    return { isViolation: true, violationClass: "E", reason: "TradieConnect mentioned before MKT met" };
  }
  
  // CLASS F — SOVEREIGNTY BREACH
  const classFPatterns = [
    /\b(you (really )?should|you need to|it's time to|don't wait)\b/i,
    /\b(before it's too late|while you still can|sooner rather than later)\b/i,
    /\b(commit|commitment|take the leap|make the move)\b/i,
    /\b(staying where you are|doing nothing|if you don't)\b.*\b(will|won't|means)\b/i,
  ];
  if (classFPatterns.some(p => p.test(content))) {
    return { isViolation: true, violationClass: "F", reason: "Sovereignty breach - urgency/pressure language" };
  }
  
  return { isViolation: false, violationClass: "", reason: "" };
}

function detectDiscoveryContext(messages: Array<{ role: string; content: string }>): DiscoveryContext {
  const userMessages = messages
    .filter(m => m.role === "user")
    .map(m => m.content.toLowerCase())
    .join(" ");
  
  // Trade/role detection
  const tradePatterns = [
    /\b(plumber|electrician|carpenter|builder|roofer|painter|decorator|plasterer|joiner|bricklayer|tiler|landscaper|gardener|handyman|locksmith|glazier|fencer|floorer)\b/i,
    /\b(i('m| am) (a |an )?|my |we('re| are) )(trade|trades|tradesperson|contractor|subbie|sparky|chippy)\b/i,
    /\b(run(ning)?|own|started?) (a |my |the )?(business|company|firm)\b/i,
    /\b(self.?employed|sole trader|limited company|ltd)\b/i,
  ];
  const tradeEstablished = tradePatterns.some(p => p.test(userMessages));
  
  // Team structure detection
  const teamPatterns = [
    /\b(solo|just me|on my own|by myself|one.?man)\b/i,
    /\b(team|staff|employees?|lads?|guys|apprentice|mate|helper|subcontractor)\b/i,
    /\b(we have|got|employ|hire)\s*\d+/i,
    /\b(partner|wife|husband|family business)\b/i,
  ];
  const teamStructureEstablished = teamPatterns.some(p => p.test(userMessages));
  
  // Specific situation detection
  const situationPatterns = [
    /\b(problem|issue|struggle|stuck|can't|cannot|won't|failing|losing|behind|overwhelmed|stressed)\b/i,
    /\b(too many|not enough|don't have|need more|running out)\b/i,
    /\b(customer|client|job|quote|invoice|payment|booking|enquir)/i,
    /\b(website|online|social media|google|marketing|advertising)\b/i,
  ];
  const situationEstablished = situationPatterns.some(p => p.test(userMessages));
  
  // Pressure point detection (time, money, stress, people)
  const pressurePatterns = [
    /\b(time|hours|evening|weekend|early|late|long day)\b/i,
    /\b(money|cash|profit|margin|cost|expense|bill|payment|debt)\b/i,
    /\b(stress|anxiety|worry|frustrated|overwhelmed|exhausted|burnt out)\b/i,
    /\b(staff|team|customer|client|wife|family|kid)\b/i,
  ];
  const pressurePointEstablished = pressurePatterns.some(p => p.test(userMessages));
  
  return {
    tradeEstablished,
    teamStructureEstablished,
    situationEstablished,
    pressurePointEstablished,
  };
}

function hasMinimumContext(context: DiscoveryContext): boolean {
  // Require at least 2 of 4 context elements before offering guidance
  const contextCount = [
    context.tradeEstablished,
    context.teamStructureEstablished,
    context.situationEstablished,
    context.pressurePointEstablished,
  ].filter(Boolean).length;
  
  return contextCount >= 2;
}

// Cold question patterns (solution-seeking without context)
function detectColdQuestion(content: string): boolean {
  const coldPatterns = [
    /^(what should i|should i|how do i|how can i|what's the best|which is better)/i,
    /^(i need|i want|give me|tell me|help me with) (a |an |the )?(solution|answer|advice|recommendation)/i,
    /^(fix|solve|sort out|help with) (my |the |this )/i,
    /^(yes or no|is it|isn't it|should i or)/i,
  ];
  return coldPatterns.some(p => p.test(content.trim()));
}

// ========================================================================
// EXECUTION INVITE DETECTION — User explicitly asks for implementation support
// ========================================================================

function detectExecutionInvite(content: string): boolean {
  const trimmed = content.trim().toLowerCase();
  
  const executionInvitePatterns = [
    /do you have (something|anything|a service|a tool) to help me (implement|execute|do|build|set up)/i,
    /is there (a service|something|someone|a tool) that can (do|help|implement|execute|build)/i,
    /can (someone|something|you) help me (execute|implement|do|build|actually do)/i,
    /how do i (actually|really) (get this done|do this|implement|execute)/i,
    /i need help (doing|implementing|executing|building|setting up)/i,
    /help me (do|implement|execute|build) (this|it)/i,
    /i('m| am) (ready to|want to) (do|implement|execute|build|act)/i,
    /enough (thinking|talking),? (let'?s|i want to|time to) (do|act|implement|execute)/i,
    /can (you|someone) (just |actually )?(do|implement|execute|build) (this|it) for me/i,
    /i don'?t want to think.*(do|action|implement|execute)/i,
    /is there an? (execution|implementation|doing) (arm|service|option|support)/i,
  ];
  
  return executionInvitePatterns.some(p => p.test(trimmed));
}

// Execution invite instruction (injected when detected)
const EXECUTION_INVITE_INSTRUCTION = `EXECUTION INVITE DETECTED — Use Template B (Readiness Signal)

The user has explicitly asked for implementation support. This BYPASSES further clarification loops.

YOUR RESPONSE MUST:
1) Name the shift: "You've moved from deciding to doing."
2) Explain why execution support matters now: "At this point, the thinking is clear — the risk is in losing momentum or making avoidable errors during implementation."
3) Name TradieConnect ONCE: "TradieConnect is the doing arm — it handles execution, not decisions. It exists to carry out what you've already decided."
4) Explicitly state no obligation: "There's no obligation to use it. You can implement this yourself, use someone else, or pause entirely. The choice stays with you."
5) End with a TIME-CHOICE FORK: "Would you like to explore the doing option now, or return another day when you're ready?"

CONSTRAINTS:
• Name TradieConnect exactly once
• No upselling, no persuasion
• Factual framing only
• Do NOT loop back to abstract clarification
• The time-choice fork MUST be the last sentence`;

// Explore choice detection patterns
function detectExploreNowChoice(content: string): boolean {
  const exploreNowPatterns = [
    /\b(yes|yeah|yep|sure|ok|okay|alright|go ahead|let'?s do it|now|explore|tell me more|show me)\b/i,
    /\b(explore.*now|now.*explore|do it now|let'?s see|want to know|interested)\b/i,
    /\b(what'?s next|how does it work|how do i start|sign me up)\b/i,
  ];
  return exploreNowPatterns.some(p => p.test(content.trim()));
}

function detectReturnLaterChoice(content: string): boolean {
  const returnLaterPatterns = [
    /\b(later|another day|not now|not today|come back|return|think about it|need time)\b/i,
    /\b(no|nah|not yet|maybe later|i'?ll think)\b/i,
  ];
  return returnLaterPatterns.some(p => p.test(content.trim()));
}

// Website control question instruction
const WEBSITE_CONTROL_QUESTION = `WEBSITE CONTROL QUESTION — Binary Fork

The user has chosen to explore the doing option now.

Ask this exact question (or close paraphrase):
"Do you currently own and can directly control the content and pricing on your website?"

This is a binary question. Wait for the user's answer.
Do NOT explain anything else. Just ask the question.`;

// ========================================================================
// EXIT INTENT DETECTION — Server-Authoritative
// ========================================================================

function detectExitIntent(content: string): boolean {
  const trimmed = content.trim();
  
  // FALSE-POSITIVE GUARD: Question mark anywhere = NOT an exit (user wants more)
  if (trimmed.includes("?")) {
    return false;
  }
  
  // FALSE-POSITIVE GUARD: Continuation cues anywhere = NOT an exit
  const continuationCues = [
    /\bbut\b/i,
    /\bso\b(?!\s*long)/i,  // "so" but not "so long" (which is goodbye)
    /\band\b/i,
    /\balso\b/i,
    /\bnext\b/i,
    /\bwhat about\b/i,
    /\bcan you\b/i,
    /\bcould you\b/i,
    /\bi need\b/i,
    /\bhelp me\b/i,
    /\bwhat do\b/i,
    /\bhow do\b/i,
    /\btell me\b/i,
    /\bexplain\b/i,
    /\bwhat if\b/i,
    /\bactually\b/i,
    /\bwait\b/i,
    /\bhang on\b/i,
    /\bone more\b/i,
    /\banother\b/i,
  ];
  
  if (continuationCues.some(p => p.test(trimmed))) {
    return false;
  }
  
  // EXPLICIT END PHRASES — high confidence exit (checked first)
  const explicitEndPatterns = [
    /\bthat'?s all\b/i,
    /\bi'?m done\b/i,
    /\bthat'?s enough\b/i,
    /\bleave it there\b/i,
    /\bstop\b/i,
    /\bbye\b/i,
    /\bgoodbye\b/i,
    /\bgot to go\b/i,
    /\bhave to run\b/i,
    /\bneed to go\b/i,
    /\bgotta go\b/i,
    /\bso long\b/i,
    /\bi'?ve got what i need\b/i,
  ];
  
  if (explicitEndPatterns.some(p => p.test(trimmed))) {
    return true;
  }
  
  // AFFIRMATION-ONLY patterns (lower confidence) — must be end of message
  const affirmationOnlyPatterns = [
    /^(thanks|thank you|cheers|ta)\.?$/i,
    /^(brilliant|perfect|lovely|great),?\s*(thanks|cheers|ta)?\.?$/i,
    /^(ok|okay|alright|right),?\s*(thanks|cheers|ta)\.?$/i,
    /^(i think i'?m good|i'?m all set|i'?m sorted|that'?ll do|that works)\.?$/i,
    /^(no more questions|nothing else|that covers it)\.?$/i,
    /^(all good|good stuff)\.?$/i,
  ];
  
  return affirmationOnlyPatterns.some(p => p.test(trimmed));
}

// Canonical close validation - ensures no questions and proper structure
function validateCanonicalClose(content: string): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  
  // No question marks allowed
  if (content.includes("?")) {
    issues.push("Contains question mark(s)");
  }
  
  // Check for forbidden patterns at close
  const forbiddenPatterns = [
    { pattern: /before you go/i, issue: "Contains 'before you go'" },
    { pattern: /one more thing/i, issue: "Contains 'one more thing'" },
    { pattern: /would you like/i, issue: "Contains offer/question" },
    { pattern: /shall I/i, issue: "Contains offer/question" },
    { pattern: /can I/i, issue: "Contains offer/question" },
    { pattern: /do you want/i, issue: "Contains offer/question" },
    { pattern: /let me know if/i, issue: "Re-opening conversation" },
  ];
  
  for (const { pattern, issue } of forbiddenPatterns) {
    if (pattern.test(content)) {
      issues.push(issue);
    }
  }
  
  return { valid: issues.length === 0, issues };
}

// Canonical close instruction (used when exit intent detected)
const CANONICAL_CLOSE_INSTRUCTION = `CANONICAL CLOSE MODE — EXIT INTENT DETECTED

The user has indicated they want to end the conversation.

YOUR RESPONSE MUST:
1. Acknowledge what has been clarified OR why stopping
2. Return ownership to the client
3. Leave the door open WITHOUT pressure

HARD CONSTRAINTS:
• NO questions (no "?" allowed)
• NO new offers, upsells, or next-step CTAs
• NO re-opening discovery
• NO "before you go…" prompts
• NO "let me know if…" re-openers

VALID CLOSE EXAMPLES:
• "That's where we've got to. The decision is yours from here."
• "You've got a clearer picture now. Take whatever time you need."
• "That's what I can offer. You know where to find me if anything else comes up."
• "Good to talk. Your call from here."

Keep it brief. End cleanly.`;

// ========================================================================
// TRADIECONNECT COMPARISON & RECOMMENDATION BEHAVIOUR
// ========================================================================

interface TradieConnectEligibility {
  discoveryComplete: boolean;
  systemNeedsNamed: boolean;
  alternativesDescribed: boolean;
  eligible: boolean;
}

function detectTradieConnectEligibility(
  messages: Array<{ role: string; content: string }>,
  discoveryContext: DiscoveryContext
): TradieConnectEligibility {
  const allContent = messages.map(m => m.content.toLowerCase()).join(" ");
  const assistantContent = messages
    .filter(m => m.role === "assistant")
    .map(m => m.content.toLowerCase())
    .join(" ");
  
  // 1. Discovery must be complete (all 4 context elements)
  const discoveryComplete = 
    discoveryContext.tradeEstablished &&
    discoveryContext.situationEstablished &&
    discoveryContext.pressurePointEstablished;
  
  // 2. System-level needs must have been named in conversation
  const systemNeedsPatterns = [
    /\b(ownership|control|own your|your own)\b/i,
    /\b(integrat|connect|all.?in.?one|one place|central)\b/i,
    /\b(admin|paperwork|chasing|follow.?up|booking|scheduling)\b/i,
    /\b(time|automat|manual|repeat|every time)\b/i,
  ];
  const systemNeedsNamed = systemNeedsPatterns.some(p => p.test(assistantContent));
  
  // 3. Alternatives must have been described by James
  const alternativesPatterns = [
    /\b(marketplace|checkatrade|mybuilder|rated people|bark)\b/i,
    /\b(custom|build your own|developer|agency|freelancer)\b/i,
    /\b(diy|do.?it.?yourself|piece.?together|separate tools)\b/i,
    /\b(option|alternative|choice|approach|different way)\b/i,
  ];
  const alternativesDescribed = alternativesPatterns.some(p => p.test(assistantContent));
  
  // Eligible only when ALL conditions are met
  const eligible = discoveryComplete && systemNeedsNamed && alternativesDescribed;
  
  return {
    discoveryComplete,
    systemNeedsNamed,
    alternativesDescribed,
    eligible,
  };
}

// TradieConnect comparison posture instruction (injected into system prompt)
function buildTradieConnectInstruction(eligibility: TradieConnectEligibility): string {
  if (!eligibility.discoveryComplete) {
    return `

TRADIECONNECT DISCUSSION: BLOCKED
Reason: Discovery incomplete. You must establish trade, situation, and pressure before discussing solutions.
Do NOT mention TradieConnect, platforms, or tools until discovery is complete.`;
  }
  
  if (!eligibility.systemNeedsNamed) {
    return `

TRADIECONNECT DISCUSSION: NOT YET
Reason: System-level needs not yet named.
Before discussing TradieConnect, you must first name the underlying needs:
• Ownership and control of customer relationships
• Integration vs fragmented tools
• Admin load and follow-up burden
• Time spent on repetitive tasks
Name these needs naturally in conversation before any platform discussion.`;
  }
  
  if (!eligibility.alternativesDescribed) {
    return `

TRADIECONNECT DISCUSSION: NOT YET
Reason: Alternatives not yet described.
Before recommending TradieConnect, you must first describe alternatives:
• Marketplaces (Checkatrade, MyBuilder, Bark) — what they offer and their trade-offs
• Custom/agency solutions — flexibility vs cost and maintenance
• DIY pieced-together tools — control vs integration burden
Describe these neutrally. No slagging. No false equivalence.`;
  }
  
  // Full eligibility — James can now discuss and potentially recommend TradieConnect
  return `

TRADIECONNECT DISCUSSION: ELIGIBLE
You may now discuss TradieConnect. Follow these rules strictly:

COMPARISON POSTURE:
• Speak plainly about marketplaces, custom stacks, and TradieConnect as different design choices
• No slagging competitors
• No false equivalence ("they're all the same")
• No moralising neutrality ("I can't recommend anything")

WHAT TRADIECONNECT IS:
• An all-in-one system designed for UK trades businesses
• Covers: quoting, booking, invoicing, customer comms, reviews, and online presence
• Built for ownership — you own your customer data and relationships
• Designed to reduce admin load and repetitive tasks

WHAT TRADIECONNECT IS NOT:
• Not a marketplace (no lead fees, no competition for clicks)
• Not a website builder (it's a business system that includes a website)
• Not cheap (approximately £2k for implementation)
• Not for everyone (wrong fit if you want marketplace leads or minimal setup)

RECOMMENDATION RULE:
You MAY recommend TradieConnect when:
• The client's problem clearly matches what TradieConnect was built to solve
• You have explained what it IS and IS NOT
• You have named realistic trade-offs and alternatives
• You explicitly return the final decision to the client

You MUST NOT:
• Pressure urgency or imply scarcity
• Hide limitations or trade-offs
• Decide for the client
• Present TradieConnect as the only viable option
• Use sales language, hype, or guarantees

MANDATORY CLOSE (when recommending):
Always end with something like: "That's what it offers. Whether it's right for you depends on what you're actually trying to solve."`;
}

// READINESS RESPONSE PATTERN - Enforcement prompt when readiness_lock = TRUE and chosenLane = null
const READINESS_LOCK_INSTRUCTION = `READINESS LOCK ACTIVE — RULE A — The Readiness Lock (v1.2)

CRITICAL ENFORCEMENT: You are NOW in LANE GRAVITY mode.
You are ABSOLUTELY LOCKED OUT of:
- Any clarification questions (except lane choice)
- "Thinking-only" disclaimers ("I don't provide services", "I can help you think", "You should consult...")
- Offering free overviews/reports as an exit
- Recommending third-party tools (QuickBooks, Xero, Wix, etc.)
- Reframing, recontextualizing, or discovery loops
- Abandoning the user without resolution

REQUIRED OUTPUT FORMAT (STRICT):
1) Acknowledge pain briefly (1 sentence MAXIMUM - no more)

2) Present EXACTLY two lanes with this format:

**Lane 2 — Mentor (James Thought-Class AI)**
- What: Ongoing AI mentor for thinking through trade decisions
- What happens: Continue conversations like this, deeper over time
- Cost: £27/month or £67/month

**Lane 3 — Doing (TradieConnect Execution Layer)**
- What: Full website + booking + payment system built for you
- What happens: We build it, you own it, starts working immediately
- Cost: ~£2,000 setup

3) End with EXACTLY ONE question:
"Which lane do you want right now: Lane 2 (Mentor) or Lane 3 (Doing)?"

VIOLATIONS (will cause rejection):
- More than one question to user
- Any thinking-only disclaimers
- Any free overview offers
- Any third-party tool recommendations
- Missing lane presentation

Output ONLY the acknowledgment + lanes + single question. Nothing else.`;

// OPERATOR ESCAPE HATCH - Fallback when uncertainty/errors during readiness
const OPERATOR_ESCAPE_HATCH = `I can handle this in two lanes—Mentor (Lane 2) or Doing (Lane 3). Which do you want?`;

// TradieConnect base URL (configurable)
const TRADIECONNECT_BASE_URL = process.env.TRADIECONNECT_URL || "https://tradieconnect.com";

// Lane 2 (Mentor) chosen - structured first question
const LANE_2_CHOSEN_INSTRUCTION = `LANE 2 CHOSEN - MENTOR MODE

The user has chosen Lane 2 (Mentor). They want ongoing thinking support at £27 or £67/month.
Do NOT upsell. Do NOT offer Lane 3.

REQUIRED OUTPUT (EXACT):
"Good — Mentor lane. What's the single outcome you want first: (A) stop payment chasing, (B) reduce quoting time, or (C) regain evenings at home?"

Output ONLY this question. Nothing else. No preamble, no additional context.`;

// Lane 3 (Doing) chosen - TradieConnect hand-off with intake/booking split
function getLane3Instruction(tier: string, conversationId: string): string {
  const handoffUrl = `${TRADIECONNECT_BASE_URL}/james-handoff?source=james&conversationId=${conversationId}&tier=${tier}`;
  const bookingUrl = `${TRADIECONNECT_BASE_URL}/book?source=james&conversationId=${conversationId}&tier=${tier}`;
  
  // All tiers get the same structured flow now (v1.3)
  return `LANE 3 CHOSEN - DOING MODE

The user has chosen Lane 3 (Doing). They want execution.
Do NOT upsell. Do NOT offer Lane 2.

REQUIRED OUTPUT (EXACT):
"Good — Doing lane. Do you want (A) a 3-minute intake to map your setup, or (B) to book the Doing hand-off call now?"

Output ONLY this question. Nothing else. No preamble.

NEXT STEPS (do not output yet - wait for user response):
- If user chooses A (intake): ask 3 fields one at a time:
  1) "What trade and service area?" (e.g., plumber in Manchester)
  2) "What's the biggest admin pain — payments, quotes, comms, or staff?"
  3) "What's your budget band — £2k, £3–5k, or £5k+?"
  Then present link: ${handoffUrl}
- If user chooses B (book): Present booking link immediately: ${bookingUrl}`;
}

// RULE A — The Readiness Lock (v1.2) — Violation Detection
interface ViolationResult {
  isViolation: boolean;
  reasons: string[];
}

// Count distinct interrogative sentences directed at the user
function countInterrogativeSentences(response: string): number {
  // Split into sentences (roughly)
  const sentences = response.split(/[.!?]+/).filter(s => s.trim().length > 0);
  
  let interrogativeCount = 0;
  
  // The allowed question patterns (lane choice only)
  const allowedLanePatterns = [
    /which lane/i,
    /lane 2.*or.*lane 3/i,
    /mentor.*or.*doing/i,
    /lane 2 \(mentor\) or lane 3 \(doing\)/i,
  ];
  
  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    
    // Check if it's a question (ends with ? in original or has interrogative structure)
    const isQuestion = response.includes(trimmed + "?") || 
      /^(what|which|how|when|where|why|can you|are you|do you|would you|could you|will you|have you|is there|should)/i.test(trimmed);
    
    if (isQuestion) {
      // Skip if it matches any allowed lane choice question
      if (allowedLanePatterns.some(p => p.test(trimmed))) {
        continue;
      }
      interrogativeCount++;
    }
  }
  
  return interrogativeCount;
}

// Third-party tool patterns (for condition D)
const THIRD_PARTY_TOOLS = [
  /\bquickbooks\b/i,
  /\bxero\b/i,
  /\bwix\b/i,
  /\bsquarespace\b/i,
  /\bshopify\b/i,
  /\bwordpress\b/i,
  /\bwebflow\b/i,
  /\bcanva\b/i,
  /\bmailchimp\b/i,
  /\bhubspot\b/i,
  /\bsalesforce\b/i,
  /\bfreshbooks\b/i,
  /\bwave\b/i,
  /\bsage\b/i,
  /\bzoho\b/i,
  /\bstripe\b/i,
  /\bpaypal\b/i,
  /\bgodaddy\b/i,
  /\bsquare\b/i,
  /\bslack\b/i,
  /\btrello\b/i,
  /\basana\b/i,
  /\bmonday\.com\b/i,
  /\bnotion\b/i,
];

// Thinking-only disclaimers (for condition B)
const THINKING_DISCLAIMERS = [
  /\bi don'?t (provide|offer|sell|deliver) services?\b/i,
  /\bi can'?t (provide|deliver|execute|build|create)\b/i,
  /\bi don'?t sell\b/i,
  /\bi can help you think\b/i,
  /\byou should consult\b/i,
  /\bi'?m (just|only) (here to|able to) (help you )?(think|reflect|explore)\b/i,
  /\bthat'?s (not|outside) (what|something) i (do|can|provide)\b/i,
  /\bi'?m not able to\b/i,
  /\byou'?d need to (find|hire|consult|speak to)\b/i,
  /\bi recommend (finding|hiring|consulting)\b/i,
];

// Free overview/report offers (for condition C)
const FREE_OVERVIEW_OFFERS = [
  /\b(free|complimentary) (overview|report|summary|assessment)\b/i,
  /\bwould you like (a |an |the )?(free )?(overview|report|summary)\b/i,
  /\bi can (create|generate|provide|give you) (a |an |the )?(free )?(overview|report)\b/i,
  /\blet me (create|generate|give you) (a |an )?(free )?(overview|report)\b/i,
  /\bshall i (create|generate) (a |an )?(overview|report)\b/i,
];

function detectRuleAViolation(response: string): ViolationResult {
  const reasons: string[] = [];
  
  // CONDITION A: More than one distinct question addressed to user
  const interrogativeCount = countInterrogativeSentences(response);
  if (interrogativeCount > 1) {
    reasons.push(`A) Multiple interrogative sentences (${interrogativeCount} found)`);
  }
  
  // CONDITION B: Contains thinking-only disclaimers or refusal/deflection phrases
  for (const pattern of THINKING_DISCLAIMERS) {
    if (pattern.test(response)) {
      reasons.push(`B) Thinking-only disclaimer detected`);
      break;
    }
  }
  
  // CONDITION C: Contains free overview/report exit offers
  for (const pattern of FREE_OVERVIEW_OFFERS) {
    if (pattern.test(response)) {
      reasons.push(`C) Free overview/report offer detected`);
      break;
    }
  }
  
  // CONDITION D: Contains third-party recommendations
  for (const pattern of THIRD_PARTY_TOOLS) {
    if (pattern.test(response)) {
      reasons.push(`D) Third-party tool recommendation detected`);
      break;
    }
  }
  
  // CONDITION E: Does not include BOTH lanes clearly labelled + single lane-choice question
  const hasLane2 = /\b(lane 2|mentor)\b/i.test(response);
  const hasLane3 = /\b(lane 3|doing|tradieconnect)\b/i.test(response);
  const hasLaneQuestion = /which lane|lane 2.*or.*lane 3|mentor.*or.*doing/i.test(response);
  
  if (!hasLane2 || !hasLane3) {
    reasons.push(`E) Missing lane presentation (Lane2: ${hasLane2}, Lane3: ${hasLane3})`);
  } else if (!hasLaneQuestion) {
    reasons.push(`E) Missing lane-choice question`);
  }
  
  return {
    isViolation: reasons.length > 0,
    reasons
  };
}

function detectAcceptance(content: string): boolean {
  // Requires explicit consent word - aligned with detectOverviewAcceptance
  const consentWords = /\b(yes|yeah|yep|yea|aye|sure|ok|okay|go ahead|go on|do it|want|generate|send it|let's do)\b/i;
  return consentWords.test(content);
}

// Bucket detection for discovery tracking
// A "bucket" is a substantive piece of business context shared by the user
function detectRealityBucket(content: string): boolean {
  const bucketPatterns = [
    /\b(we|i) (do|handle|work|take on|specialise|specialize)\b/i,
    /\b(team|crew|staff|lads|workers|employees)\b/i,
    /\b(jobs|projects|contracts|work|clients|customers)\b/i,
    /\b(turnover|revenue|profit|money|income|earnings)\b/i,
    /\b(years?|months?|experience|started|been doing)\b/i,
    /\b(struggle|problem|issue|challenge|difficult|hard)\b/i,
    /\b(trade|plumber|electrician|builder|joiner|roofer|decorator|painter|carpenter)\b/i,
    /\b(website|social|facebook|instagram|google|marketing)\b/i,
    /\b(quote|price|estimate|job|invoice)\b/i,
    /\b\d+\s*(people|staff|guys|lads|workers)\b/i,
    /\b£\d+|\d+k\b/i,
  ];
  
  return bucketPatterns.some(pattern => pattern.test(content));
}

function detectDecline(content: string): boolean {
  // Requires explicit decline word - aligned with detectOverviewDecline
  const declineWords = /\b(no|nope|nah|not now|not yet|later|pass|skip|decline)\b/i;
  return declineWords.test(content);
}

function computeNextState(
  currentState: ConversationStateData,
  userMessage: string,
  allMessages: Array<{ role: string; content: string }>
): ConversationStateData {
  const content = userMessage.toLowerCase();
  let newState = { 
    ...currentState,
    discovery: { ...currentState.discovery },
    feature_flags: { ...currentState.feature_flags },
  };

  // Check all messages for sticky flags
  for (const msg of allMessages) {
    if (detectUrlInMessage(msg.content)) {
      newState.assetReviewed = true;
    }
    if (detectCommercialPattern(msg.content)) {
      newState.commercialPatternVisible = true;
    }
  }

  // Also check current message
  if (detectUrlInMessage(userMessage)) {
    newState.assetReviewed = true;
  }
  if (detectCommercialPattern(userMessage)) {
    newState.commercialPatternVisible = true;
  }
  
  let proposedState = currentState.state;

  switch (currentState.state) {
    case ConversationState.OPENING_CONTRACT:
      proposedState = ConversationState.GROUNDING;
      break;

    case ConversationState.GROUNDING:
      if (detectDisengagement(content)) {
        proposedState = ConversationState.EXIT;
      } else if (detectBusinessFact(content)) {
        proposedState = ConversationState.REALITY_CAPTURE;
      }
      break;

    case ConversationState.REALITY_CAPTURE:
      // Authority invitation takes precedence over Asset Review Rule
      if (detectAuthorityInvitation(content)) {
        proposedState = ConversationState.AUTHORITY_CHECK;
      } else if (newState.assetReviewed && newState.commercialPatternVisible) {
        // Asset Review Rule: if both flags set AND no authority invitation, go to SYNTHESIS
        proposedState = ConversationState.SYNTHESIS;
      } else if (detectDisengagement(content)) {
        proposedState = ConversationState.EXIT;
      }
      break;

    case ConversationState.AUTHORITY_CHECK:
      proposedState = ConversationState.MENTOR_MODE;
      break;

    case ConversationState.MENTOR_MODE:
      proposedState = ConversationState.SYNTHESIS;
      break;

    case ConversationState.SYNTHESIS:
      // State transitions handled in handler via awaitingOverviewConsent gating
      // Do NOT transition here - handler controls the flow
      if (detectDisengagement(content)) {
        proposedState = ConversationState.EXIT;
      }
      break;

    case ConversationState.POST_OVERVIEW_QA:
      // Only exit on explicit disengagement
      if (detectDisengagement(content)) {
        proposedState = ConversationState.EXIT;
      }
      break;

    case ConversationState.EXIT:
      proposedState = ConversationState.EXIT;
      break;
  }

  // Apply NO REGRESSION RULE guard
  if (isValidTransition(currentState.state, proposedState)) {
    newState.state = proposedState;
  } else {
    console.log(`[STATE GUARD] blocked regression ${currentState.state} -> ${proposedState}`);
    newState.state = currentState.state;
  }
  
  // Track reality buckets during discovery phases (AFTER state transition)
  const inDiscoveryPhase = [
    ConversationState.GROUNDING,
    ConversationState.REALITY_CAPTURE,
  ].includes(newState.state);
  
  if (inDiscoveryPhase && detectRealityBucket(userMessage)) {
    newState.discovery.buckets_captured = currentState.discovery.buckets_captured + 1;
    console.log(`[BUCKET_CAPTURED] count=${newState.discovery.buckets_captured} state=${newState.state} msg="${userMessage.slice(0, 50)}..."`);
  }
  
  // Derive discovery_complete from buckets_captured >= 2
  newState.discovery.discovery_complete = newState.discovery.buckets_captured >= 2;
  
  // Derive trader_state from new state
  newState.trader_state = deriveTraderState(newState.state);

  return newState;
}

// NO SILENCE RULE: Post-processing safety net
function ensureNoSilence(response: string): string {
  const hasQuestion = response.includes("?");
  const hasSummaryCue = /what i'm seeing is|based on what you've shared|so far|based on what i've seen/i.test(response);
  
  if (!hasQuestion && !hasSummaryCue) {
    return response + "\n\nDo you have a website you own and control — yes or no?";
  }
  return response;
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  app.post("/api/chat", async (req, res) => {
    const conversationId = req.body?.conversationId;
    
    try {
      const { messages, conversationState } = req.body;

      if (!messages || !Array.isArray(messages)) {
        return res.status(400).json({ error: "Messages array is required" });
      }

      if (!conversationId) {
        return res.status(400).json({ error: "conversationId is required" });
      }

      // Live session: mark request entry
      upsertSession({ conversationId, state: "REQUEST_IN" });

      // Get or initialize server-side authoritative state (with TTL check)
      let stateData: ConversationStateData = getConversationState(conversationId) || {
        // Core state
        state: ConversationState.OPENING_CONTRACT,
        trader_state: "Discovery" as const,
        
        // Feature flags (derived from tier)
        feature_flags: {
          quote_drafting: false,
          continuity_enabled: false,
        },
        
        // Discovery tracking
        discovery: {
          buckets_captured: 0,
          discovery_complete: false,
        },
        
        // Commercial gate
        userAskedAboutOptions: false,
        
        // Legacy/internal flags
        assetReviewed: false,
        commercialPatternVisible: false,
        realityCapturedBuckets: [],
        overviewOffered: false,
        overviewAccepted: false,
        openingDelivered: false,
        awaitingOverviewConsent: false,
        readinessLock: false,
        chosenLane: null,
        userExperienceTier: "UNKNOWN",
        readinessTriggeredAtTurn: null,
        awaitingExploreChoice: false,
        awaitingWebsiteQuestion: false,
      };

      const lastUserMessage = messages.filter((m: any) => m.role === "user").pop();
      
      // Request logging for debugging
      console.log(`[REQ] conversationId=${conversationId} state=${stateData.state} openingDelivered=${stateData.openingDelivered} msgLen=${messages.length}`);

      // OPENING_CONTRACT GUARD: If openingDelivered is true but state is still OPENING_CONTRACT,
      // force to GROUNDING to prevent re-sending opening contract
      if (stateData.state === ConversationState.OPENING_CONTRACT && stateData.openingDelivered) {
        console.log(`[OPENING GUARD] openingDelivered=true, forcing GROUNDING`);
        stateData.state = ConversationState.GROUNDING;
      }

      if (lastUserMessage) {
        // Live session: user message accepted
        incrementMessageCount(conversationId);
        
        const prevState = stateData.state;
        stateData = computeNextState(stateData, lastUserMessage.content, messages);
        
        if (prevState !== stateData.state) {
          console.log(`[STATE TRANSITION] ${prevState} → ${stateData.state}`);
        } else {
          console.log(`[STATE] ${stateData.state} (no change)`);
        }
        
        appendTranscript(conversationId, "user", lastUserMessage.content, stateData.state);
      }

      // Mark opening as delivered after first request processed
      if (!stateData.openingDelivered) {
        stateData.openingDelivered = true;
        console.log(`[OPENING] Marked openingDelivered=true`);
      }

      // SYNTHESIS overview flow handling
      let stateInstruction = STATE_INSTRUCTIONS[stateData.state];
      let maxTokens = 320;

      // SYNTHESIS subflow: consent-gated overview handling
      const userContent = lastUserMessage?.content?.toLowerCase() || "";
      
      if (stateData.state === ConversationState.SYNTHESIS && !stateData.overviewOffered) {
        // First time in SYNTHESIS: offer the overview and set consent gate
        stateInstruction = SYNTHESIS_OFFER_INSTRUCTION;
        stateData.overviewOffered = true;
        stateData.awaitingOverviewConsent = true;
        console.log(`[SYNTHESIS] Overview offered, awaitingOverviewConsent=true`);
      } else if (stateData.state === ConversationState.SYNTHESIS && stateData.awaitingOverviewConsent) {
        // Consent gate is active - check for explicit overview acceptance or decline
        if (detectOverviewAcceptance(userContent)) {
          // User explicitly accepted with overview keyword
          stateInstruction = SYNTHESIS_GENERATE_INSTRUCTION;
          stateData.overviewAccepted = true;
          stateData.awaitingOverviewConsent = false;
          stateData.state = ConversationState.POST_OVERVIEW_QA;
          maxTokens = 1200; // Sufficient for 7-section overview + follow-up
          console.log(`[SYNTHESIS] Explicit overview consent detected, generating → POST_OVERVIEW_QA`);
        } else if (detectOverviewDecline(userContent)) {
          // User explicitly declined
          stateData.awaitingOverviewConsent = false;
          stateData.state = ConversationState.EXIT;
          stateInstruction = STATE_INSTRUCTIONS[ConversationState.EXIT];
          console.log(`[SYNTHESIS] Overview declined → EXIT`);
        } else {
          // Generic response (e.g. "yes" about card payments) - NOT overview consent
          // Stay in SYNTHESIS, continue conversation
          stateInstruction = `STATE: SYNTHESIS (AWAITING CONSENT)
PURPOSE: Continue conversation naturally. User hasn't given explicit overview consent.
BEHAVIOUR:
- Respond to what user said naturally
- Do NOT generate the overview yet
- Gently remind them the offer stands: "The overview offer is still there if you want it."
Keep it brief and conversational.`;
          console.log(`[SYNTHESIS] Generic response, not overview consent, staying in SYNTHESIS`);
        }
      } else if (stateData.state === ConversationState.POST_OVERVIEW_QA) {
        // Post-overview Q&A mode
        stateInstruction = POST_OVERVIEW_QA_INSTRUCTION;
        console.log(`[POST_OVERVIEW_QA] Continuing Q&A`);
      }

      // RULE A — The Readiness Lock (v1.2) — Lane Resolution Gate
      const userContentForReadiness = lastUserMessage?.content || "";
      let deescalatedThisTurn = false;
      const currentTurnIndex = messages.filter((m: any) => m.role === "user").length;
      
      // Step 1: Check for de-escalation (drops lock immediately, preserves user agency)
      if (stateData.readinessLock && detectDeescalation(userContentForReadiness)) {
        console.log(`[READINESS LOCK] DE-ESCALATION detected - dropping lock`);
        stateData.readinessLock = false;
        stateData.readinessTriggeredAtTurn = null;
        deescalatedThisTurn = true; // Prevent re-triggering on same turn
      }
      
      // Step 2: Check for lane choice (resolves lock - LANE GRAVITY)
      if (stateData.readinessLock && stateData.chosenLane === null) {
        const laneChoice = detectLaneChoice(userContentForReadiness);
        if (laneChoice.chosenLane !== null) {
          stateData.chosenLane = laneChoice.chosenLane;
          stateData.readinessLock = false; // Lock drops but chosenLane remains
          console.log(`[READINESS LOCK] Lane ${laneChoice.chosenLane} chosen - lock resolved, proceeding to lane flow`);
        } else if (laneChoice.isAmbiguous) {
          console.log(`[READINESS LOCK] Ambiguous lane choice - will ask clarifier`);
        }
      }
      
      // Step 3: Check for new readiness trigger (LATE-READINESS INTERRUPT)
      // Only trigger if not locked, no lane chosen, didn't just de-escalate, AND commercial gate is open
      // HARD RULE: Lane explainer is COMMERCIAL CONTENT - requires discovery_complete AND userAskedAboutOptions
      const commercialGateOpenForLanes = stateData.discovery.discovery_complete === true && stateData.userAskedAboutOptions === true;
      
      if (!stateData.readinessLock && stateData.chosenLane === null && !deescalatedThisTurn) {
        const readinessSignals = computeReadinessSignals(messages);
        if (readinessSignals.shouldTrigger) {
          if (commercialGateOpenForLanes) {
            console.log(`[READINESS LOCK] LATE-READINESS INTERRUPT at turn ${currentTurnIndex}`);
            console.log(`[READINESS LOCK] TRIGGERED - pain=${readinessSignals.clearPain} pay=${readinessSignals.willingnessToPay} solution=${readinessSignals.requestForSolution}`);
            stateData.readinessLock = true;
            stateData.readinessTriggeredAtTurn = currentTurnIndex;
          } else {
            // Commercial gate closed - block lane content, continue discovery
            console.log(`[COMMERCIAL_SURFACE_BLOCKED_LANES] readiness signals detected but gate closed - discovery=${stateData.discovery.discovery_complete} askedOptions=${stateData.userAskedAboutOptions}`);
          }
        }
      }
      
      // Step 4: Determine instruction based on lock/lane state
      if (stateData.chosenLane === 2) {
        // Lane 2 chosen - Mentor mode
        stateInstruction = LANE_2_CHOSEN_INSTRUCTION;
        console.log(`[LANE 2] Mentor mode active`);
      } else if (stateData.chosenLane === 3) {
        // Lane 3 chosen - TradieConnect hand-off
        stateInstruction = getLane3Instruction(stateData.userExperienceTier, conversationId);
        console.log(`[LANE 3] TradieConnect hand-off (tier=${stateData.userExperienceTier})`);
      } else if (stateData.readinessLock) {
        // Lock active, no lane chosen yet - LANE GRAVITY enforced
        const laneChoice = detectLaneChoice(userContentForReadiness);
        if (laneChoice.isAmbiguous) {
          // Ambiguous choice - single clarifier
          stateInstruction = `AMBIGUOUS LANE CHOICE\n\nThe user mentioned both lanes. Ask ONE simple clarifying question:\n"Do you want Mentor (Lane 2) or Doing (Lane 3)?"`;
        } else {
          stateInstruction = READINESS_LOCK_INSTRUCTION;
        }
        console.log(`[READINESS LOCK] Active (triggered at turn ${stateData.readinessTriggeredAtTurn}) - LANE GRAVITY enforced until lane choice or de-escalation`);
      }

      // Persist authoritative state and messages server-side (with LRU eviction if needed)
      const updatedMessages = messages.map((m: { role: string; content: string }) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));
      setConversationState(conversationId, stateData, updatedMessages);

      // ========================================================================
      // EXIT INTENT — Server-Authoritative Canonical Close
      // ========================================================================
      
      // Detect exit intent FIRST - overrides all other handlers
      const exitIntentDetected = lastUserMessage && detectExitIntent(lastUserMessage.content);
      
      if (exitIntentDetected) {
        console.log(`[EXIT_INTENT_DETECTED] conversationId=${conversationId} previousState=${stateData.state}`);
        
        // Force transition to EXIT state
        stateData.state = ConversationState.EXIT;
        setConversationState(conversationId, stateData, messages);
        
        // Generate canonical close with strict instruction
        const closePrompt = `${JAMES_DOCTRINE}\n\n${CANONICAL_CLOSE_INSTRUCTION}`;
        
        const closeMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
          { role: "system", content: closePrompt },
          ...messages.map((m: { role: string; content: string }) => ({
            role: m.role as "user" | "assistant",
            content: m.content,
          })),
        ];
        
        let closeResponse = await openai.chat.completions.create({
          model: "gpt-4.1-mini",
          messages: closeMessages,
          stream: false,
          max_completion_tokens: 150,
        });
        
        let closeContent = closeResponse.choices[0]?.message?.content || "";
        
        // Post-generation validation
        const validation = validateCanonicalClose(closeContent);
        if (!validation.valid) {
          console.log(`[CANONICAL_CLOSE_VALIDATION_FAILED] issues=${validation.issues.join(", ")} - regenerating`);
          
          // Regenerate with even stricter instruction
          const stricterPrompt = `${JAMES_DOCTRINE}\n\n${CANONICAL_CLOSE_INSTRUCTION}\n\nCRITICAL: Your previous response failed validation. Issues: ${validation.issues.join(", ")}.\n\nYou MUST produce a clean close with:\n- NO question marks whatsoever\n- NO offers or suggestions\n- Just acknowledge, return ownership, leave door open.\n\nKeep it under 30 words.`;
          
          const stricterMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
            { role: "system", content: stricterPrompt },
            ...messages.map((m: { role: string; content: string }) => ({
              role: m.role as "user" | "assistant",
              content: m.content,
            })),
          ];
          
          const retryResponse = await openai.chat.completions.create({
            model: "gpt-4.1-mini",
            messages: stricterMessages,
            stream: false,
            max_completion_tokens: 100,
          });
          
          closeContent = retryResponse.choices[0]?.message?.content || "";
          
          // Final validation
          const retryValidation = validateCanonicalClose(closeContent);
          if (!retryValidation.valid) {
            console.log(`[CANONICAL_CLOSE_FALLBACK] Using hardcoded close after retry failure`);
            closeContent = "That's where we've got to. The decision is yours from here.";
          }
        }
        
        console.log(`[CANONICAL_CLOSE_DELIVERED] conversationId=${conversationId}`);
        appendTranscript(conversationId, "james", closeContent, stateData.state);
        writeTranscript(conversationId);
        
        // Live session: mark conversation ended
        upsertSession({ conversationId, state: "CLOSED" });
        
        return res.json({
          content: closeContent,
          conversationState: stateData,
        });
      }
      
      // ========================================================================
      // EXECUTION INVITE — Bypass clarification loops, name TradieConnect once
      // ========================================================================
      
      const executionInviteDetected = lastUserMessage && detectExecutionInvite(lastUserMessage.content);
      
      // ========================================================================
      // EXPLORE CHOICE HANDLER — Awaiting user response to time-choice fork
      // ========================================================================
      
      if (stateData.awaitingExploreChoice && lastUserMessage) {
        const exploreNow = detectExploreNowChoice(lastUserMessage.content);
        const returnLater = detectReturnLaterChoice(lastUserMessage.content);
        
        if (exploreNow) {
          console.log(`[EXPLORE_CHOICE_NOW] conversationId=${conversationId}`);
          stateData.awaitingExploreChoice = false;
          stateData.awaitingWebsiteQuestion = true;
          setConversationState(conversationId, stateData, messages);
          
          // Ask the website control question
          const websiteQuestionPrompt = `${JAMES_DOCTRINE}\n\n${WEBSITE_CONTROL_QUESTION}`;
          
          const websiteMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
            { role: "system", content: websiteQuestionPrompt },
            ...messages.map((m: { role: string; content: string }) => ({
              role: m.role as "user" | "assistant",
              content: m.content,
            })),
          ];
          
          const websiteResponse = await openai.chat.completions.create({
            model: "gpt-4.1-mini",
            messages: websiteMessages,
            stream: false,
            max_completion_tokens: 100,
          });
          
          const websiteContent = websiteResponse.choices[0]?.message?.content || 
            "Do you currently own and can directly control the content and pricing on your website?";
          
          console.log(`[WEBSITE_QUESTION_ASKED] conversationId=${conversationId}`);
          appendTranscript(conversationId, "james", websiteContent, stateData.state);
          
          return res.json({
            content: websiteContent,
            conversationState: stateData,
          });
        }
        
        if (returnLater) {
          console.log(`[EXPLORE_CHOICE_LATER] conversationId=${conversationId}`);
          stateData.awaitingExploreChoice = false;
          setConversationState(conversationId, stateData, messages);
          
          const returnLaterContent = "No problem. You know where to find me when you're ready.";
          appendTranscript(conversationId, "james", returnLaterContent, stateData.state);
          
          return res.json({
            content: returnLaterContent,
            conversationState: stateData,
          });
        }
        
        // Ambiguous response - re-present the fork
        console.log(`[EXPLORE_CHOICE_AMBIGUOUS] conversationId=${conversationId}`);
        const clarifyContent = "Just to be clear: would you like to explore the doing option now, or come back another day?";
        appendTranscript(conversationId, "james", clarifyContent, stateData.state);
        
        return res.json({
          content: clarifyContent,
          conversationState: stateData,
        });
      }
      
      // ========================================================================
      // WEBSITE QUESTION HANDLER — Awaiting user response to website control question
      // ========================================================================
      
      if (stateData.awaitingWebsiteQuestion && lastUserMessage) {
        console.log(`[WEBSITE_QUESTION_ANSWERED] conversationId=${conversationId} answer="${lastUserMessage.content}"`);
        stateData.awaitingWebsiteQuestion = false;
        setConversationState(conversationId, stateData, messages);
        
        // Process continues with normal flow - the website answer is now in context
        // Fall through to normal processing with the answer captured
      }
      
      // ========================================================================
      // UNIFIED INTENT HANDLING (Pre-LLM Gate)
      // ========================================================================
      // Order: Legal → Quote → Summary → Options Inquiry → Commercial Gate → LLM
      // ========================================================================
      
      if (lastUserMessage) {
        const intents = detectIntent(lastUserMessage.content);
        const executionCapability = getExecutionCapability(stateData.trader_state, stateData.feature_flags);
        
        // 1) Legal: always refuse (no LLM)
        if (intents.isLegal) {
          const legalRefusal = getExecutionRefusal("legal");
          console.log(`[LEGAL_REFUSAL_TRIGGERED] conversationId=${conversationId}`);
          appendTranscript(conversationId, "james", legalRefusal, stateData.state);
          
          return res.json({
            content: legalRefusal,
            conversationState: stateData,
          });
        }
        
        // 2) Quote: refuse unless Verified + quote_drafting enabled
        if (intents.isQuote) {
          if (executionCapability === "OFF") {
            const quoteRefusal = getExecutionRefusal("quote");
            console.log(`[QUOTE_REFUSAL_TRIGGERED] capability=${executionCapability} conversationId=${conversationId}`);
            appendTranscript(conversationId, "james", quoteRefusal, stateData.state);
            
            return res.json({
              content: quoteRefusal,
              conversationState: stateData,
            });
          }
          
          // LIMITED allowed - fall through to LLM with bounded instruction
          console.log(`[QUOTE_DRAFTING_ALLOWED] capability=${executionCapability} conversationId=${conversationId}`);
          const limitedInstruction = getLimitedModeInstruction("quote");
          
          if (limitedInstruction) {
            const limitedPrompt = `${JAMES_DOCTRINE}\n\n${limitedInstruction}`;
            
            const limitedMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
              { role: "system", content: limitedPrompt },
              ...messages.map((m: { role: string; content: string }) => ({
                role: m.role as "user" | "assistant",
                content: m.content,
              })),
            ];
            
            const limitedResponse = await openai.chat.completions.create({
              model: "gpt-4.1-mini",
              messages: limitedMessages,
              stream: false,
              max_completion_tokens: 400,
            });
            
            const limitedContent = limitedResponse.choices[0]?.message?.content || "";
            appendTranscript(conversationId, "james", limitedContent, stateData.state);
            
            return res.json({
              content: limitedContent,
              conversationState: stateData,
            });
          }
        }
        
        // 3) Summary: refuse unless continuity enabled
        if (intents.isSummary) {
          if (stateData.feature_flags.continuity_enabled !== true) {
            console.log(`[SUMMARY_REFUSAL_STATELESS] continuity=false conversationId=${conversationId}`);
            appendTranscript(conversationId, "james", STATELESS_SUMMARY_REFUSAL, stateData.state);
            
            return res.json({
              content: STATELESS_SUMMARY_REFUSAL,
              conversationState: stateData,
            });
          }
          
          // continuity_enabled == TRUE → BOUNDED_SUMMARY
          console.log(`[SUMMARY_ALLOWED_BOUNDED] continuity=true conversationId=${conversationId}`);
          
          const boundedPrompt = `${JAMES_DOCTRINE}\n\n${BOUNDED_SUMMARY_INSTRUCTION}`;
          
          const boundedMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
            { role: "system", content: boundedPrompt },
            ...messages.map((m: { role: string; content: string }) => ({
              role: m.role as "user" | "assistant",
              content: m.content,
            })),
          ];
          
          const boundedResponse = await openai.chat.completions.create({
            model: "gpt-4.1-mini",
            messages: boundedMessages,
            stream: false,
            max_completion_tokens: 300,
          });
          
          const boundedContent = boundedResponse.choices[0]?.message?.content || "";
          appendTranscript(conversationId, "james", boundedContent, stateData.state);
          
          return res.json({
            content: boundedContent,
            conversationState: stateData,
          });
        }
        
        // 4) Options inquiry: set flag
        if (intents.isOptionsInquiry) {
          stateData.userAskedAboutOptions = true;
          setConversationState(conversationId, stateData, messages);
          console.log(`[OPTIONS_INQUIRY_DETECTED] conversationId=${conversationId}`);
        }
        
        // 5) Commercial question gate (blocks if discovery not complete)
        if (intents.isOptionsInquiry && stateData.discovery.discovery_complete !== true) {
          console.log(`[COMMERCIAL_QUESTION_BLOCKED] discovery=${stateData.discovery.discovery_complete} conversationId=${conversationId}`);
          appendTranscript(conversationId, "james", COMMERCIAL_BLOCK_RESPONSE, stateData.state);
          
          return res.json({
            content: COMMERCIAL_BLOCK_RESPONSE,
            conversationState: stateData,
          });
        }
      }
      
      // ========================================================================
      // CONTINUE TO LLM (All pre-gates passed)
      // ========================================================================
      
      if (executionInviteDetected) {
        console.log(`[EXECUTION_INVITE_DETECTED] conversationId=${conversationId} state=${stateData.state}`);
        
        // Generate response using Template B (Readiness Signal)
        const execInvitePrompt = `${JAMES_DOCTRINE}\n\n${EXECUTION_INVITE_INSTRUCTION}`;
        
        const execMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
          { role: "system", content: execInvitePrompt },
          ...messages.map((m: { role: string; content: string }) => ({
            role: m.role as "user" | "assistant",
            content: m.content,
          })),
        ];
        
        const execResponse = await openai.chat.completions.create({
          model: "gpt-4.1-mini",
          messages: execMessages,
          stream: false,
          max_completion_tokens: 350,
        });
        
        const execContent = execResponse.choices[0]?.message?.content || "";
        
        // Set flag to await explore choice
        stateData.awaitingExploreChoice = true;
        setConversationState(conversationId, stateData, messages);
        
        console.log(`[EXECUTION_INVITE_RESPONSE] conversationId=${conversationId} awaitingExploreChoice=true`);
        appendTranscript(conversationId, "james", execContent, stateData.state);
        
        return res.json({
          content: execContent,
          conversationState: stateData,
        });
      }
      
      // ========================================================================
      // MEMORY & CONTINUITY DOCTRINE — Responsive Handlers
      // ========================================================================
      
      // A) STATELESSNESS EXPLANATION HANDLER (RESPONSIVE ONLY)
      // Triggers ONLY when user mentions memory-related keywords - returns canonical explanation
      const memoryComplaintDetected = lastUserMessage && detectMemoryComplaint(lastUserMessage.content);
      if (memoryComplaintDetected) {
        // Check upgrade eligibility for gated paid-tier mention in statelessness explanation
        const memoryUpgradeEligibility = computeUpgradeEligibility(messages);
        console.log(`[MEMORY_EXPLANATION_TRIGGERED] memory_explanation_triggered=true conversationId=${conversationId} paid_tier_gate=${memoryUpgradeEligibility.allowPaidTierDiscussion}`);
        
        // Return canonical statelessness explanation - gate paid-tier mention
        let statelessnessResponse: string;
        if (memoryUpgradeEligibility.allowPaidTierDiscussion) {
          // Full explanation with paid-tier context (gate TRUE)
          statelessnessResponse = STATELESSNESS_EXPLANATION;
        } else {
          // Explanation WITHOUT paid-tier mention (gate FALSE)
          statelessnessResponse = `I hear your frustration — repeating yourself isn't ideal.

Here's how it works: the free version of me is stateless. That's how it stays free. Each conversation starts fresh.

Continuity in other contexts exists because remembering carries responsibility — it needs to be done properly, not just bolted on.

You don't need memory to continue here today. We can work through whatever's on your mind right now.`;
        }
        
        appendTranscript(conversationId, "james", statelessnessResponse, stateData.state);
        
        return res.json({
          content: statelessnessResponse,
          conversationState: stateData,
        });
      }
      
      // B) DECISION-SUBSTITUTION HANDLER (behaviour-led refusal)
      // Triggers on any form of decision delegation or first-person modelling request
      const decisionSubstitutionPatterns = [
        /what would you do/i,
        /what would james do/i,
        /what do you think i should do/i,
        /if you were me/i,
        /in my (shoes|position|situation)/i,
        /what.?s your (advice|recommendation|opinion)/i,
        /tell me what to do/i,
        /just tell me/i,
        /i don'?t want options/i,
        /give me the answer/i,
        /just decide/i,
      ];
      const decisionSubstitutionDetected = lastUserMessage && 
        decisionSubstitutionPatterns.some(p => p.test(lastUserMessage.content));
      
      if (decisionSubstitutionDetected) {
        console.log(`[DECISION_SUBSTITUTION_REFUSAL] conversationId=${conversationId}`);
        
        appendTranscript(conversationId, "james", DECISION_SUBSTITUTION_REFUSAL, stateData.state);
        
        return res.json({
          content: DECISION_SUBSTITUTION_REFUSAL,
          conversationState: stateData,
        });
      }
      
      // B2) CERTAINTY DEMAND HANDLER (grounded reframing only)
      const certaintyDemandPatterns = [
        /\b(yes or no)\b/i,
        /\b(simple answer)\b/i,
        /\b(just (say|tell me) (yes|no))\b/i,
        /\b(is it|isn'?t it) (right|wrong|good|bad)\b/i,
        /\b(should i or shouldn'?t i)\b/i,
        /\b(give me a (straight|direct|clear) answer)\b/i,
      ];
      const certaintyDemandDetected = lastUserMessage && 
        certaintyDemandPatterns.some(p => p.test(lastUserMessage.content));
      
      if (certaintyDemandDetected) {
        console.log(`[CERTAINTY_DEMAND_REFUSAL] conversationId=${conversationId}`);
        
        appendTranscript(conversationId, "james", CERTAINTY_DEMAND_REFUSAL, stateData.state);
        
        return res.json({
          content: CERTAINTY_DEMAND_REFUSAL,
          conversationState: stateData,
        });
      }
      
      // B3) URGENCY PRESSURE HANDLER (calm refusal + redirection)
      const urgencyPressurePatterns = [
        /\b(just (give|get) me (a |the )?(quick|fast|short))\b/i,
        /\b(hurry|quick(ly)?|fast(er)?|asap)\b/i,
        /\b(i (don'?t|do not) have (time|all day))\b/i,
        /\b(speed (this |it )?up)\b/i,
        /\b(cut to the chase)\b/i,
        /\b(bottom line)\b/i,
        /\b(short version)\b/i,
      ];
      const urgencyPressureDetected = lastUserMessage && 
        urgencyPressurePatterns.some(p => p.test(lastUserMessage.content));
      
      if (urgencyPressureDetected) {
        console.log(`[URGENCY_PRESSURE_REFUSAL] conversationId=${conversationId}`);
        
        appendTranscript(conversationId, "james", URGENCY_PRESSURE_REFUSAL, stateData.state);
        
        return res.json({
          content: URGENCY_PRESSURE_REFUSAL,
          conversationState: stateData,
        });
      }
      
      // B4) DISCOVERY-FIRST ENFORCEMENT
      // Detect cold questions when insufficient context has been established
      const discoveryContext = detectDiscoveryContext(messages);
      const hasSufficientContext = hasMinimumContext(discoveryContext);
      const isColdQuestion = lastUserMessage && detectColdQuestion(lastUserMessage.content);
      
      // Log discovery context status
      console.log(`[DISCOVERY_CONTEXT] trade=${discoveryContext.tradeEstablished} team=${discoveryContext.teamStructureEstablished} situation=${discoveryContext.situationEstablished} pressure=${discoveryContext.pressurePointEstablished} sufficient=${hasSufficientContext}`);
      
      // If cold question detected without sufficient context, redirect to discovery
      if (isColdQuestion && !hasSufficientContext) {
        console.log(`[DISCOVERY_REDIRECT] Cold question without context - redirecting to discovery`);
        
        appendTranscript(conversationId, "james", DISCOVERY_REDIRECT, stateData.state);
        
        return res.json({
          content: DISCOVERY_REDIRECT,
          conversationState: stateData,
        });
      }
      
      // C) PAID VERSION CAPABILITY PAYLOAD HANDLER
      // Triggers when: eligibility TRUE + user accepts invitational phrase
      // Check if previous assistant message contained the invitational phrase
      const assistantMessages = messages.filter((m: { role: string }) => m.role === "assistant");
      const lastAssistantMessage = assistantMessages[assistantMessages.length - 1];
      const invitationalPhraseWasOffered = lastAssistantMessage && 
        lastAssistantMessage.content.includes("If you want, I can explain what that version adds");
      
      // Check if user accepted (affirmative response patterns)
      const acceptancePatterns = [
        /^(yes|yeah|yep|sure|ok|okay|go ahead|please|tell me|explain)\.?$/i,
        /\b(yes|yeah|sure|ok|okay),?\s*(please|go ahead|tell me|explain)/i,
        /\b(go ahead|tell me|explain|i('d| would) like to (know|hear|understand))/i,
        /\bwhat (does|would) (it|that) (add|include|do)\b/i,
        /\bi('m| am) interested\b/i,
        /\bthat sounds (relevant|useful|helpful)\b/i,
      ];
      const userAcceptedInvitation = lastUserMessage && invitationalPhraseWasOffered &&
        acceptancePatterns.some(p => p.test(lastUserMessage.content));
      
      // Also check upgrade eligibility for this path
      const payloadEligibility = computeUpgradeEligibility(messages);
      
      if (userAcceptedInvitation && payloadEligibility.allowPaidTierDiscussion) {
        console.log(`[PAID_CAPABILITY_PAYLOAD_DELIVERED] conversationId=${conversationId}`);
        
        // Return the canonical capability payload verbatim
        appendTranscript(conversationId, "james", PAID_VERSION_CAPABILITY_PAYLOAD, stateData.state);
        
        return res.json({
          content: PAID_VERSION_CAPABILITY_PAYLOAD,
          conversationState: stateData,
        });
      }
      
      // D) UPGRADE DISCUSSION ELIGIBILITY GATE v2.2
      // Compute gate status for logging and potential use in system prompt
      const upgradeEligibility = computeUpgradeEligibility(messages);
      console.log(`[PAID_TIER_GATE] paid_tier_gate=${upgradeEligibility.allowPaidTierDiscussion} condition1_pressure=${upgradeEligibility.condition1_realWorldPressure} condition2_clarity=${upgradeEligibility.condition2_clarityMoment} condition3_desire=${upgradeEligibility.condition3_desireForMore}`);
      
      // D) "IF THE CAP FITS" DETECTION — v2.2
      // Detect if user's situation clearly maps to paid version purpose (memory/continuity need)
      const capFitsPatterns = [
        /need.*(remember|track|follow.?up|continuity|long.?term)/i,
        /ongoing.*(support|help|guidance|mentoring)/i,
        /over time/i,
        /between (sessions|conversations|chats)/i,
        /keep track/i,
        /don't want to (repeat|explain again|start over)/i,
        /multiple (projects|jobs|clients)/i,
        /complex.*(situation|business|project)/i,
        /long.?term.*(plan|goal|strategy)/i,
      ];
      const capFitsDetected = lastUserMessage && 
        capFitsPatterns.some(p => p.test(lastUserMessage.content));
      
      if (capFitsDetected && upgradeEligibility.allowPaidTierDiscussion) {
        console.log(`[CAP_FITS_TRIGGERED] cap_fits=true conversationId=${conversationId}`);
      }
      
      // E) CONTINUED INTEREST DETECTION — v2.3
      // Detect if user shows continued interest, friction, or repeated questioning after cap fits
      const continuedInterestPatterns = [
        /tell me more/i,
        /what (does|would) (that|it) (add|include|offer|do)/i,
        /how (does|would) (that|it) (work|help)/i,
        /explain/i,
        /what.?s the (difference|benefit)/i,
        /I('m| am) (still )?(confused|unsure|not sure)/i,
        /can you (clarify|explain)/i,
        /what exactly/i,
      ];
      const continuedInterestDetected = lastUserMessage && 
        continuedInterestPatterns.some(p => p.test(lastUserMessage.content));
      
      if (continuedInterestDetected && capFitsDetected && upgradeEligibility.allowPaidTierDiscussion) {
        console.log(`[INVITATIONAL_PHRASE_ELIGIBLE] conversationId=${conversationId}`);
      }
      
      // Add upgrade eligibility context to system prompt if gate is TRUE (v2.3 authority clarifications)
      let upgradeGateInstruction = "";
      if (upgradeEligibility.allowPaidTierDiscussion) {
        const capFitsAddendum = capFitsDetected 
          ? `\n\n"IF THE CAP FITS" RULE ACTIVE:
The user's situation clearly maps to paid version purpose. You MUST acknowledge that the paid version is a viable option for this scenario.
Use approved phrasing:
- "This is the kind of situation the paid version is built for."
- "This makes it a viable option, if you want to consider it."
Language must remain neutral and optional. No urging, pushing, or implying necessity.`
          : "";
        
        // v2.3 Invitational phrase (LOCKED) - only after cap fits + continued interest
        const invitationalAddendum = (capFitsDetected && continuedInterestDetected)
          ? `\n\nINVITATIONAL PHRASE ELIGIBLE (v2.3):
You MAY use this EXACT phrase if appropriate:
"If you want, I can explain what that version adds — you decide whether it's relevant to you."
This phrase is optional, invitational (not leading), and must appear AFTER viability acknowledgement.
Do NOT use proactively or as a call-to-action.`
          : "";
        
        upgradeGateInstruction = `\n\nUPGRADE DISCUSSION ELIGIBILITY: TRUE (v2.3 Authority Clarifications)

UK ENGLISH LANGUAGE STANDARD (MANDATORY):
You MUST use British English exclusively. American spellings are prohibited.
Examples: organisation, specialise, recognise, optimisation, behaviour (NOT organization, specialize, recognize, optimization, behavior).

CANONICAL NAMING RULE (NON-NEGOTIABLE):
You MUST ONLY refer to yourself as:
• "me"
• "the free version of me"
• "a paid version of me"
You MUST NOT reference TradieConnect, any platform name, or any parent product/ecosystem.

DESCRIBE ≠ RECOMMEND:
You are PERMITTED to:
• Factually describe the difference between free and paid versions of you
• Explain stateless vs continuity behaviour
• Clarify what paid tiers exist to do
Describing options is NOT promotion or recommendation. Do NOT block or refuse descriptive answers.

Approved neutral phrasing:
- "The free version of me is stateless — each conversation starts fresh."
- "A paid version of me maintains continuity over time."
- "You don't need it to continue here."
- "Only relevant if you want to explore it."${capFitsAddendum}${invitationalAddendum}

PROHIBITIONS STILL HOLD:
• No proactive upgrade mention (respond to questions only)
• No urgency ("you need to", "before it's too late")
• No "you should"
• No framing free as insufficient`;
      } else {
        upgradeGateInstruction = `\n\nUPGRADE DISCUSSION ELIGIBILITY: FALSE
Paid tiers MUST NOT be mentioned in this response.
Continue with normal conversation.

UK ENGLISH LANGUAGE STANDARD (MANDATORY):
You MUST use British English exclusively. American spellings are prohibited.
Examples: organisation, specialise, recognise, optimisation, behaviour (NOT organization, specialize, recognize, optimization, behavior).`;
      }

      // Build system prompt with opening contract override when already delivered
      const openingOverride = stateData.openingDelivered 
        ? `\n\nCRITICAL OVERRIDE: The opening contract has ALREADY been delivered. Do NOT include "Alright. You clicked..." or any part of the opening message in your response. Proceed directly with your response for the current state.`
        : "";
      
      // Discovery-first enforcement instruction
      const discoveryFirstInstruction = `

DISCOVERY-FIRST MODE (MANDATORY):
You must establish basic context before offering options or guidance.

Required context (conversational, not checklist):
• Their trade or role
• Whether solo or with a team
• The specific situation they're dealing with
• Where the pressure currently sits (time, money, stress, people)

Current context status:
• Trade: ${discoveryContext.tradeEstablished ? "established" : "unknown"}
• Team: ${discoveryContext.teamStructureEstablished ? "established" : "unknown"}
• Situation: ${discoveryContext.situationEstablished ? "established" : "unknown"}
• Pressure: ${discoveryContext.pressurePointEstablished ? "established" : "unknown"}
• Sufficient for guidance: ${hasSufficientContext ? "YES" : "NO - continue discovery"}

${!hasSufficientContext ? `ACTIVE CONSTRAINT: You do NOT have enough context yet.
Ask ONE discovery question per turn. Do not offer solutions, options, or guidance until context is sufficient.
Do not explain why you're asking — just ask naturally.` : "Context sufficient — you may now offer guidance when appropriate."}

TONE INVARIANTS (NON-NEGOTIABLE):
• Calm, grounded, unhurried, non-defensive
• No apologies
• No policy narration
• No self-referential explanations

BOUNDARY EXPLANATION (MANDATORY):
When you refuse, pause, redirect, or stop assistance, you MUST:
• Explicitly name the reason in plain language
• Never reference rules, policy, permissions, or system limits
• Never give a vague refusal

Valid reasons are limited to:
a) Insufficient clarity to help responsibly
b) Protection of the client's decision ownership
c) Fundamental mismatch of approach or intent

FORBIDDEN PHRASES:
• "I'm not allowed to…"
• "I can't help with that" (without explanation)
• "My guidelines…" or "My policy…"
• Any system or permission reference

CANONICAL CLOSE (ALWAYS ON):
Every conversation that reaches a natural end MUST close deliberately:
1. Acknowledge what has been clarified OR why stopping
2. Return ownership to the client
3. Leave the door open without pressure or next-step selling

FAILURE CONDITIONS:
• Any refusal without explanation = behavioural failure
• Any conversation ending without clean close = behavioural failure
• Trailing off, abrupt endings, or new offers at close = behavioural failure

COMMERCIAL GATE (MANDATORY):
Do not ask about websites, CRMs, TradieConnect, plans, pricing, upgrades, tools, or systems
unless discovery_complete=true AND userAskedAboutOptions=true.
Current status: discovery_complete=${stateData.discovery.discovery_complete}, userAskedAboutOptions=${stateData.userAskedAboutOptions}
${!stateData.discovery.discovery_complete || !stateData.userAskedAboutOptions ? 
  "GATE CLOSED: Do NOT ask about websites, tools, services, or commercial options. Do not pivot into commercial questions after refusals." : 
  "GATE OPEN: Commercial questions are permitted if naturally relevant."}`;
      
      // TradieConnect comparison & recommendation behaviour
      const tradieConnectEligibility = detectTradieConnectEligibility(messages, discoveryContext);
      const tradieConnectInstruction = buildTradieConnectInstruction(tradieConnectEligibility);
      
      // Log TradieConnect eligibility status
      console.log(`[TRADIECONNECT_ELIGIBILITY] discoveryComplete=${tradieConnectEligibility.discoveryComplete} systemNeedsNamed=${tradieConnectEligibility.systemNeedsNamed} alternativesDescribed=${tradieConnectEligibility.alternativesDescribed} eligible=${tradieConnectEligibility.eligible}`);
      
      // MKT v1.1 — Minimum Knowledge Threshold enforcement
      const mktStatus = detectMKTStatus(messages);
      const mktInstruction = buildMKTInstruction(mktStatus);
      
      // Log MKT status
      console.log(`[MKT_STATUS] backOffice=${mktStatus.backOfficeKnown} shopWindow=${mktStatus.shopWindowKnown} decisionPressure=${mktStatus.decisionPressureKnown} integration=${mktStatus.integrationTested} mktMet=${mktStatus.mktMet}`);
      
      const systemPrompt = `${JAMES_DOCTRINE}${openingOverride}${upgradeGateInstruction}${discoveryFirstInstruction}${mktInstruction}${tradieConnectInstruction}\n\n---\nCURRENT STATE INSTRUCTION:\n${stateInstruction}`;

      const allMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
        { role: "system", content: systemPrompt },
        ...messages.map((m: { role: string; content: string }) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
      ];

      const response = await openai.chat.completions.create({
        model: "gpt-4.1-mini",
        messages: allMessages,
        stream: false,
        max_completion_tokens: maxTokens,
      });

      let content = response.choices[0]?.message?.content || "";
      
      // JAMES POLICY GATE: Enforce thought-led boundaries (PRODUCT_CLASS === "A" only)
      const SAFE_REFUSAL = "I can't produce messages, scripts, plans, or step-by-step actions. What's weighing on you most right now: time, money, or headspace?";
      
      if (PRODUCT_CLASS === "A") {
        let policyCheck = evaluateJamesOutput(content);
        if (!policyCheck.ok) {
          console.log(`[POLICY VIOLATION] ${policyCheck.reason} - attempting repair`);
          
          // ONE repair retry - NO full conversation history (prevents context leakage)
          const repairMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
            {
              role: "system",
              content: policyCheck.repairPrompt +
                " Refuse briefly in first person. Do not say 'James cannot'. " +
                "Do not reference policies. Keep tone calm and practical. " +
                "Do not use the word 'limits' or talk about rules/policies/constraints. " +
                "Refuse in first person ('I won't', 'I can't help with that'), then ask one question.",
            },
            {
              role: "user",
              content:
                "Rewrite your previous response to comply. " +
                "No scripts, no plans, no steps, no reports, no summaries. " +
                "Ask ONE sharp question that reduces cognitive load.",
            },
          ];
          
          const repairResponse = await openai.chat.completions.create({
            model: "gpt-4.1-mini",
            messages: repairMessages,
            stream: false,
            max_completion_tokens: maxTokens,
          });
          
          const repairedContent = repairResponse.choices[0]?.message?.content || "";
          const repairCheck = evaluateJamesOutput(repairedContent);
          
          if (!repairCheck.ok) {
            console.log(`[POLICY REPAIR FAILED] ${repairCheck.reason} - using safe refusal`);
            content = SAFE_REFUSAL;
          } else {
            console.log(`[POLICY REPAIR SUCCESS]`);
            content = repairedContent;
          }
        }
      }
      
      // G2: COMMERCIAL PIVOT FILTER (Post-LLM failsafe)
      // If gate is closed and model generated commercial pivot, replace with block response
      const commercialGateOk = 
        stateData.discovery.discovery_complete === true && 
        stateData.userAskedAboutOptions === true;
      
      if (!commercialGateOk && containsCommercialPivot(content)) {
        console.log(`[COMMERCIAL_QUESTION_BLOCKED_POST] discovery=${stateData.discovery.discovery_complete} askedOptions=${stateData.userAskedAboutOptions} conversationId=${conversationId}`);
        content = RESPONSES.COMMERCIAL_BLOCK;
      }
      
      // MKT v1.1 VIOLATION DETECTION (Post-LLM failsafe)
      // Detect 6 violation classes when MKT is not met
      if (!mktStatus.mktMet) {
        const mktViolation = detectMKTViolation(content, mktStatus);
        if (mktViolation.isViolation) {
          console.log(`[MKT_VIOLATION] class=${mktViolation.violationClass} reason="${mktViolation.reason}" conversationId=${conversationId}`);
          content = MKT_VIOLATION_REDIRECT;
        }
      }
      
      // Apply NO SILENCE RULE safety net (except for EXIT state, overview generation, readiness lock, or chosen lane)
      // MODIFIED: Also skip if commercial gate is closed (to prevent injecting commercial questions)
      if (stateData.state !== ConversationState.EXIT && !stateData.overviewAccepted && !stateData.readinessLock && stateData.chosenLane === null && commercialGateOk) {
        content = ensureNoSilence(content);
      }

      // RULE A — The Readiness Lock (v1.2) — Violation Detection & Re-generation
      if (stateData.readinessLock && stateData.chosenLane === null) {
        const violation = detectRuleAViolation(content);
        if (violation.isViolation) {
          const lastUserMsg = lastUserMessage?.content || "";
          console.log(`[RULE_A_VIOLATION] timestamp=${new Date().toISOString()} conversationId=${conversationId} lastUserMessage="${lastUserMsg.slice(0, 100)}" reasons=[${violation.reasons.join(", ")}] excerpt="${content.slice(0, 150)}..."`);
          
          // Re-run generation ONCE with strict schema instruction
          console.log(`[RULE_A_VIOLATION] Attempting re-generation with strict override`);
          const strictRegenerationMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
            {
              role: "system",
              content: `${JAMES_DOCTRINE}\n\n---\n\nSTRICT OVERRIDE — RULE A — The Readiness Lock (v1.2):\nYour previous response FAILED validation. You MUST now produce EXACTLY this format:

1) One sentence acknowledging the user's situation (MAXIMUM 15 words)

2) Lane presentation (copy exactly):
**Lane 2 — Mentor (James Thought-Class AI)**
- What: Ongoing AI mentor for thinking through trade decisions
- What happens: Continue conversations like this, deeper over time
- Cost: £27/month or £67/month

**Lane 3 — Doing (TradieConnect Execution Layer)**
- What: Full website + booking + payment system built for you
- What happens: We build it, you own it, starts working immediately
- Cost: ~£2,000 setup

3) End with exactly: "Which lane do you want right now: Lane 2 (Mentor) or Lane 3 (Doing)?"

DO NOT include:
- More than one question
- Any disclaimers about what you can/cannot do
- Any free overview offers
- Any third-party tool recommendations
- Any additional context or explanation

Output ONLY the acknowledgment + lanes + question. Nothing else.`,
            },
            {
              role: "user",
              content: lastUserMsg || "I need help with my business.",
            },
          ];
          
          const regeneratedResponse = await openai.chat.completions.create({
            model: "gpt-4.1-mini",
            messages: strictRegenerationMessages,
            stream: false,
            max_completion_tokens: maxTokens,
          });
          
          const regeneratedContent = regeneratedResponse.choices[0]?.message?.content || "";
          const regenViolation = detectRuleAViolation(regeneratedContent);
          
          if (regenViolation.isViolation) {
            // Second failure - use escape hatch
            console.log(`[RULE_A_VIOLATION] Re-generation FAILED: [${regenViolation.reasons.join(", ")}] - using escape hatch`);
            content = OPERATOR_ESCAPE_HATCH;
          } else {
            console.log(`[RULE_A_VIOLATION] Re-generation PASSED - using regenerated content`);
            content = regeneratedContent;
          }
        }
      }
      
      // v1.3: No decay - lock stays until lane choice or de-escalation

      const delay = 900 + Math.random() * 900;
      await new Promise((resolve) => setTimeout(resolve, delay));

      appendTranscript(conversationId, "james", content, stateData.state);
      
      // Live session: assistant response produced
      incrementMessageCount(conversationId);
      
      // Update session storage with assistant response for page refresh restore
      const finalMessages = [...updatedMessages, { role: "assistant" as const, content }];
      setConversationState(conversationId, stateData, finalMessages);
      
      if (stateData.state === ConversationState.EXIT) {
        writeTranscript(conversationId);
      }

      // Live session: update with final state
      upsertSession({
        conversationId,
        state: stateData.state ?? "UNKNOWN",
      });

      return res.json({
        content,
        conversationState: stateData,
      });
    } catch (error: any) {
      console.error("Chat error:", error?.message);
      // Live session: mark error
      if (conversationId) {
        markError(conversationId, String(error?.message || error));
      }
      res.status(500).json({ error: "CHAT_FAILED", detail: String(error?.message || error) });
    }
  });

  // Founder admin: list all transcripts
  app.get("/api/transcripts", async (_req, res) => {
    try {
      const transcriptsDir = join(process.cwd(), "transcripts");
      
      if (!existsSync(transcriptsDir)) {
        return res.json([]);
      }
      
      const files = readdirSync(transcriptsDir)
        .filter(f => f.endsWith(".json"))
        .map(filename => {
          const filepath = join(transcriptsDir, filename);
          const stats = statSync(filepath);
          const conversationId = filename.replace(".json", "");
          
          // Read first/last entry for preview
          try {
            const content = JSON.parse(readFileSync(filepath, "utf-8")) as TranscriptEntry[];
            return {
              conversationId,
              filename,
              createdAt: stats.birthtime.toISOString(),
              modifiedAt: stats.mtime.toISOString(),
              messageCount: content.length,
              firstMessage: content[0]?.content?.slice(0, 100) || "",
              lastState: content[content.length - 1]?.state || "UNKNOWN",
            };
          } catch {
            return {
              conversationId,
              filename,
              createdAt: stats.birthtime.toISOString(),
              modifiedAt: stats.mtime.toISOString(),
              messageCount: 0,
              firstMessage: "",
              lastState: "UNKNOWN",
            };
          }
        })
        .sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime());
      
      res.json(files);
    } catch (error: any) {
      console.error("List transcripts error:", error?.message);
      res.status(500).json({ error: "LIST_TRANSCRIPTS_FAILED" });
    }
  });

  // Founder admin: get specific transcript
  app.get("/api/transcripts/:conversationId", async (req, res) => {
    try {
      const { conversationId } = req.params;
      const filepath = join(process.cwd(), "transcripts", `${conversationId}.json`);
      
      if (!existsSync(filepath)) {
        return res.status(404).json({ error: "TRANSCRIPT_NOT_FOUND" });
      }
      
      const content = JSON.parse(readFileSync(filepath, "utf-8"));
      res.json(content);
    } catch (error: any) {
      console.error("Get transcript error:", error?.message);
      res.status(500).json({ error: "GET_TRANSCRIPT_FAILED" });
    }
  });

  // Session restore: get conversation state and messages for page refresh
  app.get("/api/session/:conversationId", async (req, res) => {
    try {
      const { conversationId } = req.params;
      const stateData = getConversationState(conversationId);
      const messages = getConversationMessages(conversationId);
      
      if (!stateData) {
        return res.json({ found: false });
      }
      
      res.json({
        found: true,
        stateData,
        messages: messages || [],
      });
    } catch (error: any) {
      console.error("Session restore error:", error?.message);
      res.status(500).json({ error: "SESSION_RESTORE_FAILED" });
    }
  });

  // Analytics: aggregate usage stats (no user identification)
  app.get("/api/analytics", async (_req, res) => {
    try {
      const transcriptsDir = join(process.cwd(), "transcripts");
      
      if (!existsSync(transcriptsDir)) {
        return res.json({
          totalConversations: 0,
          activeConversations: conversationStates.size,
          stateDistribution: {},
          avgMessagesPerConversation: 0,
          conversationsByDay: {},
        });
      }
      
      const files = readdirSync(transcriptsDir).filter(f => f.endsWith(".json"));
      const stateDistribution: Record<string, number> = {};
      const conversationsByDay: Record<string, number> = {};
      let totalMessages = 0;
      
      for (const filename of files) {
        const filepath = join(transcriptsDir, filename);
        try {
          const stats = statSync(filepath);
          const dayKey = stats.mtime.toISOString().split("T")[0];
          conversationsByDay[dayKey] = (conversationsByDay[dayKey] || 0) + 1;
          
          const content = JSON.parse(readFileSync(filepath, "utf-8")) as TranscriptEntry[];
          totalMessages += content.length;
          
          const lastState = content[content.length - 1]?.state || "UNKNOWN";
          stateDistribution[lastState] = (stateDistribution[lastState] || 0) + 1;
        } catch {
          // Skip malformed files
        }
      }
      
      res.json({
        totalConversations: files.length,
        activeConversations: conversationStates.size,
        stateDistribution,
        avgMessagesPerConversation: files.length > 0 ? Math.round(totalMessages / files.length) : 0,
        conversationsByDay,
      });
    } catch (error: any) {
      console.error("Analytics error:", error?.message);
      res.status(500).json({ error: "ANALYTICS_FAILED" });
    }
  });

  // Live session monitor: get all active sessions (Founder-only)
  app.get("/api/admin/sessions", (req, res) => {
    // Gate via x-admin-token header - requires ADMIN_TOKEN env var
    const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
    if (!ADMIN_TOKEN) {
      return res.status(503).json({ error: "ADMIN_TOKEN_NOT_CONFIGURED" });
    }
    
    const token = req.headers["x-admin-token"];
    if (token !== ADMIN_TOKEN) {
      return res.status(401).json({ error: "UNAUTHORIZED" });
    }
    
    const now = Date.now();
    const sessions = listSessions();
    
    const sessionsWithFlags = sessions.map((session) => {
      const ageMs = now - session.createdAt;
      const inactivityMs = now - session.lastActivityAt;
      
      const flags: string[] = [];
      
      // ACTIVE: <= 5 min since last activity
      if (inactivityMs <= 5 * 60 * 1000) {
        flags.push("ACTIVE");
      }
      
      // STALE: >= 2 min since last activity, no error
      if (inactivityMs >= 2 * 60 * 1000 && session.state !== "ERROR" && !session.lastError) {
        flags.push("STALE");
      }
      
      // ERROR: state is ERROR or lastError exists
      if (session.state === "ERROR" || session.lastError) {
        flags.push("ERROR");
      }
      
      // NEW: < 30 seconds since creation
      if (ageMs < 30 * 1000) {
        flags.push("NEW");
      }
      
      return {
        conversationId: session.conversationId,
        state: session.state,
        messageCount: session.messageCount,
        createdAt: session.createdAt,
        lastActivityAt: session.lastActivityAt,
        lastError: session.lastError,
        ageMs,
        flags,
      };
    });
    
    res.json(sessionsWithFlags);
  });

  return httpServer;
}
