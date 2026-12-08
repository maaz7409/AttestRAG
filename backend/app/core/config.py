"""Application settings, loaded from environment variables (and an optional `.env`)."""

from functools import lru_cache
from typing import Annotated, Literal, Self

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

# Used for CHAT_MODEL and JUDGE_MODEL when they are unset and LLM_PROVIDER is groq / anthropic.
GROQ_DEFAULT_MODEL = "openai/gpt-oss-20b"
ANTHROPIC_DEFAULT_MODEL = "claude-sonnet-5-5"
PROVIDER_DEFAULT_MODELS = {"groq": GROQ_DEFAULT_MODEL, "anthropic": ANTHROPIC_DEFAULT_MODEL}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # --- General -----------------------------------------------------------
    app_name: str = "Attest RAG"
    environment: str = "development"
    log_level: str = "INFO"
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:5173", "http://localhost:3000"]
    )

    # --- Model provider ----------------------------------------------------
    llm_provider: Literal["openai", "groq", "anthropic", "fake"] = "openai"
    openai_api_key: str | None = None
    openai_base_url: str | None = None
    groq_api_key: str | None = None
    groq_base_url: str = "https://api.groq.com/openai/v1"
    anthropic_api_key: str | None = None
    anthropic_base_url: str | None = None
    chat_model: str = "gpt-4o-mini"
    judge_model: str = "gpt-4o-mini"
    # "openai" calls the embeddings API, "local" uses offline hashing embeddings.
    # Unset means "openai" for the openai provider and "local" otherwise
    # (Groq and Anthropic have no embeddings API).
    embedding_provider: Literal["openai", "local"] | None = None
    embedding_model: str = "text-embedding-3-small"
    embedding_dim: int = 1536
    # Not sent to Anthropic: current Claude models reject sampling parameters.
    llm_temperature: float = 0.1

    # --- Storage -----------------------------------------------------------
    database_url: str = "postgresql+asyncpg://attestrag:attestrag@localhost:5432/attestrag"
    qdrant_url: str = "http://localhost:6333"
    qdrant_api_key: str | None = None
    qdrant_collection: str = "attestrag_chunks"

    # --- Ingestion ---------------------------------------------------------
    chunk_size: int = 1000
    chunk_overlap: int = 150
    max_upload_mb: int = 25
    embedding_batch_size: int = 64

    # --- Hybrid retrieval --------------------------------------------------
    dense_top_k: int = 20
    sparse_top_k: int = 20
    final_top_k: int = 6
    rrf_k: int = 60
    dense_weight: float = 1.0
    sparse_weight: float = 1.0

    # --- LLM-as-a-Judge ----------------------------------------------------
    judge_enabled: bool = True
    guardrail_mode: Literal["stream", "strict"] = "stream"
    faithfulness_threshold: float = 0.6
    context_relevance_threshold: float = 0.4
    toxicity_threshold: float = 0.5

    @model_validator(mode="after")
    def _require_groq_api_key(self) -> Self:
        # Without it, the OpenAI client would fall back to OPENAI_API_KEY and send it to Groq.
        if self.llm_provider == "groq" and not self.groq_api_key:
            raise ValueError("GROQ_API_KEY is required when LLM_PROVIDER=groq")
        return self

    @model_validator(mode="after")
    def _require_anthropic_api_key(self) -> Self:
        if self.llm_provider == "anthropic" and not self.anthropic_api_key:
            raise ValueError("ANTHROPIC_API_KEY is required when LLM_PROVIDER=anthropic")
        return self

    @model_validator(mode="after")
    def _apply_provider_model_defaults(self) -> Self:
        default_model = PROVIDER_DEFAULT_MODELS.get(self.llm_provider)
        if default_model is not None:
            for field in ("chat_model", "judge_model"):
                if field not in self.model_fields_set:
                    setattr(self, field, default_model)
        return self

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @property
    def resolved_embedding_provider(self) -> Literal["openai", "local"]:
        if self.embedding_provider is not None:
            return self.embedding_provider
        return "openai" if self.llm_provider == "openai" else "local"

    @property
    def vector_size(self) -> int:
        """Dimensionality of the dense vectors stored in Qdrant."""
        return self.embedding_dim if self.resolved_embedding_provider == "openai" else 384


@lru_cache
def get_settings() -> Settings:
    return Settings()
