"""Plain-text lyrics: provider lookups, lock rules and Studio endpoint."""

from datetime import datetime

import httpx
import pytest
from sqlmodel import Session, SQLModel, create_engine, select

from app.db import get_session
from app.enrichment import (
    enrich_lyrics,
    enrich_lyrics_pending,
    lookup_lrclib,
    lookup_youtube_music,
)
from app.enrichment.base import ProviderError
from app.enrichment.lyrics import LyricsData
from app.enrichment.pipeline import progress
from app.main import create_app
from app.models import TrackCache, TrackDetail


def _engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/lyrics.db",
        connect_args={"check_same_thread": False},
    )
    SQLModel.metadata.create_all(engine)
    return engine


def _seed(engine):
    with Session(engine) as session:
        session.add(
            TrackCache(
                playlist_id=None,
                youtube_video_id="vid1",
                title="Miles Davis - Blue in Green (Official Video)",
                artist="Miles Davis",
                duration_seconds=337,
            )
        )
        session.commit()


def _client(engine):
    from fastapi.testclient import TestClient

    def override():
        with Session(engine) as session:
            yield session

    app = create_app()
    app.dependency_overrides[get_session] = override
    client = TestClient(app)
    client.post("/api/studio/login", json={"password": "test-pass"})
    return client


# --- provider parsing ------------------------------------------------------


def test_youtube_music_lookup_returns_plain_lyrics_and_credit(monkeypatch):
    class FakeYTMusic:
        def get_watch_playlist(self, video_id):
            assert video_id == "vid1"
            return {"tracks": [], "lyrics": "MPLYt123"}

        def get_lyrics(self, browse_id, timestamps=False):
            assert browse_id == "MPLYt123"
            assert timestamps is False
            return {
                "lyrics": "Line one\r\nLine two\r\n",
                "source": "Source: LyricFind",
                "hasTimestamps": False,
            }

    monkeypatch.setattr("ytmusicapi.YTMusic", FakeYTMusic)

    data = lookup_youtube_music("vid1")

    assert data is not None
    assert data.provider == "youtube_music"
    assert data.text == "Line one\nLine two"
    assert data.credit == "LyricFind"
    assert data.url == "https://music.youtube.com/watch?v=vid1"


def test_youtube_music_lookup_returns_none_without_a_lyrics_id(monkeypatch):
    class FakeYTMusic:
        def get_watch_playlist(self, _video_id):
            return {"tracks": []}

        def get_lyrics(self, *_args, **_kwargs):
            raise AssertionError("get_lyrics must not be called")

    monkeypatch.setattr("ytmusicapi.YTMusic", FakeYTMusic)

    assert lookup_youtube_music("vid1") is None


def test_youtube_music_lookup_wraps_provider_errors(monkeypatch):
    class FakeYTMusic:
        def get_watch_playlist(self, _video_id):
            raise RuntimeError("no content returned")

    monkeypatch.setattr("ytmusicapi.YTMusic", FakeYTMusic)

    with pytest.raises(ProviderError, match="YouTube Music"):
        lookup_youtube_music("vid1")


def _lrclib_client(payload=None, status=200, seen=None):
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        if status >= 400 and payload is None:
            return httpx.Response(status)
        return httpx.Response(status, json=payload)

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_lrclib_lookup_uses_cleaned_metadata_and_plain_lyrics():
    seen: list[httpx.Request] = []
    client = _lrclib_client(
        {
            "id": 42,
            "plainLyrics": "Line one\nLine two\n",
            "syncedLyrics": None,
            "instrumental": False,
        },
        seen=seen,
    )

    data = lookup_lrclib(
        "Miles Davis - Blue in Green (Official Video)",
        "Miles Davis",
        337,
        client,
    )

    assert data is not None
    assert data.provider == "lrclib"
    assert data.text == "Line one\nLine two"
    assert data.credit is None
    assert data.url == "https://lrclib.net/api/get/42"
    assert seen[0].url.params["track_name"] == "Blue in Green"
    assert seen[0].url.params["artist_name"] == "Miles Davis"
    assert seen[0].url.params["duration"] == "337"


def test_lrclib_lookup_falls_back_to_synced_lyrics_without_timestamps():
    client = _lrclib_client(
        {
            "id": 7,
            "plainLyrics": None,
            "syncedLyrics": "[00:01.00] First line\n[00:05.50] Second line\n",
            "instrumental": False,
        }
    )

    data = lookup_lrclib("Blue in Green", "Miles Davis", 337, client)

    assert data is not None
    assert data.text == "First line\nSecond line"


