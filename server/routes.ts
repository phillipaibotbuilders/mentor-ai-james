import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import OpenAI from "openai";
import { readFileSync } from "fs";
import { join } from "path";

const openai = new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
});

// Load James doctrine from file at startup
const JAMES_SYSTEM_PROMPT = readFileSync(
  join(process.cwd(), "james_doctrine.txt"),
  "utf-8"
);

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

      const allMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
        { role: "system", content: JAMES_SYSTEM_PROMPT },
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

      // Pacing delay to avoid instant-response uncanny valley (900-1800ms)
      const delay = 900 + Math.random() * 900;
      await new Promise((resolve) => setTimeout(resolve, delay));

      return res.json({ content: response.choices[0]?.message?.content });
    } catch (error: any) {
      console.error("Chat error:", error?.message);
      res.status(500).json({ error: "CHAT_FAILED", detail: String(error?.message || error) });
    }
  });

  return httpServer;
}
