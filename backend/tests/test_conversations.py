from datetime import datetime

from fastapi.testclient import TestClient

from app.services.pipeline import BLOCKED_MESSAGE
from tests.test_api import ScriptedGenerator, drain, upload

VACATION = "How many days of paid vacation do employees get?"
EXPENSES = "What does policy EXP-4471 require?"


def ask(client: TestClient, question: str, session_id: str | None) -> dict:
    body = client.post("/api/chat", json={"question": question, "session_id": session_id}).json()
    drain(client)
    return body


def test_chats_are_listed_by_latest_activity(client: TestClient, handbook_pdf: bytes):
    upload(client, handbook_pdf)
    assert client.get("/api/conversations").json() == {"items": [], "total": 0}
    ask(client, VACATION, "a")
    ask(client, EXPENSES, "b")
    ask(client, "And remote work?", "a")
    ask(client, "Asked by a script", None)

    body = client.get("/api/conversations").json()
    assert body["total"] == 2
    assert [(c["id"], c["title"], c["num_questions"]) for c in body["items"]] == [
        ("a", VACATION, 2),
        ("b", EXPENSES, 1),
    ]
    assert datetime.fromisoformat(body["items"][0]["updated_at"]).tzinfo is not None

    page = client.get("/api/conversations?limit=1&offset=1").json()
    assert [c["id"] for c in page["items"]] == ["b"] and page["total"] == 2


def test_chat_reopens_as_it_was_shown(client: TestClient, handbook_pdf: bytes):
    document_id = upload(client, handbook_pdf).json()["id"]
    live = ask(client, VACATION, "a")
    ask(client, EXPENSES, "a")

    turns = client.get("/api/conversations/a").json()["turns"]
    assert [t["question"] for t in turns] == [VACATION, EXPENSES]
    turn = turns[0]
    assert turn["answer"] == live["answer"] and turn["evaluation"] == live["evaluation"]
    assert turn["latency"] == live["latency"]
    keys = ("index", "chunk_id", "content", "cited", "page_number")
    assert [[s[k] for k in keys] for s in turn["sources"]] == [
        [s[k] for k in keys] for s in live["sources"]
    ]

    client.delete(f"/api/documents/{document_id}")
    turn = client.get("/api/conversations/a").json()["turns"][0]
    assert turn["answer"] == live["answer"]
    assert turn["sources"] and all(s["content"] is None for s in turn["sources"])


def test_blocked_draft_is_shown_only_if_it_was_streamed(client: TestClient, handbook_pdf: bytes):
    upload(client, handbook_pdf)
    pipeline = client.app.state.services.pipeline
    pipeline.generator = ScriptedGenerator("Pirates founded the company on Mars.")
    ask(client, VACATION, "a")
    pipeline.guardrail_mode = "strict"
    ask(client, VACATION, "a")

    streamed, strict = client.get("/api/conversations/a").json()["turns"]
    for turn in (streamed, strict):
        assert turn["status"] == "blocked" and turn["answer"] is None
        assert turn["blocked_message"] == BLOCKED_MESSAGE and turn["evaluation"]["blocked"]
    assert streamed["retracted"] == "Pirates founded the company on Mars."
    assert strict["retracted"] is None


def test_failed_answer_hides_internal_details(client: TestClient, handbook_pdf: bytes):
    upload(client, handbook_pdf)

    class BrokenGenerator:
        model_name = "broken"

        async def astream(self, *args):
            raise ValueError("secret detail")
            yield

    client.app.state.services.pipeline.generator = BrokenGenerator()
    ask(client, VACATION, "a")
    turn = client.get("/api/conversations/a").json()["turns"][0]
    assert turn["status"] == "error" and turn["error"] == "Internal error"


def test_unknown_conversation(client: TestClient):
    assert client.get("/api/conversations/nope").status_code == 404
