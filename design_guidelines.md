# Design Guidelines: James Discovery Conversation

## Design Approach

**Selected System**: Material Design 3 with emphasis on calm, accessible communication
**Rationale**: Chat interfaces prioritize readability, clear hierarchy, and trust-building. Material Design's elevation system and focus on typography creates natural conversation flow while maintaining professional credibility for UK trades audience.

**Core Principles**:
- Conversation clarity over visual flourish
- Trust through simplicity and consistency
- Mobile-first responsive design
- Accessibility as non-negotiable baseline

---

## Typography System

**Font Family**: 
- Primary: Inter or System UI Stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`)
- Ensures native feel and optimal rendering on all devices

**Scale**:
- Page title/header: `text-xl font-semibold` (20px)
- User messages: `text-base font-normal` (16px)
- Assistant messages: `text-base font-normal` (16px)
- Input placeholder: `text-sm` (14px)
- Timestamps/metadata: `text-xs` (12px)

**Line Height**: Use `leading-relaxed` (1.625) for all message content to enhance readability during longer conversations

---

## Layout System

**Spacing Primitives**: Use Tailwind units of **2, 3, 4, 6, 8**
- Micro spacing: `p-2, gap-2` (8px) - between related elements
- Component spacing: `p-4, gap-4` (16px) - default container padding
- Section spacing: `p-6, gap-6` (24px) - between major UI sections
- Generous spacing: `p-8` (32px) - outer container margins

**Container Structure**:
```
- Max-width: `max-w-3xl` (768px) for optimal reading on desktop
- Mobile: Full width with `px-4` side padding
- Chat viewport: `min-h-screen` with flex column layout
- Messages area: `flex-1` with `overflow-y-auto`
- Input area: Fixed at bottom, `sticky bottom-0`
```

**Grid**: Not applicable - single column conversation flow

---

## Component Library

### 1. **Chat Container**
- Full viewport height layout: `flex flex-col min-h-screen`
- Header: Minimal branding/title with `py-4 px-4 border-b`
- Messages area: `flex-1 overflow-y-auto px-4 py-6`
- Input area: `px-4 py-4 border-t`

### 2. **Message Bubbles**

**User Messages** (right-aligned):
- Container: `flex justify-end mb-4`
- Bubble: `max-w-[80%] md:max-w-[70%] rounded-2xl rounded-tr-sm px-4 py-3`
- Text alignment: `text-left` (never center-align message content)

**Assistant Messages** (left-aligned):
- Container: `flex justify-start mb-4`
- Bubble: `max-w-[85%] md:max-w-[75%] rounded-2xl rounded-tl-sm px-4 py-3`
- Opening contract message: Add `border-l-4` for visual emphasis

### 3. **Input Component**
```
- Outer container: `flex gap-2 items-end`
- Textarea: `flex-1 rounded-2xl px-4 py-3 resize-none` with `rows="1"` and `max-height` constraint
- Auto-resize on input up to 5 lines max
- Send button: `rounded-full p-3` with icon (40x40px touch target)
```

### 4. **Header**
- Simple text branding: "James Discovery Conversation" 
- No navigation needed
- Optional small subtitle: "A space for clarity at your pace"
- Height: `h-16` for consistent mobile header

### 5. **Empty State**
- Center-aligned welcome message before first interaction
- Subtle instructional text: "Type your message below to begin"
- Use `flex items-center justify-center` in messages area

### 6. **Loading Indicator**
- Minimal typing indicator: Three animated dots in assistant message bubble
- Position: Left-aligned like assistant messages
- Animation: Gentle fade pulse, not bounce

---

## Interaction Patterns

**Message Send**:
- Enter key sends (Shift+Enter for new line)
- Send button disabled when input empty
- Clear input immediately on send
- Smooth scroll to latest message

**Typing Indicator**:
- Appears immediately when assistant is generating response
- Replaces with actual message when complete
- No skeleton screens or placeholders

**Auto-scroll**:
- Automatically scroll to bottom on new messages
- Preserve scroll position if user has scrolled up to read history

**Focus Management**:
- Input auto-focused on page load
- Return focus to input after sending message
- Ensure keyboard users can navigate all interactive elements

---

## Responsive Behavior

**Mobile (< 768px)**:
- Message bubbles: `max-w-[85%]`
- Padding: `px-4` throughout
- Input height adapts to content
- Ensure 16px font size minimum to prevent iOS zoom

**Tablet/Desktop (≥ 768px)**:
- Center container with `max-w-3xl mx-auto`
- Message bubbles: `max-w-[70%]` for better readability
- More generous spacing: `py-8` in messages area

---

## Accessibility Requirements

**Semantic HTML**:
- `<main>` for chat container
- `<article>` for each message with `role="article"`
- `<form>` for input area
- Proper heading hierarchy (`<h1>` for page title)

**ARIA Labels**:
- Input: `aria-label="Type your message"`
- Send button: `aria-label="Send message"`
- Messages: `aria-label="User message"` or `aria-label="Assistant message"`

**Keyboard Navigation**:
- All interactive elements focusable via Tab
- Visible focus indicators: `focus:ring-2 focus:ring-offset-2`
- Enter to send, Escape to clear input (optional)

**Screen Reader Support**:
- Announce new messages with `aria-live="polite"` region
- Clear distinction between user and assistant messages

---

## Visual Restraint

**No Animations** except:
- Typing indicator subtle pulse
- Smooth scroll behavior: `scroll-smooth`
- Message appear: Simple fade-in (optional, 200ms max)

**Forbidden Elements**:
- No marketing fluff or promotional content
- No popups, modals, or overlays
- No analytics widgets or trackers
- No account prompts or email captures
- No avatars or profile images (keeps focus on conversation content)

**Shadow Usage**:
- Minimal elevation: `shadow-sm` on input area only
- No shadows on message bubbles (keeps interface flat and calm)

---

## Images

**No images required** for this application. The interface is purely text-based conversation. The trust and calm aesthetic is achieved through typography, spacing, and restrained visual treatment rather than imagery.

If branding requires a small logo, place it in the header at `h-8 w-auto` maximum size, left-aligned with page title.