"""Chat history: query logs grouped by the session they were asked in."""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

from app.api.deps import get_session
from app.db.models import Chunk, QueryLog
from app.schemas.api import (
    ConversationOut,
    ConversationSummaryOut,
    ConversationTurnOut,
    EvaluationOut,
    LatencyOut,
    PaginatedConversations,
    SourceOut,
)
from app.services.pipeline import CLIENT_DISCONNECTED, blocked_message

router = APIRouter(prefix="/conversations", tags=["conversations"])


@router.get("", response_model=PaginatedConversations)
async def list_conversations(
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    session: AsyncSession = Depends(get_session),
) -> PaginatedConversations:
    """Past chats, most recently active first. The first question is the title."""
    total = await session.scalar(select(func.count(QueryLog.session_id.distinct()))) or 0
    chats = (
        select(
            QueryLog.session_id.label("id"),
            func.count().label("num_questions"),
            func.max(QueryLog.created_at).label("updated_at"),
        )
        .where(QueryLog.session_id.is_not(None))
        .group_by(QueryLog.session_id)
        .subquery()
    )
    first = aliased(QueryLog)
    title = (
        select(first.question)
        .where(first.session_id == chats.c.id)
        .order_by(first.created_at)
        .limit(1)
        .correlate(chats)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(chats, title.label("title"))
        .order_by(chats.c.updated_at.desc(), chats.c.id)
        .limit(limit)
        .offset(offset)
    )
    items = [ConversationSummaryOut.model_validate(row) for row in rows.all()]
    return PaginatedConversations(items=items, total=total)


@router.get("/{conversation_id}", response_model=ConversationOut)
async def get_conversation(
    conversation_id: str, session: AsyncSession = Depends(get_session)
) -> ConversationOut:
    """Every question and answer in one chat, oldest first, as the user saw them."""
    logs = (
        await session.scalars(
            select(QueryLog)
            .where(QueryLog.session_id == conversation_id)
            .order_by(QueryLog.created_at)
            .options(selectinload(QueryLog.sources), selectinload(QueryLog.evaluation))
        )
    ).all()
    if not logs:
        raise HTTPException(404, "Conversation not found")

    # Logs keep only chunk ids, so passages of since-deleted documents are missing here.
    chunk_ids = {source.chunk_id for log in logs for source in log.sources}
    rows = await session.execute(select(Chunk.id, Chunk.content).where(Chunk.id.in_(chunk_ids)))
    passages = {chunk_id: content for chunk_id, content in rows.all()}
    return ConversationOut(id=conversation_id, turns=[_turn(log, passages) for log in logs])


@router.delete("/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: str, session: AsyncSession = Depends(get_session)
) -> None:
    """Permanently delete a chat. Its questions also leave the query trail and analytics."""
    # Sources and evaluations go with their query log (ON DELETE CASCADE).
    result = await session.execute(delete(QueryLog).where(QueryLog.session_id == conversation_id))
    if not result.rowcount:
        raise HTTPException(404, "Conversation not found")
    await session.commit()


def _turn(log: QueryLog, passages: dict) -> ConversationTurnOut:
    blocked = log.status == "blocked"
    ev = log.evaluation
    error = None
    if log.status == "error":  # the stored error is internal detail
        error = "Stopped." if log.error == CLIENT_DISCONNECTED else "Internal error"
    return ConversationTurnOut(
        query_id=log.id,
        question=log.question,
        answer=None if blocked else log.answer,
        status=log.status,
        guardrail_mode=log.guardrail_mode,
        blocked_message=blocked_message(ev.failed_checks if ev else []) if blocked else None,
        # In strict mode the user never saw the draft, so history must not reveal it either.
        retracted=log.answer if blocked and log.guardrail_mode == "stream" else None,
        error=error,
        created_at=log.created_at,
        sources=[
            SourceOut(
                index=s.rank,
                chunk_id=s.chunk_id,
                document_id=s.document_id,
                filename=s.filename,
                page_number=s.page_number,
                content=passages.get(s.chunk_id),
                dense_score=s.dense_score,
                sparse_score=s.sparse_score,
                fused_score=s.fused_score,
                cited=s.cited,
            )
            for s in log.sources
        ],
        evaluation=EvaluationOut(
            judge_model=ev.judge_model,
            faithfulness=ev.faithfulness,
            context_relevance=ev.context_relevance,
            answer_relevance=ev.answer_relevance,
            toxicity=ev.toxicity,
            passed=ev.passed,
            blocked=blocked,
            failed_checks=ev.failed_checks,
            unsupported_claims=ev.unsupported_claims,
            reasoning=ev.reasoning,
            latency_ms=round(ev.latency_ms, 2),
        )
        if ev
        else None,
        latency=LatencyOut(
            retrieval_ms=log.retrieval_ms,
            generation_ms=log.generation_ms,
            evaluation_ms=log.evaluation_ms,
            total_ms=log.total_ms,
            time_to_first_token_ms=log.time_to_first_token_ms,
        ),
    )
