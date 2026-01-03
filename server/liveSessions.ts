export interface LiveSessionState {
  conversationId: string;
  state: string;
  messageCount: number;
  createdAt: number;
  lastActivityAt: number;
  lastError?: string;
}

const sessions = new Map<string, LiveSessionState>();

export function upsertSession({
  conversationId,
  state,
  messageCount,
  lastError,
}: {
  conversationId: string;
  state?: string;
  messageCount?: number;
  lastError?: string;
}): void {
  const now = Date.now();
  const existing = sessions.get(conversationId);

  if (existing) {
    sessions.set(conversationId, {
      ...existing,
      ...(state !== undefined && { state }),
      ...(messageCount !== undefined && { messageCount }),
      ...(lastError !== undefined && { lastError }),
      lastActivityAt: now,
    });
  } else {
    sessions.set(conversationId, {
      conversationId,
      state: state ?? "UNKNOWN",
      messageCount: messageCount ?? 0,
      createdAt: now,
      lastActivityAt: now,
      ...(lastError !== undefined && { lastError }),
    });
  }
}

export function incrementMessageCount(conversationId: string): void {
  const existing = sessions.get(conversationId);
  if (existing) {
    sessions.set(conversationId, {
      ...existing,
      messageCount: existing.messageCount + 1,
      lastActivityAt: Date.now(),
    });
  }
}

export function markError(conversationId: string, error: string): void {
  const existing = sessions.get(conversationId);
  if (existing) {
    sessions.set(conversationId, {
      ...existing,
      state: "ERROR",
      lastError: error,
      lastActivityAt: Date.now(),
    });
  } else {
    upsertSession({ conversationId, state: "ERROR", lastError: error });
  }
}

export function listSessions(): LiveSessionState[] {
  return Array.from(sessions.values()).sort(
    (a, b) => b.lastActivityAt - a.lastActivityAt
  );
}

export function getSession(conversationId: string): LiveSessionState | undefined {
  return sessions.get(conversationId);
}
