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
  userMessage: string
): ConversationStateData {
  const content = userMessage.toLowerCase();
  let newState = { ...currentState };

  if (detectUrlInMessage(userMessage)) {
    newState.assetReviewed = true;
  }

  switch (currentState.state) {
    case ConversationState.OPENING_CONTRACT:
      newState.state = ConversationState.GROUNDING;
      break;

    case ConversationState.GROUNDING:
      if (detectDisengagement(content)) {
        newState.state = ConversationState.EXIT;
      } else if (detectBusinessFact(content)) {
        newState.state = ConversationState.REALITY_CAPTURE;
      }
      break;

    case ConversationState.REALITY_CAPTURE:
      if (detectAuthorityInvitation(content)) {
        newState.state = ConversationState.AUTHORITY_CHECK;
      } else if (newState.assetReviewed && detectBusinessFact(content)) {
        newState.state = ConversationState.SYNTHESIS;
      }
      break;

    case ConversationState.AUTHORITY_CHECK:
      newState.state = ConversationState.MENTOR_MODE;
      break;

    case ConversationState.MENTOR_MODE:
      newState.state = ConversationState.SYNTHESIS;
      break;

    case ConversationState.SYNTHESIS:
      if (detectAcceptance(content) || detectDecline(content) || detectDisengagement(content)) {
        newState.state = ConversationState.EXIT;
      }
      break;

    case ConversationState.EXIT:
      break;
  }

  return newState;
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  app.post("/api/chat", async (req, res) => {
    try {
      const { messages, conversationState } = req.body;

      if (!messages || !Array.isArray(messages)) {
        return res.status(400).json({ error: "Messages array is required" });
      }

      let stateData: ConversationStateData = conversationState || {
        state: ConversationState.OPENING_CONTRACT,
        assetReviewed: false,
        realityCapturedBuckets: [],
      };

      const lastUserMessage = messages.filter((m: any) => m.role === "user").pop();
      if (lastUserMessage) {
        const prevState = stateData.state;
        stateData = computeNextState(stateData, lastUserMessage.content);
        
        if (prevState !== stateData.state) {
          console.log(`[STATE TRANSITION] ${prevState} → ${stateData.state}`);
        } else {
          console.log(`[STATE] ${stateData.state} (no change)`);
        }
      }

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

      const delay = 900 + Math.random() * 900;
      await new Promise((resolve) => setTimeout(resolve, delay));

      return res.json({
        content: response.choices[0]?.message?.content,
        conversationState: stateData,
      });
    } catch (error: any) {
      console.error("Chat error:", error?.message);
      res.status(500).json({ error: "CHAT_FAILED", detail: String(error?.message || error) });
    }
  });

  return httpServer;
}
