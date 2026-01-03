import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ArrowLeft, MessageSquare, Clock, ChevronRight, BarChart3, Users, TrendingUp, Radio, AlertCircle, Zap, Timer } from "lucide-react";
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

interface AnalyticsData {
  totalConversations: number;
  activeConversations: number;
  stateDistribution: Record<string, number>;
  avgMessagesPerConversation: number;
  conversationsByDay: Record<string, number>;
}

interface LiveSession {
  conversationId: string;
  state: string;
  messageCount: number;
  createdAt: number;
  lastActivityAt: number;
  lastError?: string;
  ageMs: number;
  flags: string[];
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

function AnalyticsTab() {
  const { data: analytics, isLoading } = useQuery<AnalyticsData>({
    queryKey: ["/api/analytics"],
  });

  if (isLoading) {
    return <p className="text-muted-foreground p-4">Loading analytics...</p>;
  }

  if (!analytics) {
    return <p className="text-muted-foreground p-4">Failed to load analytics</p>;
  }

  const stateEntries = Object.entries(analytics.stateDistribution).sort((a, b) => b[1] - a[1]);
  const dayEntries = Object.entries(analytics.conversationsByDay)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-7);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <MessageSquare className="h-4 w-4" />
              Total Conversations
            </div>
            <p className="text-2xl font-semibold mt-1" data-testid="stat-total">
              {analytics.totalConversations}
            </p>
          </CardContent>
        </Card>
        
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <Users className="h-4 w-4" />
              Active Sessions
            </div>
            <p className="text-2xl font-semibold mt-1" data-testid="stat-active">
              {analytics.activeConversations}
            </p>
          </CardContent>
        </Card>
        
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <TrendingUp className="h-4 w-4" />
              Avg Messages
            </div>
            <p className="text-2xl font-semibold mt-1" data-testid="stat-avg">
              {analytics.avgMessagesPerConversation}
            </p>
          </CardContent>
        </Card>
        
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <BarChart3 className="h-4 w-4" />
              End States
            </div>
            <p className="text-2xl font-semibold mt-1" data-testid="stat-states">
              {stateEntries.length}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Exit State Distribution</CardTitle>
        </CardHeader>
        <CardContent>
          {stateEntries.length === 0 ? (
            <p className="text-muted-foreground text-sm">No data yet</p>
          ) : (
            <div className="space-y-2">
              {stateEntries.map(([state, count]) => (
                <div key={state} className="flex items-center justify-between gap-4">
                  <Badge variant={getStateBadgeVariant(state)}>{state}</Badge>
                  <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full bg-primary rounded-full"
                      style={{
                        width: `${(count / analytics.totalConversations) * 100}%`,
                      }}
                    />
                  </div>
                  <span className="text-sm text-muted-foreground w-12 text-right">
                    {count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Conversations by Day (Last 7 Days)</CardTitle>
        </CardHeader>
        <CardContent>
          {dayEntries.length === 0 ? (
            <p className="text-muted-foreground text-sm">No data yet</p>
          ) : (
            <div className="flex items-end justify-between gap-2 h-32">
              {dayEntries.map(([day, count]) => {
                const maxCount = Math.max(...dayEntries.map(([, c]) => c));
                const height = maxCount > 0 ? (count / maxCount) * 100 : 0;
                return (
                  <div key={day} className="flex-1 flex flex-col items-center gap-1">
                    <span className="text-xs font-medium">{count}</span>
                    <div
                      className="w-full bg-primary rounded-t"
                      style={{ height: `${height}%`, minHeight: count > 0 ? "4px" : "0" }}
                    />
                    <span className="text-xs text-muted-foreground">
                      {new Date(day).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const ADMIN_TOKEN = "founder-access-2026";

function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diffMs = now - timestamp;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffMin < 60) return `${diffMin}m ago`;
  return `${diffHour}h ago`;
}

function getFlagBadgeVariant(flag: string): "default" | "secondary" | "outline" | "destructive" {
  switch (flag) {
    case "ACTIVE": return "default";
    case "NEW": return "secondary";
    case "STALE": return "outline";
    case "ERROR": return "destructive";
    default: return "outline";
  }
}

function LiveTab() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  
  const { data: sessions = [], isLoading, error } = useQuery<LiveSession[]>({
    queryKey: ["/api/admin/sessions"],
    queryFn: async () => {
      const res = await fetch("/api/admin/sessions", {
        headers: { "x-admin-token": ADMIN_TOKEN },
      });
      if (!res.ok) throw new Error("Failed to fetch sessions");
      return res.json();
    },
    refetchInterval: 2000,
  });

  const { data: transcript, isLoading: transcriptLoading } = useQuery<TranscriptEntry[]>({
    queryKey: ["/api/transcripts", selectedId],
    queryFn: async () => {
      const res = await fetch(`/api/transcripts/${selectedId}`);
      if (!res.ok) throw new Error("Failed to fetch transcript");
      return res.json();
    },
    enabled: !!selectedId,
  });

  if (selectedId) {
    return (
      <div className="space-y-4">
        <Button
          variant="ghost"
          onClick={() => setSelectedId(null)}
          className="gap-2"
          data-testid="button-live-back"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to live sessions
        </Button>

        <Card>
          <CardHeader>
            <CardTitle className="text-base font-medium">
              Transcript: {selectedId}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {transcriptLoading ? (
              <p className="text-muted-foreground">Loading transcript...</p>
            ) : transcript && transcript.length > 0 ? (
              <ScrollArea className="h-[400px]">
                <div className="space-y-3 pr-4">
                  {transcript.map((entry, i) => (
                    <div
                      key={i}
                      className={`p-3 rounded-md ${
                        entry.role === "user"
                          ? "bg-muted ml-8"
                          : "bg-primary/10 mr-8"
                      }`}
                      data-testid={`live-entry-${i}`}
                    >
                      <div className="flex items-center gap-2 mb-1 text-xs text-muted-foreground">
                        <span className="font-medium">
                          {entry.role === "user" ? "User" : "James"}
                        </span>
                        <Badge variant="outline" className="text-xs">
                          {entry.state}
                        </Badge>
                      </div>
                      <p className="text-sm whitespace-pre-wrap">{entry.content}</p>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            ) : (
              <p className="text-muted-foreground">
                No transcript available yet (saved on EXIT)
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-destructive">
          <AlertCircle className="h-8 w-8 mx-auto mb-2" />
          Failed to load live sessions
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Radio className="h-4 w-4 text-green-500 animate-pulse" />
          <h2 className="text-lg font-medium">Live Sessions</h2>
        </div>
        <Badge variant="secondary" data-testid="badge-live-count">
          {sessions.length} session{sessions.length !== 1 ? "s" : ""}
        </Badge>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">Loading sessions...</p>
      ) : sessions.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            No active sessions. Sessions appear when users start chatting.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {sessions.map((session) => (
            <Card
              key={session.conversationId}
              className="hover-elevate cursor-pointer"
              onClick={() => setSelectedId(session.conversationId)}
              data-testid={`card-live-${session.conversationId}`}
            >
              <CardContent className="flex items-center justify-between gap-4 py-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm truncate">
                      {session.conversationId}
                    </span>
                    <Badge variant={getStateBadgeVariant(session.state)}>
                      {session.state}
                    </Badge>
                    {session.flags.map((flag) => (
                      <Badge key={flag} variant={getFlagBadgeVariant(flag)}>
                        {flag === "ACTIVE" && <Zap className="h-3 w-3 mr-1" />}
                        {flag === "ERROR" && <AlertCircle className="h-3 w-3 mr-1" />}
                        {flag === "STALE" && <Timer className="h-3 w-3 mr-1" />}
                        {flag}
                      </Badge>
                    ))}
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                    <span className="flex items-center gap-1">
                      <MessageSquare className="h-3 w-3" />
                      {session.messageCount} messages
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formatRelativeTime(session.lastActivityAt)}
                    </span>
                  </div>
                  {session.lastError && (
                    <p className="mt-1 text-sm text-destructive truncate">
                      Error: {session.lastError}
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
  );
}

function TranscriptsTab() {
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

  if (selectedId) {
    return (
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
              <ScrollArea className="h-[60vh]">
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
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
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
  );
}

export default function Admin() {
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="flex items-center gap-4 px-4 py-3">
          <Link href="/">
            <Button variant="ghost" size="icon" data-testid="button-back-home">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <h1 className="text-lg font-medium">Founder Admin</h1>
        </div>
      </header>

      <main className="p-4">
        <Tabs defaultValue="analytics" className="space-y-4">
          <TabsList>
            <TabsTrigger value="analytics" data-testid="tab-analytics">
              <BarChart3 className="h-4 w-4 mr-2" />
              Analytics
            </TabsTrigger>
            <TabsTrigger value="transcripts" data-testid="tab-transcripts">
              <MessageSquare className="h-4 w-4 mr-2" />
              Transcripts
            </TabsTrigger>
            <TabsTrigger value="live" data-testid="tab-live">
              <Radio className="h-4 w-4 mr-2" />
              Live
            </TabsTrigger>
          </TabsList>
          
          <TabsContent value="analytics">
            <AnalyticsTab />
          </TabsContent>
          
          <TabsContent value="transcripts">
            <TranscriptsTab />
          </TabsContent>
          
          <TabsContent value="live">
            <LiveTab />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
