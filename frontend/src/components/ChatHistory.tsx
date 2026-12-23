import { SquarePen, Trash2 } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { ConversationSummary } from "../api/types";
import { useChatContext } from "../lib/ChatProvider";
import { formatDateTime } from "../lib/format";

/** Sidebar list of past chats. */
export default function ChatHistory() {
  const { conversations, hasMore, historyError, activeId, busy, open, remove, reset, showMore, loadHistory } =
    useChatContext();
  const navigate = useNavigate();
  const onChatPage = useLocation().pathname === "/";
  const [deleteFailed, setDeleteFailed] = useState(false);

  const confirmRemove = async (chat: ConversationSummary) => {
    const message = `Delete the chat "${chat.title}"?\n\nIts questions are also removed from Analytics. This can't be undone.`;
    if (!window.confirm(message)) return;
    setDeleteFailed(false);
    try {
      await remove(chat.id);
    } catch {
      setDeleteFailed(true);
    }
  };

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
      {deleteFailed && (
        <div className="history-empty" role="alert">
          Couldn't delete that chat. Try again.
        </div>
      )}
      <div className="history-list">
        {conversations.map((c) => {
          const active = c.id === activeId;
          return (
            <div className="history-row" key={c.id}>
              <button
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
              <button
                type="button"
                className="icon-btn history-delete"
                title="Delete chat"
                aria-label={`Delete chat: ${c.title}`}
                disabled={busy}
                onClick={() => confirmRemove(c)}
              >
                <Trash2 size={14} />
              </button>
            </div>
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
