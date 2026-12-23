import { SquarePen } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useChatContext } from "../lib/ChatProvider";
import { formatDateTime } from "../lib/format";

/** Sidebar list of past chats. */
export default function ChatHistory() {
  const { conversations, hasMore, historyError, activeId, busy, open, reset, showMore, loadHistory } =
    useChatContext();
  const navigate = useNavigate();
  const onChatPage = useLocation().pathname === "/";

  return (
    <section className="history" aria-label="Chat history">
      <div className="history-head">
        <span>History</span>
        <button
          className="icon-btn"
          type="button"
          title="New chat"
          aria-label="New chat"
          onClick={() => {
            reset();
            navigate("/");
          }}
        >
          <SquarePen size={15} />
        </button>
      </div>
      <div className="history-list">
        {conversations.map((c) => {
          const active = c.id === activeId;
          return (
            <button
              key={c.id}
              type="button"
              className={`history-item ${active && onChatPage ? "active" : ""}`}
              aria-current={active && onChatPage ? "page" : undefined}
              disabled={busy && !active}
              title={busy && !active ? "Wait for the current answer to finish" : c.title}
              onClick={() => {
                if (!active) open(c.id);
                navigate("/");
              }}
            >
              <span className="history-title">{c.title}</span>
              <span className="history-meta">
                {formatDateTime(c.updated_at)} · {c.num_questions}{" "}
                {c.num_questions === 1 ? "question" : "questions"}
              </span>
            </button>
          );
        })}
        {hasMore && (
          <button className="history-item history-meta" type="button" onClick={showMore}>
            Show older chats
          </button>
        )}
        {historyError ? (
          <button className="history-item history-meta" type="button" onClick={loadHistory}>
            Couldn't load history. Try again
          </button>
        ) : (
          conversations.length === 0 && <div className="history-empty">Your chats will appear here.</div>
        )}
      </div>
    </section>
  );
}
