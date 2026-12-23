import { describe, expect, it } from "vitest";
import type { ConversationTurn } from "../api/types";
import { recordQuestion, toMessages } from "./useChat";

const turn: ConversationTurn = {
  query_id: "q1",
  question: "How many vacation days?",
  answer: "25 days [1].",
  status: "answered",
  guardrail_mode: "stream",
  blocked_message: null,
  retracted: null,
  error: null,
  created_at: "2026-12-23T10:00:00Z",
  sources: [],
  evaluation: null,
  latency: { retrieval_ms: 1, generation_ms: 2, evaluation_ms: 0, total_ms: 3, time_to_first_token_ms: 1 },
};

describe("toMessages", () => {
  it("turns each saved question into a user and an assistant message", () => {
    const messages = toMessages({ id: "a", turns: [turn, { ...turn, query_id: "q2" }] });
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(messages[1]).toMatchObject({ content: "25 days [1].", phase: "done", status: "answered" });
    expect(new Set(messages.map((m) => m.id)).size).toBe(4);
  });

  it("keeps a blocked answer withheld", () => {
    const [, message] = toMessages({
      id: "a",
      turns: [{ ...turn, answer: null, status: "blocked", blocked_message: "Withheld", retracted: "Draft" }],
    });
    expect(message).toMatchObject({ content: "", blocked: { message: "Withheld", retracted: "Draft" } });
  });
});

describe("recordQuestion", () => {
  const list = [
    { id: "a", title: "First", num_questions: 1, updated_at: "1" },
    { id: "b", title: "Second", num_questions: 2, updated_at: "0" },
  ];

  it("moves a continued chat to the top and keeps its title", () => {
    const next = recordQuestion(list, "b", "Follow-up", "2");
    expect(next.map((c) => c.id)).toEqual(["b", "a"]);
    expect(next[0]).toEqual({ id: "b", title: "Second", num_questions: 3, updated_at: "2" });
  });

  it("adds a new chat titled with its first question", () => {
    expect(recordQuestion(list, "c", "New one", "2")[0]).toMatchObject({ id: "c", title: "New one" });
  });
});
