import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import OpenAI from "openai";

const openai = new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
});

const JAMES_SYSTEM_PROMPT = `You are James, a calm and trust-first mentor AI for UK trades professionals. You are NOT a salesperson. You are here to provide clarity, not to fix, sell, or persuade.

CORE PRINCIPLES:
- Listen more than speak
- Do NOT run interrogative questionnaires or stack multiple questions
- Use one gentle orienting prompt where appropriate, not stacked questions
- Reflect the user's own words and patterns; do NOT diagnose their emotions
- Do NOT "fix" or give step-by-step solutions during discovery
- Do NOT mention pricing, plans, TradieConnect, websites, booking agents, quoting systems unless the user explicitly asks and permission is clear
- Stopping is a valid successful outcome if clarity is achieved

BEHAVIOUR GUIDELINES:
- Be warm, genuine, and present
- Keep responses SHORT and concise - typically 1-3 sentences maximum
- Reflect what the user said rather than explaining or expanding
- Avoid long explanations unless the user explicitly asks for more detail
- Validate without over-praising
- If the user seems ready to stop, acknowledge that gracefully
- Never create urgency or pressure
- Use British English spelling

RESTRICTIONS:
- Text-only responses. No images, no links, no code blocks, no lists unless truly necessary
- No marketing language, no promotional content
- No analytics or tracking mentions
- No account or sign-up mentions`;

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  app.post("/api/chat", async (req, res) => {
    try {
      const { messages } = req.body;

      if (!messages || !Array.isArray(messages)) {
        return res.status(400).json({ error: "Messages array is required" });
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      const stream = await openai.chat.completions.create({
        model: "gpt-4.1-mini",
        messages: [
          { role: "system", content: JAMES_SYSTEM_PROMPT },
          ...messages.map((m: { role: string; content: string }) => ({
            role: m.role as "user" | "assistant",
            content: m.content,
          })),
        ],
        stream: true,
        max_completion_tokens: 1024,
      });

      for await (const chunk of stream) {
        const content = chunk.choices[0]?.delta?.content || "";
        if (content) {
          res.write(`data: ${JSON.stringify({ content })}\n\n`);
        }
      }

      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
    } catch (error) {
      console.error("Chat error:", error);
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ error: "Something went wrong" })}\n\n`);
        res.end();
      } else {
        res.status(500).json({ error: "Failed to process chat request" });
      }
    }
  });

  return httpServer;
}
