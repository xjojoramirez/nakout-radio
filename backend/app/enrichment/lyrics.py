"""Plain-text lyrics lookup with lock-aware storage.

YouTube Music is tried first by video id, since it matches the exact upload on
air. When it has no plain lyrics (or the lookup fails), LRCLIB is queried by
cleaned artist, title and duration as a keyless fallback.

Only plain text is stored; timed lyrics are intentionally ignored.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
from sqlmodel import Session, select

from app.enrichment.base import (
    USER_AGENT,
    ProviderData,
    ProviderError,
    apply_provider_data,
    is_empty,
)
from app.matching import clean_query
from app.models import TrackCache, TrackDetail, _utcnow

logger = logging.getLogger(__name__)

YOUTUBE_MUSIC = "youtube_music"
LRCLIB = "lrclib"
LRCLIB_URL = "https://lrclib.net/api/get"
MAX_LYRICS_CHARS = 20000

# Sentinels so callers can inject fakes, disable a provider with None, or keep
# the real default in place.
UNSET: Any = object()

_SOURCE_PREFIX_RE = re.compile(r"^\s*source\s*:\s*", re.IGNORECASE)
_LRC_TAG_RE = re.compile(r"\[[^\]]+\]")


@dataclass
class LyricsData:
    provider: str
    url: str
    text: str
    credit: str | None = None


@dataclass
class LyricsOutcome:
    video_id: str
    committed: bool = False
    found: bool = False
    applied: int = 0
    provider: str | None = None
    skipped: str | None = None
    errors: list[str] = field(default_factory=list)


def clean_lyrics(text: str | None) -> str | None:
    """Normalize line endings, trim outer whitespace and cap the length."""
    if not isinstance(text, str):
        return None
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return None
    if len(normalized) > MAX_LYRICS_CHARS:
        normalized = normalized[:MAX_LYRICS_CHARS].rstrip()
    return normalized or None


def clean_credit(value: str | None) -> str | None:
    """Turn YouTube Music's ``Source: LyricFind`` into ``LyricFind``."""
    if not isinstance(value, str):
        return None
    cleaned = _SOURCE_PREFIX_RE.sub("", value).strip()
    return cleaned or None


def _plain_from_lrc(text: str) -> str | None:
    lines: list[str] = []
    for raw in text.replace("\r\n", "\n").replace("\r", "\n").splitlines():
        line = _LRC_TAG_RE.sub("", raw).strip()
        if line:
            lines.append(line)
    return "\n".join(lines) or None


def lookup_youtube_music(video_id: str) -> LyricsData | None:
    """Fetch plain lyrics from YouTube Music's internal client."""
    try:
        from ytmusicapi import YTMusic
    except ImportError as exc:
        raise ProviderError("YouTube Music lookup is unavailable") from exc

    try:
        yt = YTMusic()
        watch = yt.get_watch_playlist(video_id)
        browse_id = watch.get("lyrics") if isinstance(watch, dict) else None
        if not browse_id:
            return None
        result = yt.get_lyrics(browse_id, timestamps=False)
    except Exception as exc:  # ytmusicapi raises several provider error types
        raise ProviderError(f"YouTube Music: {exc}") from exc

    if not result:
        return None
    if isinstance(result, dict):
        raw_text = result.get("lyrics")
        raw_source = result.get("source")
    else:
        raw_text = getattr(result, "lyrics", None)
        raw_source = getattr(result, "source", None)
    text = clean_lyrics(raw_text if isinstance(raw_text, str) else None)
    if not text:
        return None
    return LyricsData(
        provider=YOUTUBE_MUSIC,
        url=f"https://music.youtube.com/watch?v={video_id}",
        text=text,
        credit=clean_credit(raw_source),
    )


def lookup_lrclib(
    title: str,
    artist: str,
    duration_seconds: int,
    client: httpx.Client,
) -> LyricsData | None:
    """Fetch plain lyrics from LRCLIB by cleaned track metadata."""
    clean_title, clean_artist = clean_query(title, artist)
    if not clean_title or not clean_artist:
        return None
    params: dict[str, Any] = {
        "artist_name": clean_artist,
        "track_name": clean_title,
    }
    if 0 < duration_seconds <= 3600:
        params["duration"] = int(duration_seconds)

    resp = client.get(LRCLIB_URL, params=params)
    if resp.status_code == 404:
        return None
    if resp.status_code >= 400:
        raise ProviderError(f"LRCLIB returned {resp.status_code}")
    try:
        data = resp.json()
    except ValueError as exc:
        raise ProviderError("malformed LRCLIB response") from exc
    if not isinstance(data, dict):
        raise ProviderError("unexpected LRCLIB response")
    if data.get("instrumental"):
        return None

    raw_text = data.get("plainLyrics")
    if not isinstance(raw_text, str) or not raw_text.strip():
        synced = data.get("syncedLyrics")
        raw_text = (
            _plain_from_lrc(synced) if isinstance(synced, str) else None
        )
    text = clean_lyrics(raw_text)
    if not text:
        return None
    record_id = data.get("id")
    url = f"{LRCLIB_URL}/{record_id}" if record_id else LRCLIB_URL
    return LyricsData(provider=LRCLIB, url=url, text=text)


