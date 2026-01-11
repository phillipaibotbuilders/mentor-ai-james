export type PolicyResult =
  | { ok: true; text: string }
  | { ok: false; reason: string; repairPrompt: string };

const FORBIDDEN_PATTERNS: Array<{ name: string; re: RegExp }> = [
  // Scripts/messages (customer texts/emails/whatsapp)
  { name: "message_script", re: /\b(subject:|dear\s|kind regards|yours sincerely|whatsapp|text message|sms|email)\b/i },
  // Explicit "here's a script/template"
  { name: "template_script", re: /\b(template|copy(?:\s|-)?paste|script|message you can send)\b/i },
  // Step-by-step / plans / checklists
  { name: "steps_plan", re: /\b(step\s*1|step-by-step|steps:|checklist|plan:|roadmap)\b/i },
  // Report-like structure
  { name: "report_output", re: /\b(executive summary|report|findings|recommendations|conclusion)\b/i },
  // "Final answer / done" closure posture
  { name: "completion_posture", re: /\b(final answer|in conclusion|to wrap up|you should do)\b/i },
];

export function evaluateJamesOutput(text: string): PolicyResult {
  const trimmed = (text || "").trim();

  for (const p of FORBIDDEN_PATTERNS) {
    if (p.re.test(trimmed)) {
      return {
        ok: false,
        reason: `Forbidden output detected: ${p.name}`,
        repairPrompt:
          "You are James (Thought-Led AI). You must not produce scripts, messages, plans, step-by-step actions, checklists, or reports. " +
          "Rewrite your response to stay in thought-led mode: clarify, challenge, stabilise. " +
          "Ask ONE sharp question that reduces cognitive load. Keep it calm and practical.",
      };
    }
  }

  return { ok: true, text: trimmed };
}