def test_lrclib_lookup_returns_none_for_missing_or_instrumental():
    assert (
        lookup_lrclib(
            "Blue in Green",
            "Miles Davis",
            337,
            _lrclib_client(status=404),
        )
        is None
    )
    instrumental = _lrclib_client(
        {"id": 1, "instrumental": True, "plainLyrics": None}
    )
    assert lookup_lrclib("Blue in Green", "Miles Davis", 337, instrumental) is None


def test_lrclib_lookup_raises_on_server_error():
    with pytest.raises(ProviderError):
        lookup_lrclib(
            "Blue in Green",
            "Miles Davis",
            337,
            _lrclib_client(status=503),
        )


# --- merge and lock rules --------------------------------------------------


def test_enrich_lyrics_stores_youtube_music_text_and_credit(tmp_path):
    engine = _engine(tmp_path)
    _seed(engine)

    with Session(engine) as session:
        outcome = enrich_lyrics(
            session,
            "vid1",
            force=True,
            youtube_music=lambda _vid: LyricsData(
                provider="youtube_music",
                url="https://music.youtube.com/watch?v=vid1",
                text="Line one\nLine two",
                credit="LyricFind",
            ),
            lrclib=lambda *_args: pytest.fail("LRCLIB must not be called"),
        )

    assert outcome.committed is True
    assert outcome.found is True
    assert outcome.provider == "youtube_music"
    assert outcome.applied == 1
    with Session(engine) as session:
        row = session.get(TrackDetail, "vid1")
        assert row is not None
        assert row.lyrics == "Line one\nLine two"
        assert row.sources["lyrics"]["provider"] == "youtube_music"
        assert row.sources["lyrics"]["url"] == (
            "https://music.youtube.com/watch?v=vid1"
        )
        assert row.sources["lyrics"]["credit"] == "LyricFind"
        assert row.sources["lyrics"]["fetched_at"]
        assert row.lyrics_at is not None
        assert row.lyrics_error is None


def test_enrich_lyrics_falls_back_to_lrclib_when_youtube_music_fails(tmp_path):
    engine = _engine(tmp_path)
    _seed(engine)

    def failing_youtube(_video_id):
        raise ProviderError("YouTube Music: no content")

    with Session(engine) as session:
        outcome = enrich_lyrics(
            session,
            "vid1",
            force=True,
            youtube_music=failing_youtube,
            lrclib=lambda *_args: LyricsData(
                provider="lrclib",
                url="https://lrclib.net/api/get/42",
                text="Fallback lines",
            ),
        )

    assert outcome.committed is True
    assert outcome.provider == "lrclib"
    with Session(engine) as session:
        row = session.get(TrackDetail, "vid1")
        assert row is not None
        assert row.lyrics == "Fallback lines"
        assert row.sources["lyrics"]["provider"] == "lrclib"
        assert "credit" not in row.sources["lyrics"]


def test_enrich_lyrics_reports_errors_when_all_providers_fail(tmp_path):
    engine = _engine(tmp_path)
    _seed(engine)

    def failing_youtube(_video_id):
        raise ProviderError("YouTube Music: down")

    def failing_lrclib(*_args):
        raise ProviderError("LRCLIB returned 503")

    with Session(engine) as session:
        outcome = enrich_lyrics(
            session,
            "vid1",
            force=True,
            youtube_music=failing_youtube,
            lrclib=failing_lrclib,
        )

    assert outcome.committed is False
    assert outcome.found is False
    assert len(outcome.errors) == 2
    with Session(engine) as session:
        row = session.get(TrackDetail, "vid1")
        assert row is not None
        assert row.lyrics is None
        assert row.lyrics_at is None
        assert "YouTube Music" in row.lyrics_error
        assert "LRCLIB" in row.lyrics_error


def test_enrich_lyrics_remembers_answered_misses(tmp_path):
    engine = _engine(tmp_path)
    _seed(engine)

    with Session(engine) as session:
        outcome = enrich_lyrics(
            session,
            "vid1",
            force=True,
            youtube_music=lambda _vid: None,
            lrclib=lambda *_args: None,
        )
        row = session.get(TrackDetail, "vid1")

    assert outcome.committed is True
    assert outcome.found is False
    assert outcome.errors == []
    assert row is not None
    assert row.lyrics is None
    assert row.lyrics_at is not None
    assert row.lyrics_error is None


