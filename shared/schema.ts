import { sql } from "drizzle-orm";
import { pgTable, text, varchar } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// Conversation state enum for James state machine
export const ConversationState = {
  OPENING_CONTRACT: "OPENING_CONTRACT",
  GROUNDING: "GROUNDING",
  REALITY_CAPTURE: "REALITY_CAPTURE",
  AUTHORITY_CHECK: "AUTHORITY_CHECK",
  MENTOR_MODE: "MENTOR_MODE",
  SYNTHESIS: "SYNTHESIS",
  POST_OVERVIEW_QA: "POST_OVERVIEW_QA",
  EXIT: "EXIT",
} as const;

export type ConversationStateType = typeof ConversationState[keyof typeof ConversationState];

// Conversation state with flags
export interface ConversationStateData {
  state: ConversationStateType;
  assetReviewed: boolean;
  commercialPatternVisible: boolean;
  realityCapturedBuckets: string[];
  overviewOffered: boolean;
  overviewAccepted: boolean;
  openingDelivered: boolean; // Sticky flag: opening contract sent only once
  awaitingOverviewConsent: boolean; // Consent gating: true after overview offer, false after accept/decline
  readinessLock: boolean; // RULE A: When true, James must present lanes, no more clarification
}

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
});

export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  password: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
