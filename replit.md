# James Discovery Conversation

## Overview

A zero-friction public web chat application designed for UK trades professionals. The app features "James," a calm, trust-first mentor AI that provides clarity through conversation without any sales pressure, account requirements, or sign-up friction. The application is text-only, mobile-first, and prioritizes accessibility and trust-building through minimal, calm UI design.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend Architecture
- **Framework**: React 18 with TypeScript
- **Routing**: Wouter (lightweight React router)
- **State Management**: TanStack React Query for server state
- **Styling**: Tailwind CSS with shadcn/ui components (New York style)
- **Design System**: Material Design 3 principles emphasizing calm, accessible communication
- **Build Tool**: Vite with React plugin

The frontend follows a single-page chat interface pattern with message bubbles, typing indicators, and a fixed input area. The UI is intentionally minimal to maintain focus on the conversation.

### Backend Architecture
- **Runtime**: Node.js with Express
- **Language**: TypeScript (ESM modules)
- **API Pattern**: REST endpoints with Server-Sent Events (SSE) for streaming chat responses
- **Entry Point**: `server/index.ts` registers routes and serves static files

Key routes:
- `POST /api/chat` - Main chat endpoint that streams AI responses via SSE

### Data Storage
- **ORM**: Drizzle ORM with PostgreSQL dialect
- **Schema Location**: `shared/schema.ts` for shared types between client and server
- **Current State**: In-memory storage for user sessions; database schema defined but conversation state kept in browser memory per product requirements

### AI Integration
- **Provider**: OpenAI API via Replit AI Integrations
- **Configuration**: Server-side API key stored in environment variables (`AI_INTEGRATIONS_OPENAI_API_KEY`)
- **System Prompt**: Master James Doctrine loaded from `james_doctrine.txt` + state-specific instructions
- **Role & Platform Awareness**: James as trader's mentor with explicit loyalty to trader over platform
  - TradieConnect awareness is limited and pull-only (never pushed)
  - Conflict rule: trader wellbeing > platform convenience
- **Behaviour Preservation Brief v1.0**: Canonical locked constraint
  - No first-person modelling, no "what would you do?"
  - Refusals delivered verbatim, no softening
  - James becomes MORE constrained under pressure
  - Escalation to Founder on any uncertainty
- **Memory & Continuity Doctrine v1.0**: Statelessness explanation handler
  - Triggers on memory-related keywords (remember, last time, you forgot, etc.)
  - Returns canonical statelessness explanation (near-verbatim)
  - Free is never implied insufficient; memory framed as responsibility-bearing
- **Upgrade Discussion Eligibility Rule v2.3**: Boolean gate for paid-tier mentions
  - ALLOW = CONDITION_3 AND (CONDITION_1 OR CONDITION_2)
  - CONDITION_1: real-world pressure/stakes present
  - CONDITION_2: clarity/boundary moment occurred
  - CONDITION_3: user signals desire for more
  - v2.2 Authority Clarifications: DESCRIBE ≠ RECOMMEND, "IF THE CAP FITS" rule
  - v2.3 Invitational Phrase (LOCKED): "If you want, I can explain what that version adds — you decide whether it's relevant to you."
  - Invitational phrase eligible only when: eligibility TRUE + cap fits + continued interest
  - When eligible, James can factually describe free vs paid differences
  - When cap fits, James MUST acknowledge paid is viable option (neutral, optional)
  - UK English Language Standard (MANDATORY): British spellings only (organisation, behaviour, etc.)
  - Paid Version Capability Payload: bounded, factual, verbatim constant (no pricing, no adjectives, no urgency)
  - Behaviour-Led Refusals: Decision substitution, certainty demands, urgency pressure (no policy narration)
  - Discovery-First Mode: Context must be established (trade, team, situation, pressure) before offering guidance
  - TradieConnect Comparison & Recommendation: Requires discovery complete + system needs named + alternatives described before eligible
  - Boundary Explanation (MANDATORY): All refusals must explicitly name the reason (insufficient clarity, decision ownership protection, or approach mismatch)
  - Canonical Close (ALWAYS ON): Every conversation end must acknowledge, return ownership, and leave door open without pressure
  - Exit Intent Detection (SERVER-AUTHORITATIVE): Detects "thanks that's all", "I'm done", "cheers", "bye", etc. and forces canonical close
  - Post-Generation Validation: Canonical close validated for no questions, no offers; regenerates if failed; hardcoded fallback if retry fails
  - Execution Invite Handler: Detects explicit implementation requests, names TradieConnect once as "doing arm", bypasses clarification loops
  - Logging: [MEMORY_EXPLANATION_TRIGGERED], [PAID_TIER_GATE], [DECISION_SUBSTITUTION_REFUSAL], [CERTAINTY_DEMAND_REFUSAL], [URGENCY_PRESSURE_REFUSAL], [DISCOVERY_CONTEXT], [DISCOVERY_REDIRECT], [TRADIECONNECT_ELIGIBILITY], [EXIT_INTENT_DETECTED], [CANONICAL_CLOSE_VALIDATION_FAILED], [CANONICAL_CLOSE_FALLBACK], [CANONICAL_CLOSE_DELIVERED], [EXECUTION_INVITE_DETECTED], [EXECUTION_INVITE_RESPONSE], [CAP_FITS_TRIGGERED], [INVITATIONAL_PHRASE_ELIGIBLE], [PAID_CAPABILITY_PAYLOAD_DELIVERED], [MKT_STATUS]