def test_enrich_lyrics_keeps_locked_and_manual_lyrics(tmp_path):
    engine = _engine(tmp_path)
    _seed(engine)

    def never_called(_video_id):
        raise AssertionError("provider must not be called")

    with Session(engine) as session:
        session.add(
            TrackDetail(
                youtube_video_id="vid1",
                lyrics="Locked words",
                locked_fields=["lyrics"],
            )
        )
        session.commit()
        outcome = enrich_lyrics(
            session,
            "vid1",
            force=True,
            youtube_music=never_called,
            lrclib=lambda *_args: pytest.fail("LRCLIB must not be called"),
        )
        assert outcome.skipped == "locked"
        assert session.get(TrackDetail, "vid1").lyrics == "Locked words"

    with Session(engine) as session:
        row = session.get(TrackDetail, "vid1")
        row.locked_fields = []
        row.sources = {}
        session.add(row)
        session.commit()
        outcome = enrich_lyrics(
            session,
            "vid1",
            force=True,
            youtube_music=never_called,
            lrclib=lambda *_args: pytest.fail("LRCLIB must not be called"),
        )
        assert outcome.skipped == "manual"
        assert session.get(TrackDetail, "vid1").lyrics == "Locked words"


def test_enrich_lyrics_refreshes_auto_lyrics_only_with_force(tmp_path):
    engine = _engine(tmp_path)
    _seed(engine)
    with Session(engine) as session:
        session.add(
            TrackDetail(
                youtube_video_id="vid1",
                lyrics="Old auto",
                sources={
                    "lyrics": {
                        "provider": "lrclib",
                        "url": "https://lrclib.net/api/get/1",
                        "fetched_at": "2026-01-01T00:00:00",
                        "credit": "Old credit",
                    }
                },
            )
        )
        session.commit()

        def new_data(_video_id):
            return LyricsData(
                provider="youtube_music",
                url="https://music.youtube.com/watch?v=vid1",
                text="New auto",
            )

        skipped = enrich_lyrics(
            session,
            "vid1",
            force=False,
            youtube_music=new_data,
            lrclib=lambda *_args: pytest.fail("LRCLIB must not be called"),
        )
        assert skipped.skipped == "existing"
        assert session.get(TrackDetail, "vid1").lyrics == "Old auto"

        outcome = enrich_lyrics(
            session,
            "vid1",
            force=True,
            youtube_music=new_data,
            lrclib=lambda *_args: pytest.fail("LRCLIB must not be called"),
        )
        assert outcome.committed is True
        row = session.get(TrackDetail, "vid1")
        assert row.lyrics == "New auto"
        assert row.sources["lyrics"]["provider"] == "youtube_music"
        assert "credit" not in row.sources["lyrics"]


# --- bulk backfill ---------------------------------------------------------


def test_enrich_lyrics_pending_skips_done_locked_and_manual_tracks(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as session:
        for index, video_id in enumerate(("done", "manual", "locked", "todo")):
            session.add(
                TrackCache(
                    playlist_id=None,
                    youtube_video_id=video_id,
                    title=f"Song {index}",
                    artist="Artist",
                    duration_seconds=200,
                )
            )
        session.add(
            TrackDetail(
                youtube_video_id="done",
                lyrics="Already checked",
                lyrics_at=datetime(2026, 12, 16),
            )
        )
        session.add(
            TrackDetail(youtube_video_id="manual", lyrics="Manual words")
        )
        session.add(
            TrackDetail(
                youtube_video_id="locked",
                lyrics="Kept words",
                locked_fields=["lyrics"],
            )
        )
        session.add(TrackDetail(youtube_video_id="todo"))
        session.commit()

    calls: list[str] = []

    def fake_youtube(video_id):
        calls.append(video_id)
        return LyricsData(
            provider="youtube_music",
            url=f"https://music.youtube.com/watch?v={video_id}",
            text="Fetched words",
        )

    processed = enrich_lyrics_pending(
        lambda: Session(engine),
        httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500))),
        youtube_music=fake_youtube,
        lrclib=lambda *_args: None,
        pause_seconds=0,
        sleep=lambda _: None,
    )

    assert processed == 1
    assert calls == ["todo"]
    with Session(engine) as session:
        assert session.get(TrackDetail, "todo").lyrics == "Fetched words"
        assert session.get(TrackDetail, "todo").lyrics_at is not None
        assert session.get(TrackDetail, "done").lyrics == "Already checked"
        assert session.get(TrackDetail, "manual").lyrics == "Manual words"
        assert session.get(TrackDetail, "locked").lyrics == "Kept words"
        counts = progress(session)
    assert counts["lyrics"] == 4
    assert counts["lyrics_failed"] == 0


