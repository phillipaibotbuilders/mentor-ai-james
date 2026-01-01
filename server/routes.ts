import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import OpenAI from "openai";
import { readFileSync } from "fs";
import { join } from "path";
import { ConversationState, type ConversationStateType, type ConversationStateData } from "@shared/schema";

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

function setConversationState(conversationId: string, stateData: ConversationStateData): void {
  // Evict LRU entries if at capacity (before adding new)
  if (!conversationStates.has(conversationId) && conversationStates.size >= MAX_CONVERSATIONS) {
    evictLRU();
  }
  
  conversationStates.set(conversationId, {
    stateData,
    lastSeenTs: Date.now(),
  });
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

  EXIT: `STATE: EXIT
PURPOSE: End with dignity.
BEHAVIOUR: No persuasion. No salvage. No follow-up questions.
Give ONE respectful closing statement only.
This is a TERMINAL STATE.`,
};

// Allowed transitions map for NO REGRESSION RULE
const ALLOWED_TRANSITIONS: Record<ConversationStateType, ConversationStateType[]> = {
  OPENING_CONTRACT: [ConversationState.GROUNDING],
  GROUNDING: [ConversationState.REALITY_CAPTURE, ConversationState.EXIT],
  REALITY_CAPTURE: [ConversationState.AUTHORITY_CHECK, ConversationState.SYNTHESIS, ConversationState.EXIT],
  AUTHORITY_CHECK: [ConversationState.MENTOR_MODE],
  MENTOR_MODE: [ConversationState.SYNTHESIS],
  SYNTHESIS: [ConversationState.EXIT],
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

function detectAcceptance(content: string): boolean {
  const patterns = [
    /\b(yes|yeah|sure|ok|okay|please|send|email|whatsapp)\b/i,
    /sounds good/i,
    /go ahead/i,
    /i'd like/i,
    /interested/i,
  ];
  return patterns.some((p) => p.test(content));
}

function detectDecline(content: string): boolean {
  const patterns = [
    /\b(no|nope|nah|not now|later|pass|skip|decline)\b/i,
    /no thanks/i,
    /not interested/i,
    /maybe later/i,
  ];
  return patterns.some((p) => p.test(content));
}

function computeNextState(
  currentState: ConversationStateData,
  userMessage: string,
  allMessages: Array<{ role: string; content: string }>
): ConversationStateData {
  const content = userMessage.toLowerCase();
  let newState = { ...currentState };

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
      if (detectAcceptance(content) || detectDecline(content) || detectDisengagement(content)) {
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
    try {
      const { messages, conversationState, conversationId } = req.body;

      if (!messages || !Array.isArray(messages)) {
        return res.status(400).json({ error: "Messages array is required" });
      }

      if (!conversationId) {
        return res.status(400).json({ error: "conversationId is required" });
      }

      // Get or initialize server-side authoritative state (with TTL check)
      let stateData: ConversationStateData = getConversationState(conversationId) || {
        state: ConversationState.OPENING_CONTRACT,
        assetReviewed: false,
        commercialPatternVisible: false,
        realityCapturedBuckets: [],
      };

      const lastUserMessage = messages.filter((m: any) => m.role === "user").pop();
      if (lastUserMessage) {
        const prevState = stateData.state;
        stateData = computeNextState(stateData, lastUserMessage.content, messages);
        
        if (prevState !== stateData.state) {
          console.log(`[STATE TRANSITION] ${prevState} → ${stateData.state}`);
        } else {
          console.log(`[STATE] ${stateData.state} (no change)`);
        }
      }

      // Persist authoritative state server-side (with LRU eviction if needed)
      setConversationState(conversationId, stateData);

      const stateInstruction = STATE_INSTRUCTIONS[stateData.state];
      const systemPrompt = `${JAMES_DOCTRINE}\n\n---\nCURRENT STATE INSTRUCTION:\n${stateInstruction}`;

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
        max_completion_tokens: 320,
      });

      let content = response.choices[0]?.message?.content || "";
      
      // Apply NO SILENCE RULE safety net (except for EXIT state)
      if (stateData.state !== ConversationState.EXIT) {
        content = ensureNoSilence(content);
      }

      const delay = 900 + Math.random() * 900;
      await new Promise((resolve) => setTimeout(resolve, delay));

      return res.json({
        content,
        conversationState: stateData,
      });
    } catch (error: any) {
      console.error("Chat error:", error?.message);
      res.status(500).json({ error: "CHAT_FAILED", detail: String(error?.message || error) });
    }
  });

  return httpServer;
}
