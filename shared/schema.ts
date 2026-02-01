import { sql } from "drizzle-orm";
import { pgTable, text, varchar } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// ============================================================================
// TRADER STATE (Simplified 3-state model)
// ============================================================================
export type TraderState = "Discovery" | "GutCheck" | "Verified";

// Conversation state enum for James state machine (internal flow)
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

// ============================================================================
// SESSION MODEL
// ============================================================================

// Feature flags (per-session, derived from tier)
export interface FeatureFlags {
  quote_drafting: boolean;     // paid + enabled
  continuity_enabled: boolean; // memory on/off
}

// Discovery state
export interface DiscoveryState {
  buckets_captured: number;    // integer count
  discovery_complete: boolean; // derived: buckets_captured >= 2
}

// Conversation state with flags
export interface ConversationStateData {
  // Core state
  state: ConversationStateType;
  trader_state: TraderState;
  
  // Feature flags
  feature_flags: FeatureFlags;
  
  // Discovery tracking
  discovery: DiscoveryState;
  
  // Commercial gate
  userAskedAboutOptions: boolean;
  
  // Legacy/internal flags (to be migrated)
  assetReviewed: boolean;
  commercialPatternVisible: boolean;
  realityCapturedBuckets: string[]; // deprecated: use discovery.buckets_captured
  overviewOffered: boolean;
  overviewAccepted: boolean;
  openingDelivered: boolean;
  awaitingOverviewConsent: boolean;
  readinessLock: boolean;
  chosenLane: ChosenLane;
  userExperienceTier: UserExperienceTier;
  readinessTriggeredAtTurn: number | null;
  awaitingExploreChoice: boolean;
  awaitingWebsiteQuestion: boolean;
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
