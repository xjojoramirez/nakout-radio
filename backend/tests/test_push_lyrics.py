"""Tests for the lyrics push bridge."""

from __future__ import annotations

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "push_lyrics.py"
_spec = importlib.util.spec_from_file_location("push_lyrics", SCRIPT)
assert _spec is not None and _spec.loader is not None
push_lyrics = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(push_lyrics)


def _track(video_id: str = "abc123", **detail) -> dict:
    return {
        "youtube_video_id": video_id,
        "title": "Song",
        "artist": "Artist",
        "thumbnail_url": "",
        "duration_seconds": 200,
        "gain_db": None,
        "playlists": [],
        "detail": detail or None,
    }


def test_local_lyrics_overlay_preserves_live_fields() -> None:
    live = _track(
        album="Live Album",
        lyrics=None,
        sources={"album": {"provider": "deezer", "url": "live"}},
        locked_fields=[],
    )
    local = _track(
        album="Local Album",
        lyrics="Line one\nLine two",
        lyrics_at="2026-12-16T00:00:00",
        sources={
            "lyrics": {
                "provider": "youtube_music",
                "url": "https://music.youtube.com/watch?v=abc123",
                "fetched_at": "2026-12-16T00:00:00",
            }
        },
        locked_fields=[],
    )

    track, kind = push_lyrics.build_track(live, local)

    assert kind == "lyrics"
    assert track is not None
    detail = track["detail"]
    assert detail["album"] == "Live Album"
    assert detail["lyrics"] == "Line one\nLine two"
    assert detail["lyrics_at"] == "2026-12-16T00:00:00"
    assert detail["sources"]["album"]["url"] == "live"
    assert detail["sources"]["lyrics"]["provider"] == "youtube_music"
    assert track["playlists"] == []


def test_local_locked_lyrics_lock_is_carried_over() -> None:
    live = _track(album="Album", sources={}, locked_fields=[])
    local = _track(
        lyrics="Manual words",
        lyrics_at="2026-12-16T00:00:00",
        sources={},
        locked_fields=["lyrics"],
    )

    track, kind = push_lyrics.build_track(live, local)

    assert kind == "lyrics"
    assert track is not None
    assert "lyrics" in track["detail"]["locked_fields"]
    assert "lyrics" not in track["detail"]["sources"]


def test_live_locked_lyrics_are_skipped() -> None:
    live = _track(lyrics="Live words", sources={}, locked_fields=["lyrics"])
    local = _track(lyrics="Local words", lyrics_at="2026-12-16T00:00:00")

    track, kind = push_lyrics.build_track(live, local)

    assert track is None
    assert kind == "locked"


def test_local_miss_marks_live_checked_only_without_live_lyrics() -> None:
    live_empty = _track(lyrics=None, sources={}, locked_fields=[])
    local_miss = _track(lyrics=None, lyrics_at="2026-12-16T00:00:00")

    track, kind = push_lyrics.build_track(live_empty, local_miss)

    assert kind == "miss"
    assert track is not None
    assert track["detail"]["lyrics_at"] == "2026-12-16T00:00:00"
    assert track["detail"]["lyrics"] is None
    assert "lyrics" not in track["detail"]["sources"]

    live_with_words = _track(lyrics="Live words", sources={}, locked_fields=[])
    track, kind = push_lyrics.build_track(live_with_words, local_miss)

    assert track is None
    assert kind is None


def test_collect_tracks_reports_counts_and_skips() -> None:
    local = [
        _track(
            "has",
            lyrics="Words",
            lyrics_at="2026-12-16T00:00:00",
            sources={"lyrics": {"provider": "lrclib"}},
        ),
        _track("miss", lyrics=None, lyrics_at="2026-12-16T00:00:00"),
        _track("locked", lyrics="Local", lyrics_at="2026-12-16T00:00:00"),
        _track("new", lyrics="New", lyrics_at="2026-12-16T00:00:00"),
        _track("none", lyrics=None, lyrics_at=None),
    ]
    live = [
        _track("has", album="Album", lyrics=None, sources={}, locked_fields=[]),
        _track("miss", album="Album", lyrics=None, sources={}, locked_fields=[]),
        _track(
            "locked",
            album="Album",
            lyrics="Live",
            sources={},
            locked_fields=["lyrics"],
        ),
    ]

    selected, counts = push_lyrics.collect_tracks(local, live)

    assert [track["youtube_video_id"] for track in selected] == ["has", "miss"]
    assert counts == {
        "lyrics": 1,
        "misses": 1,
        "locked": 1,
        "unmatched": 1,
        "noop": 0,
    }
