import { useState, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Send } from "lucide-react";
import { ConversationState, type ConversationStateData } from "@shared/schema";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
}

const CANONICAL_OPENING = `I'll keep this straightforward and practical.

This conversation is about helping you get clearer on what's actually happening in your business — what's costing you time or money, and what's genuinely working.

I'm not here to sell you anything or push an agenda. If we ever talk about options, it will only be because they directly relate to what you're dealing with.

Take this at your pace — there's no right answer.

To get us started properly:

what part of running your trade is taking the most out of you right now?`;

function generateConversationId(): string {
  return crypto.randomUUID();
}

function getOrCreateConversationId(): string {
  const stored = localStorage.getItem("jamesConversationId");
  if (stored) return stored;
  const newId = generateConversationId();
  localStorage.setItem("jamesConversationId", newId);
  return newId;
}

function TypingIndicator() {
  return (
    <div className="flex justify-start mb-4" aria-label="Assistant is typing">
      <div className="max-w-[85%] md:max-w-[75%] rounded-2xl rounded-tl-sm px-4 py-3 bg-muted">
        <div className="flex gap-1.5 items-center h-6">
          <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-pulse" style={{ animationDelay: "0ms" }} />
          <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-pulse" style={{ animationDelay: "150ms" }} />
          <span className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-pulse" style={{ animationDelay: "300ms" }} />
        </div>
      </div>
    </div>
  );
}

function MessageBubble({ message, isOpening }: { message: Message; isOpening?: boolean }) {
  const isUser = message.role === "user";
  
  return (
    <div 
      className={`flex ${isUser ? "justify-end" : "justify-start"} mb-4`}
      role="article"
      aria-label={`${isUser ? "Your" : "James's"} message`}
    >
      <div 
        className={`
          max-w-[80%] md:max-w-[70%] rounded-2xl px-4 py-3 leading-relaxed
          ${isUser 
            ? "rounded-tr-sm bg-primary text-primary-foreground" 
            : `rounded-tl-sm bg-muted text-foreground ${isOpening ? "border-l-4 border-primary" : ""}`
          }
        `}
      >
        <p className="text-base whitespace-pre-wrap">{message.content}</p>
      </div>
    </div>
  );
}

export default function Chat() {
  const [conversationId] = useState<string>(() => getOrCreateConversationId());
  const [messages, setMessages] = useState<Message[]>([
    {
      id: "opening",
      role: "assistant",
      content: CANONICAL_OPENING,
    },
  ]);
  const [conversationState, setConversationState] = useState<ConversationStateData>({
    state: ConversationState.OPENING_CONTRACT,
    assetReviewed: false,
    commercialPatternVisible: false,
    realityCapturedBuckets: [],
    overviewOffered: false,
    overviewAccepted: false,
    openingDelivered: false,
    awaitingOverviewConsent: false,
  });
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const [userHasScrolled, setUserHasScrolled] = useState(false);

  const scrollToBottom = () => {
    if (!userHasScrolled) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isLoading]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  // Session restore on mount
  useEffect(() => {
    async function restoreSession() {
      try {
        const res = await fetch(`/api/session/${conversationId}`);
        const data = await res.json();
        
        if (data.found && data.messages && data.messages.length > 0) {
          setMessages(data.messages.map((m: { role: string; content: string }, i: number) => ({
            id: `restored-${i}`,
            role: m.role as "user" | "assistant",
            content: m.content,
          })));
          setConversationState(data.stateData);
        }
      } catch (e) {
        // Session restore failed, continue with fresh session
        console.log("Session restore skipped:", e);
      }
    }
    restoreSession();
  }, [conversationId]);

  const handleScroll = () => {
    if (!messagesContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = messagesContainerRef.current;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 100;
    setUserHasScrolled(!isAtBottom);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    
    const trimmedInput = input.trim();
    if (!trimmedInput || isLoading) return;

    // Allow continued conversation even after EXIT state

    const userMessage: Message = {
      id: `user-${Date.now()}`,
      role: "user",
      content: trimmedInput,
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsLoading(true);
    setUserHasScrolled(false);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [...messages, userMessage].map((m) => ({
            role: m.role,
            content: m.content,
          })),
          conversationState,
          conversationId,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error("System error: " + (data.detail || response.statusText));
      }

      if (data.conversationState) {
        setConversationState(data.conversationState);
      }

      if (data.content) {
        setMessages((prev) => [
          ...prev,
          {
            id: `assistant-${Date.now()}`,
            role: "assistant",
            content: data.content,
          },
        ]);
      }
      setIsLoading(false);
    } catch (error: any) {
      console.error("Error:", error);
      setMessages((prev) => [
        ...prev,
        {
          id: `error-${Date.now()}`,
          role: "assistant",
          content: error?.message || "System error: Something went wrong",
        },
      ]);
      setIsLoading(false);
    }

    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    const textarea = e.target;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
  };

  return (
    <main className="flex flex-col min-h-screen bg-background">
      <header className="h-16 flex items-center justify-center px-4 border-b bg-background sticky top-0 z-50">
        <div className="max-w-3xl w-full">
          <h1 className="text-xl font-semibold text-foreground" data-testid="text-header-title">
            James Discovery Conversation
          </h1>
          <p className="text-xs text-muted-foreground">A space for clarity at your pace</p>
        </div>
      </header>

      <div 
        ref={messagesContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-6 md:py-8 scroll-smooth"
        aria-live="polite"
        aria-label="Conversation messages"
      >
        <div className="max-w-3xl mx-auto">
          {messages.map((message, index) => (
            <MessageBubble 
              key={message.id} 
              message={message}
              isOpening={index === 0 && message.role === "assistant"}
            />
          ))}
          {isLoading && <TypingIndicator />}
          <div ref={messagesEndRef} />
        </div>
      </div>

      <div className="sticky bottom-0 px-4 py-4 border-t bg-background shadow-sm">
        <form 
          onSubmit={handleSubmit} 
          className="max-w-3xl mx-auto flex gap-2 items-end"
        >
          <Textarea
            ref={textareaRef}
            value={input}
            onChange={handleTextareaChange}
            onKeyDown={handleKeyDown}
            placeholder="Type your message..."
            className="flex-1 rounded-2xl px-4 py-3 resize-none min-h-[48px] max-h-[160px] text-base focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            rows={1}
            aria-label="Type your message"
            data-testid="input-message"
            disabled={isLoading}
          />
          <Button
            type="submit"
            size="icon"
            className="rounded-full shrink-0"
            disabled={!input.trim() || isLoading}
            aria-label="Send message"
            data-testid="button-send"
          >
            <Send className="w-4 h-4" />
          </Button>
        </form>
      </div>
    </main>
  );
}