- **MKT v1.1 — Minimum Knowledge Threshold (TRADES)**: Constitutional knowledge gate
  - James cannot comment on systems, structure, hiring, spend, or TradieConnect until all domains satisfied
  - Required domains: back office reality, shop window, decision pressure, integration status
  - Integration Axiom: Before adding people/spend/tools/complexity, must test if existing elements are integrated
  - Prohibitions: Never assume hiring needed, tools missing, growth desired, or structure beneficial
  - Hiring/Help Clause: When raised, may state integration vs addition uncertainty (no stronger direction)
  - TradieConnect may be explained only if: MKT v1.1 met + integration gaps acknowledged + trader asks about structure/options
  - Status flags: MKT NOT MET (questions only), MKT DEFERRED (pause offered), MKT MET (thinking support allowed)
- **Response Format**: JSON (non-streaming) with pacing delay (900-1800ms)
- **Conversation State Machine**: Deterministic 7-state flow enforced per conversation
  - States: OPENING_CONTRACT → GROUNDING → REALITY_CAPTURE → AUTHORITY_CHECK → MENTOR_MODE → SYNTHESIS → EXIT
  - State persisted in frontend, sent with each request
  - Transitions detected via pattern matching on user messages (business facts, authority invitation, URLs, disengagement)
- **RULE A — The Readiness Lock (v1.2)**: Lane-resolution gate buying intent detection
  - James Core Behaviour Doctrine — Readiness Response Pattern (v1.0)
  - Triggers on pain + (willingness to pay OR request for solution)
  - Lock persists until lane choice or de-escalation (no decay)
  - De-escalation detection ("forget it", "just browsing") drops lock immediately with same-turn guard
  - Lane choice detection: Lane 2 (Mentor £27/£67/month) vs Lane 3 (TradieConnect ~£2k execution)
  - Violation detection logs [RULE_A_VIOLATION] with re-generation on failure
  - Experience-tiered TradieConnect hand-off with disclosure levels (FREE/PAID_27/PAID_67/UNKNOWN)
  - Violation detection uses interrogative sentence analysis with lane choice question whitelist
  - Operator escape hatch fallback applied on Rule A violations

### Project Structure
```
├── client/           # React frontend
│   ├── src/
│   │   ├── components/ui/  # shadcn/ui components
│   │   ├── pages/          # Route components
│   │   ├── hooks/          # Custom React hooks
│   │   └── lib/            # Utilities and query client
├── server/           # Express backend
│   ├── routes.ts     # API route definitions
│   ├── storage.ts    # Data storage abstraction
│   └── replit_integrations/  # AI helper modules
├── shared/           # Shared types and schemas
└── migrations/       # Drizzle database migrations
```

### Key Design Decisions
1. **No Authentication**: Product requirement for zero friction - no accounts, sign-in, or email capture
2. **Text-Only Chat**: No image generation, canvas, web browsing, or tool calling
3. **Streaming Responses**: SSE used for real-time AI response streaming
4. **Mobile-First**: Responsive design prioritizing Android mobile browsers
5. **Canonical Opening**: First assistant message is always the exact trust-building contract text

## External Dependencies

### AI Services
- **OpenAI API**: Chat completions via Replit AI Integrations proxy
  - Base URL: `AI_INTEGRATIONS_OPENAI_BASE_URL`
  - API Key: `AI_INTEGRATIONS_OPENAI_API_KEY`

### Database
- **PostgreSQL**: Connection via `DATABASE_URL` environment variable
- **Drizzle Kit**: Database migrations and schema push (`npm run db:push`)

### Key NPM Packages
- `openai` - OpenAI API client
- `drizzle-orm` / `drizzle-zod` - Database ORM and schema validation
- `express` - HTTP server framework
- `@tanstack/react-query` - Data fetching and caching
- `wouter` - Client-side routing
- `tailwindcss` - Utility-first CSS
- Radix UI primitives - Accessible component foundations

### Environment Variables Required
- `DATABASE_URL` - PostgreSQL connection string
- `AI_INTEGRATIONS_OPENAI_API_KEY` - OpenAI API key
- `AI_INTEGRATIONS_OPENAI_BASE_URL` - OpenAI API base URL