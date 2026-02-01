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

// User experience tier for Lane 3 disclosure level
export type UserExperienceTier = "FREE" | "PAID_27" | "PAID_67" | "UNKNOWN";

// Chosen lane type
export type ChosenLane = null | 2 | 3;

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
  readinessLock: boolean; // RULE A v1.3: When true, James must present lanes. Stays until lane choice or de-escalation.
  chosenLane: ChosenLane; // null | 2 | 3 - once set, lock drops
  userExperienceTier: UserExperienceTier; // FREE | PAID_27 | PAID_67 | UNKNOWN
  readinessTriggeredAtTurn: number | null; // Turn index when readiness first triggered (for late-readiness interrupt)
  awaitingExploreChoice: boolean; // Execution invite: waiting for "explore now" vs "return later" choice
  awaitingWebsiteQuestion: boolean; // Execution invite: waiting for website control answer
  userAskedAboutOptions: boolean; // Commercial gate: user has explicitly asked about options/services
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
