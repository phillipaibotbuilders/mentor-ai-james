import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ArrowLeft, MessageSquare, Clock, ChevronRight } from "lucide-react";
import { Link } from "wouter";

interface TranscriptSummary {
  conversationId: string;
  filename: string;
  createdAt: string;
  modifiedAt: string;
  messageCount: number;
  firstMessage: string;
  lastState: string;
}

interface TranscriptEntry {
  timestamp: string;
  role: "user" | "james";
  content: string;
  state: string;
}

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getStateBadgeVariant(state: string): "default" | "secondary" | "outline" {
  if (state === "EXIT") return "secondary";
  if (state === "POST_OVERVIEW_QA" || state === "SYNTHESIS") return "default";
  return "outline";
}

export default function Admin() {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: transcripts = [], isLoading: listLoading } = useQuery<TranscriptSummary[]>({
    queryKey: ["/api/transcripts"],
  });

  const { data: transcript, isLoading: detailLoading } = useQuery<TranscriptEntry[]>({
    queryKey: ["/api/transcripts", selectedId],
    queryFn: async () => {
      const res = await fetch(`/api/transcripts/${selectedId}`);
      if (!res.ok) throw new Error("Failed to fetch transcript");
      return res.json();
    },
    enabled: !!selectedId,
  });

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="flex items-center gap-4 px-4 py-3">
          <Link href="/">
            <Button variant="ghost" size="icon" data-testid="button-back-home">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <h1 className="text-lg font-medium">Founder Admin - Transcripts</h1>
        </div>
      </header>

      <main className="p-4">
        {selectedId ? (
          <div className="space-y-4">
            <Button
              variant="ghost"
              onClick={() => setSelectedId(null)}
              className="gap-2"
              data-testid="button-back-to-list"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to list
            </Button>

            <Card>
              <CardHeader>
                <CardTitle className="text-base font-medium">
                  Conversation: {selectedId}
                </CardTitle>
              </CardHeader>
              <CardContent>
                {detailLoading ? (
                  <p className="text-muted-foreground">Loading transcript...</p>
                ) : transcript && transcript.length > 0 ? (
                  <ScrollArea className="h-[70vh]">
                    <div className="space-y-4 pr-4">
                      {transcript.map((entry, idx) => (
                        <div
                          key={idx}
                          className={`flex flex-col gap-1 ${
                            entry.role === "james" ? "items-start" : "items-end"
                          }`}
                          data-testid={`transcript-entry-${idx}`}
                        >
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <span className="font-medium">
                              {entry.role === "james" ? "James" : "User"}
                            </span>
                            <Badge variant="outline" className="text-xs">
                              {entry.state}
                            </Badge>
                            <span>{formatDate(entry.timestamp)}</span>
                          </div>
                          <div
                            className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                              entry.role === "james"
                                ? "bg-muted"
                                : "bg-primary text-primary-foreground"
                            }`}
                          >
                            {entry.content}
                          </div>
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                ) : (
                  <p className="text-muted-foreground">No entries found</p>
                )}
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-medium">All Conversations</h2>
              <Badge variant="secondary" data-testid="badge-transcript-count">
                {transcripts.length} transcript{transcripts.length !== 1 ? "s" : ""}
              </Badge>
            </div>

            {listLoading ? (
              <p className="text-muted-foreground">Loading transcripts...</p>
            ) : transcripts.length === 0 ? (
              <Card>
                <CardContent className="py-8 text-center text-muted-foreground">
                  No transcripts yet. Conversations are saved when they reach EXIT state.
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-2">
                {transcripts.map((t) => (
                  <Card
                    key={t.conversationId}
                    className="hover-elevate cursor-pointer"
                    onClick={() => setSelectedId(t.conversationId)}
                    data-testid={`card-transcript-${t.conversationId}`}
                  >
                    <CardContent className="flex items-center justify-between gap-4 py-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-sm truncate">
                            {t.conversationId}
                          </span>
                          <Badge variant={getStateBadgeVariant(t.lastState)}>
                            {t.lastState}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                          <span className="flex items-center gap-1">
                            <MessageSquare className="h-3 w-3" />
                            {t.messageCount} messages
                          </span>
                          <span className="flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {formatDate(t.modifiedAt)}
                          </span>
                        </div>
                        {t.firstMessage && (
                          <p className="mt-1 text-sm text-muted-foreground truncate">
                            {t.firstMessage}...
                          </p>
                        )}
                      </div>
                      <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
