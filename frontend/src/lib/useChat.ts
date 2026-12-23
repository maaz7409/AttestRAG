import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, streamChat } from "../api/client";
import type {
  CheckName,
  Conversation,
  ConversationSummary,
  Evaluation,
  Latency,
  QueryStatus,
  Source,
  StreamEvent,
} from "../api/types";

export interface UserMessage {
  id: string;
  role: "user";
  content: string;
}

export interface AssistantMessage {
  id: string;
  role: "assistant";
  content: string;
  phase: "retrieving" | "generating" | "judging" | "done";
  guardrailMode?: "stream" | "strict";
  sources: Source[];
  evaluation?: Evaluation;
  blocked?: { reasons: CheckName[]; message: string; retracted: string };
  status?: QueryStatus;
  latency?: Latency;
  queryId?: string;
  error?: string;
}

export type Message = UserMessage | AssistantMessage;

const SESSION_KEY = "attest-rag.session";
const HISTORY_PAGE = 50;

/** The chat open in this tab, remembered so that a page reload can restore it. */
function rememberedChat(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function rememberChat(id: string | null) {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage is unavailable: the chat just won't survive a reload */
  }
}

/** Rebuild the messages of a saved chat, looking the same as when they were streamed. */
export function toMessages(conversation: Conversation): Message[] {
  return conversation.turns.flatMap((turn): Message[] => [
    { id: `${turn.query_id}-question`, role: "user", content: turn.question },
    {
      id: turn.query_id,
      role: "assistant",
      content: turn.answer ?? "",
      phase: "done",
      guardrailMode: turn.guardrail_mode,
      sources: turn.sources,
      evaluation: turn.evaluation ?? undefined,
      blocked:
        turn.status === "blocked"
          ? {
              reasons: turn.evaluation?.failed_checks ?? [],
              message: turn.blocked_message ?? "",
              retracted: turn.retracted ?? "",
            }
          : undefined,
      status: turn.status,
      latency: turn.latency,
      queryId: turn.query_id,
      error: turn.error ?? undefined,
    },
  ]);
}

/** Move a chat to the top of the list as a question is sent, adding it if it is new. */
export function recordQuestion(
  list: ConversationSummary[],
  id: string,
  question: string,
  now: string,
): ConversationSummary[] {
  const existing = list.find((c) => c.id === id);
  return [
    {
      id,
      title: existing?.title ?? question,
      num_questions: (existing?.num_questions ?? 0) + 1,
      updated_at: now,
    },
    ...list.filter((c) => c.id !== id),
  ];
}

/** Reducer applying one SSE event to the in-progress assistant message. */
export function applyEvent(message: AssistantMessage, event: StreamEvent): AssistantMessage {
  switch (event.type) {
    case "start":
      return { ...message, queryId: event.query_id, guardrailMode: event.guardrail_mode };
    case "sources":
      return {
        ...message,
        sources: event.sources,
        phase: message.guardrailMode === "strict" ? "judging" : "generating",
      };
    case "token":
      return { ...message, content: message.content + event.content, phase: "generating" };
    case "evaluation": {
      const { type: _type, ...evaluation } = event;
      void _type;
      return { ...message, evaluation };
    }
    case "blocked":
      return {
        ...message,
        blocked: { reasons: event.reasons, message: event.message, retracted: message.content },
        content: "",
      };
    case "done": {
      const cited = new Set(event.cited);
      return {
        ...message,
        phase: "done",
        status: event.status,
        latency: event.latency,
        queryId: event.query_id,
        sources: message.sources.map((s) => ({ ...s, cited: cited.has(s.index) })),
      };
    }
    case "error":
      return { ...message, phase: "done", status: "error", error: event.message };
  }
}

export function useChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const [activeId, setActiveId] = useState<string>(() => rememberedChat() ?? crypto.randomUUID());
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadToken = useRef(0);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE);
  const [historyError, setHistoryError] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const { items, total } = await api.listConversations(historyLimit);
      setConversations(items);
      setHasMore(items.length < total && historyLimit < 500);
      setHistoryError(false);
    } catch {
      setHistoryError(true);
    }
  }, [historyLimit]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const showMore = useCallback(() => setHistoryLimit((n) => Math.min(n + HISTORY_PAGE, 500)), []);

  const open = useCallback(async (id: string) => {
    const token = ++loadToken.current; // a later open() or reset() wins over this one
    setActiveId(id);
    rememberChat(id);
    setMessages([]);
    setLoadError(null);
    setLoading(true);
    try {
      const conversation = await api.getConversation(id);
      if (token === loadToken.current) setMessages(toMessages(conversation));
    } catch (err) {
      if (token !== loadToken.current) return;
      // 404: nothing was saved under this id, so it is simply an empty chat.
      if (!(err instanceof ApiError && err.status === 404)) {
        setLoadError("Couldn't load this chat. Check that the backend is running.");
      }
    } finally {
      if (token === loadToken.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = rememberedChat();
    if (id) void open(id);
  }, [open]);

  const send = useCallback(
    async (question: string, documentIds: string[]) => {
      const text = question.trim();
      if (!text || busy || loading || loadError) return;

      const history = messages
        .filter((m) => m.role === "user" || (m.phase === "done" && !m.blocked && !m.error))
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content }));

      const assistantId = crypto.randomUUID();
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "user", content: text },
        { id: assistantId, role: "assistant", content: "", phase: "retrieving", sources: [] },
      ]);
      setBusy(true);
      rememberChat(activeId);
      setConversations((prev) => recordQuestion(prev, activeId, text, new Date().toISOString()));

      const update = (fn: (m: AssistantMessage) => AssistantMessage) =>
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId && m.role === "assistant" ? fn(m) : m)),
        );

      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await streamChat(
          {
            question: text,
            session_id: activeId,
            document_ids: documentIds.length ? documentIds : undefined,
            history,
          },
          (event) => update((m) => applyEvent(m, event)),
          controller.signal,
        );
        update((m) =>
          m.phase === "done" ? m : { ...m, phase: "done", status: m.status ?? "answered" },
        );
      } catch (err) {
        const aborted = controller.signal.aborted;
        update((m) => ({
          ...m,
          phase: "done",
          status: "error",
          error: aborted ? "Stopped." : err instanceof Error ? err.message : "Request failed",
        }));
      } finally {
        abortRef.current = null;
        setBusy(false);
      }
    },
    [activeId, busy, loadError, loading, messages],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);
  const reset = useCallback(() => {
    abortRef.current?.abort();
    loadToken.current++;
    rememberChat(null);
    setActiveId(crypto.randomUUID());
    setMessages([]);
    setLoading(false);
    setLoadError(null);
  }, []);

  /** Permanently delete a saved chat. Throws if the server could not delete it. */
  const remove = useCallback(
    async (id: string) => {
      try {
        await api.deleteConversation(id);
      } catch (err) {
        // 404: already gone, for example deleted from another tab.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeIdRef.current === id) reset();
      void loadHistory();
    },
    [loadHistory, reset],
  );

  return {
    messages,
    busy,
    send,
    stop,
    reset,
    open,
    remove,
    activeId,
    loading,
    loadError,
    conversations,
    hasMore,
    historyError,
    showMore,
    loadHistory,
  };
}
