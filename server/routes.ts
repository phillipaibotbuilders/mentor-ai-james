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

// DEBUG: Log doctrine info at startup
console.log("DOCTRINE LENGTH:", JAMES_SYSTEM_PROMPT.length);
console.log("FIRST 200 CHARS:", JAMES_SYSTEM_PROMPT.slice(0, 200));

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

      // DEBUG: Log prompt info before calling OpenAI
      const allMessages = [
        { role: "system", content: JAMES_SYSTEM_PROMPT },
        ...messages.map((m: { role: string; content: string }) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
      ];
      const totalChars = allMessages.reduce((sum, m) => sum + m.content.length, 0);
      console.log("DEBUG: Total prompt chars:", totalChars);
      console.log("DEBUG: Message count:", allMessages.length);

      // DEBUG: Temporarily disable streaming to test non-streaming response
      try {
        const response = await openai.chat.completions.create({
          model: "gpt-4.1-mini",
          messages: allMessages,
          stream: false,
          max_completion_tokens: 320,
        });
        
        console.log("DEBUG: OpenAI response received");
        console.log("DEBUG: Response content:", response.choices[0]?.message?.content?.slice(0, 100));
        
        // Return as JSON for debugging
        return res.json({ 
          content: response.choices[0]?.message?.content,
          debug: { totalChars, messageCount: allMessages.length }
        });
      } catch (openaiError: any) {
        console.error("DEBUG: OpenAI error object:", JSON.stringify(openaiError, null, 2));
        console.error("DEBUG: OpenAI error message:", openaiError?.message);
        console.error("DEBUG: OpenAI error status:", openaiError?.status);
        console.error("DEBUG: OpenAI error code:", openaiError?.code);
        throw openaiError;
      }
    } catch (error: any) {
      console.error("Chat error full object:", JSON.stringify(error, null, 2));
      console.error("Chat error message:", error?.message);
      res.status(500).json({ error: "Failed to process chat request", details: error?.message });
    }
  });

  return httpServer;
}