def test_enrich_lyrics_pending_aborts_after_consecutive_errors(
    tmp_path, monkeypatch
):
    from types import SimpleNamespace

    from app.enrichment import pipeline

    engine = _engine(tmp_path)
    with Session(engine) as session:
        for index in range(4):
            session.add(
                TrackCache(
                    playlist_id=None,
                    youtube_video_id=f"err{index}",
                    title=f"Track {index}",
                    artist="Nobody",
                    duration_seconds=100,
                )
            )
        session.commit()

    def failing(_video_id):
        raise ProviderError("down")

    def failing_lrclib(*_args):
        raise ProviderError("down")

    monkeypatch.setattr(
        pipeline,
        "get_settings",
        lambda: SimpleNamespace(
            enrichment_pause_seconds=0,
            enrichment_max_consecutive_errors=3,
        ),
    )

    processed = enrich_lyrics_pending(
        lambda: Session(engine),
        httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500))),
        youtube_music=failing,
        lrclib=failing_lrclib,
        pause_seconds=0,
        sleep=lambda _: None,
    )

    assert processed == 0
    with Session(engine) as session:
        failed = session.exec(
            select(TrackDetail).where(TrackDetail.lyrics_error.is_not(None))
        ).all()
        counts = progress(session)
    assert len(failed) == 3
    assert counts["lyrics"] == 0
    assert counts["lyrics_failed"] == 3


# --- Studio and public API -------------------------------------------------


def test_studio_lyrics_fetch_saves_lyrics_and_public_detail_exposes_them(
    tmp_path, monkeypatch
):
    engine = _engine(tmp_path)
    _seed(engine)
    client = _client(engine)

    monkeypatch.setattr(
        "app.enrichment.lyrics.lookup_youtube_music",
        lambda _video_id: LyricsData(
            provider="youtube_music",
            url="https://music.youtube.com/watch?v=vid1",
            text="Line one\nLine two",
            credit="LyricFind",
        ),
    )

    resp = client.post("/api/studio/tracks/vid1/lyrics")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["lyrics"] == "Line one\nLine two"
    assert body["lyrics_source"] == "LyricFind via YouTube Music"
    assert body["locked_fields"] == []

    public = client.get("/api/tracks/vid1")
    assert public.status_code == 200
    assert public.json()["lyrics"] == "Line one\nLine two"
    assert public.json()["lyrics_source"] == "LyricFind via YouTube Music"


def test_studio_lyrics_fetch_returns_502_when_providers_are_down(
    tmp_path, monkeypatch
):
    engine = _engine(tmp_path)
    _seed(engine)
    client = _client(engine)

    def failing_youtube(_video_id):
        raise ProviderError("YouTube Music: down")

    def failing_lrclib(*_args):
        raise ProviderError("LRCLIB returned 503")

    monkeypatch.setattr(
        "app.enrichment.lyrics.lookup_youtube_music", failing_youtube
    )
    monkeypatch.setattr("app.enrichment.lyrics.lookup_lrclib", failing_lrclib)

    resp = client.post("/api/studio/tracks/vid1/lyrics")

    assert resp.status_code == 502
    assert resp.json()["detail"] == (
        "lyrics providers are unavailable, try again later"
    )


def test_manual_lyrics_clear_provider_credit_on_edit(tmp_path, monkeypatch):
    engine = _engine(tmp_path)
    _seed(engine)
    client = _client(engine)
    monkeypatch.setattr(
        "app.enrichment.lyrics.lookup_youtube_music",
        lambda _video_id: LyricsData(
            provider="youtube_music",
            url="https://music.youtube.com/watch?v=vid1",
            text="Fetched words",
            credit="LyricFind",
        ),
    )
    assert client.post("/api/studio/tracks/vid1/lyrics").status_code == 200

    saved = client.put(
        "/api/studio/tracks/vid1",
        json={
            "lyrics": "Manually fixed words",
            "locked_fields": ["lyrics"],
        },
    )

    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["lyrics"] == "Manually fixed words"
    assert body["lyrics_source"] is None
    assert body["locked_fields"] == ["lyrics"]
    with Session(engine) as session:
        row = session.get(TrackDetail, "vid1")
        assert "lyrics" not in row.sources


def test_studio_rejects_overlong_lyrics(tmp_path):
    engine = _engine(tmp_path)
    _seed(engine)
    client = _client(engine)

    resp = client.put(
        "/api/studio/tracks/vid1",
        json={"lyrics": "x" * 20001},
    )

    assert resp.status_code == 422


def test_studio_lyrics_fetch_404_for_unknown_track(tmp_path):
    engine = _engine(tmp_path)
    client = _client(engine)

    resp = client.post("/api/studio/tracks/missing/lyrics")

    assert resp.status_code == 404
