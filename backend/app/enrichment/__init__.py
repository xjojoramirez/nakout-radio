"""Automatic track metadata enrichment."""

from app.enrichment.base import ProviderData, ProviderError
from app.enrichment.lyrics import (
    LyricsData,
    LyricsOutcome,
    enrich_lyrics,
    lookup_lrclib,
    lookup_youtube_music,
)
from app.enrichment.pipeline import (
    clear_errors,
    enrich_lyrics_pending,
    enrich_pending,
    enrich_stories_pending,
    enrich_story,
    enrich_track,
    ensure_backfill,
    is_running,
    progress,
)

__all__ = [
    "LyricsData",
    "LyricsOutcome",
    "ProviderData",
    "ProviderError",
    "clear_errors",
    "enrich_lyrics",
    "enrich_lyrics_pending",
    "lookup_lrclib",
    "lookup_youtube_music",
    "enrich_pending",
    "enrich_stories_pending",
    "enrich_story",
    "enrich_track",
    "ensure_backfill",
    "is_running",
    "progress",
]
