"""Embedded mode: SQLite plus an on-disk Qdrant folder, with no database servers."""

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core.config import Settings
from app.db.models import Chunk
from app.main import create_app


def test_documents_and_vectors_survive_restart_and_delete_cleanly(tmp_path, handbook_pdf):
    settings = Settings(
        _env_file=None,
        llm_provider="fake",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'app.db'}",
        qdrant_url=f"path:{tmp_path / 'qdrant'}",
    )

    async def dense_hits(services) -> int:
        vector = services.ingestion.embeddings.embed_query("annual leave vacation days")
        return len(await services.vector_store.search(vector, limit=5))

    async def chunk_rows(services) -> int:
        async with services.db.sessionmaker() as session:
            return await session.scalar(select(func.count()).select_from(Chunk))

    with TestClient(create_app(settings)) as client:
        files = {"file": ("handbook.pdf", handbook_pdf, "application/pdf")}
        response = client.post("/api/documents", files=files)
        assert response.status_code == 201
        document_id = response.json()["id"]

    with TestClient(create_app(settings)) as client:
        services = client.app.state.services
        assert client.portal.call(dense_hits, services) > 0
        assert client.portal.call(chunk_rows, services) > 0
        assert client.delete(f"/api/documents/{document_id}").status_code == 204
        assert client.portal.call(dense_hits, services) == 0
        assert client.portal.call(chunk_rows, services) == 0