def enrich_lyrics(
    session: Session,
    video_id: str,
    *,
    force: bool = False,
    client: httpx.Client | None = None,
    youtube_music: Callable[[str], LyricsData | None] | None | Any = UNSET,
    lrclib: Callable[..., LyricsData | None] | None | Any = UNSET,
) -> LyricsOutcome:
    """Fetch and store plain lyrics for one track.

    Locked lyrics are never touched. Manually entered lyrics (no ``sources``
    entry) are treated as an override and kept too. Auto-filled lyrics are
    refreshed only when ``force`` is set.
    """
    outcome = LyricsOutcome(video_id=video_id)
    track = session.exec(
        select(TrackCache).where(TrackCache.youtube_video_id == video_id)
    ).first()
    if track is None:
        outcome.errors.append("track not found")
        return outcome

    row = session.get(TrackDetail, video_id)
    if row is None:
        row = TrackDetail(youtube_video_id=video_id)

    locked = set(row.locked_fields or [])
    if "lyrics" in locked:
        outcome.skipped = "locked"
        return outcome
    has_lyrics = not is_empty(row.lyrics)
    sources = dict(row.sources or {})
    if has_lyrics and "lyrics" not in sources:
        outcome.skipped = "manual"
        return outcome
    if has_lyrics and not force:
        outcome.skipped = "existing"
        return outcome

    youtube_music_fn = (
        lookup_youtube_music if youtube_music is UNSET else youtube_music
    )
    lrclib_fn = lookup_lrclib if lrclib is UNSET else lrclib

    own_client = client is None
    if own_client:
        client = httpx.Client(
            timeout=10.0, headers={"User-Agent": USER_AGENT}
        )

    data: LyricsData | None = None
    answered = 0
    errors: list[str] = []
    try:
        if youtube_music_fn is not None:
            try:
                yt_data = youtube_music_fn(video_id)
            except (ProviderError, httpx.HTTPError) as exc:
                errors.append(f"youtube music: {exc}")
            else:
                answered += 1
                data = yt_data

        if data is None and lrclib_fn is not None:
            try:
                lr_data = lrclib_fn(
                    track.title,
                    track.artist,
                    track.duration_seconds,
                    client,
                )
            except (ProviderError, httpx.HTTPError) as exc:
                errors.append(f"lrclib: {exc}")
            else:
                answered += 1
                data = lr_data
    finally:
        if own_client and isinstance(client, httpx.Client):
            client.close()

    if data is None:
        if errors and answered == 0:
            outcome.errors = errors
            # Leave lyrics_at empty so the bulk run retries after an outage.
            row.lyrics_error = "; ".join(errors)[:500]
            session.add(row)
            session.commit()
            logger.warning(
                "lyrics lookup failed for %s: %s", video_id, errors
            )
            return outcome
        # Definitive miss: remember it so the bulk run does not retry forever.
        row.lyrics_at = _utcnow()
        row.lyrics_error = None
        session.add(row)
        session.commit()
        outcome.committed = True
        return outcome

    fetched_at = _utcnow().isoformat()
    outcome.applied = apply_provider_data(
        row,
        ProviderData(
            provider=data.provider,
            url=data.url,
            fields={"lyrics": data.text},
        ),
        fetched_at=fetched_at,
        force=force,
    )
    if outcome.applied <= 0:
        outcome.skipped = "manual"
        return outcome

    sources = dict(row.sources or {})
    entry = dict(sources.get("lyrics") or {})
    if data.credit:
        entry["credit"] = data.credit
    else:
        entry.pop("credit", None)
    sources["lyrics"] = entry
    row.sources = sources
    row.lyrics_at = _utcnow()
    row.lyrics_error = None
    session.add(row)
    session.commit()
    session.refresh(row)
    outcome.committed = True
    outcome.found = True
    outcome.provider = data.provider
    return outcome
