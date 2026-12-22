import json
from datetime import datetime, timedelta, timezone

from sqlmodel import Session, SQLModel, create_engine, delete, select

from app.broadcast import _load, get_current, play_now
from app.config import get_settings
from app.db import get_session
from app.main import create_app
from app.models import Genre, Playlist, ScheduleSlot, Setting, TrackCache


def _engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/t.db",
        connect_args={"check_same_thread": False},
    )
    SQLModel.metadata.create_all(engine)
    return engine


def _client(engine):
    from fastapi.testclient import TestClient

    def override():
        with Session(engine) as s:
            yield s

    app = create_app()
    app.dependency_overrides[get_session] = override
    return TestClient(app)


def _seed_genre(session, slug, *, default=False, video="vid", duration=200):
    st = Genre(
        name=slug.title(),
        slug=slug,
        is_default=default,
        description=f"{slug} mix.",
    )
    session.add(st)
    session.commit()
    session.refresh(st)
    pl = Playlist(genre_id=st.id, youtube_playlist_id=f"PL-{slug}")
    session.add(pl)
    session.commit()
    session.refresh(pl)
    session.add(
        TrackCache(
            playlist_id=pl.id,
            youtube_video_id=video,
            title="T",
            artist="A",
            position=0,
            duration_seconds=duration,
        )
    )
    session.commit()
    return st


class _KeepOrderRNG:
    """No-op RNG so tests unrelated to shuffling keep the saved order."""

    def shuffle(self, seq):
        return None


def test_now_returns_track_offset_and_server_time(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True)
    body = _client(engine).get("/api/now").json()
    assert body["source"] == "default"
    assert body["genre"]["slug"] == "morning"
    assert body["genre"]["description"] == "morning mix."
    assert body["track"]["youtube_video_id"] == "vid"
    assert body["track"]["volume_offset_db"] == 0.0  # no loudness data
    assert 0 <= body["offset_seconds"] < 200
    assert body["server_time"]
    assert body["phase"] == "playing"
    assert body["next_track"]["youtube_video_id"] == "vid"  # one track, wraps
    assert 201 < body["seconds_until_start"] <= 202  # 200 s + 2 s gap


def test_now_off_air(tmp_path):
    engine = _engine(tmp_path)
    body = _client(engine).get("/api/now").json()
    assert body["source"] == "none"
    assert body["genre"] is None
    assert body["track"] is None
    assert body["offset_seconds"] == 0


def test_now_uses_matching_slot(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        night = _seed_genre(s, "night", video="nv")
        s.add(
            ScheduleSlot(
                genre_id=night.id,
                days_of_week=[0, 1, 2, 3, 4, 5, 6],
                start_time="00:00",
            )
        )
        s.commit()
    body = _client(engine).get("/api/now").json()
    assert body["source"] == "schedule"
    assert body["genre"]["slug"] == "night"


def test_now_falls_back_to_default_when_slot_genre_empty(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True, video="mv")
        empty = Genre(name="Empty", slug="empty")
        s.add(empty)
        s.commit()
        s.refresh(empty)
        s.add(
            ScheduleSlot(
                genre_id=empty.id,
                days_of_week=[0, 1, 2, 3, 4, 5, 6],
                start_time="00:00",
            )
        )
        s.commit()
    body = _client(engine).get("/api/now").json()
    assert body["genre"]["slug"] == "morning"
    assert body["source"] == "default"


def test_now_switches_between_scheduled_genres(tmp_path):
    engine = _engine(tmp_path)
    every_day = [0, 1, 2, 3, 4, 5, 6]
    with Session(engine) as s:
        alpha = _seed_genre(s, "alpha", video="av")
        beta = _seed_genre(s, "beta", video="bv")
        s.add(
            ScheduleSlot(
                genre_id=alpha.id, days_of_week=every_day, start_time="06:00"
            )
        )
        s.add(
            ScheduleSlot(genre_id=beta.id, days_of_week=every_day, start_time="12:00")
        )
        s.commit()
    with Session(engine) as s:
        morning = get_current(s, datetime(2026, 1, 4, 22, 30))  # Mon 06:30 Manila
        assert morning.genre.slug == "alpha"
        assert morning.source == "schedule"
        afternoon = get_current(s, datetime(2026, 1, 5, 5, 0))  # Mon 13:00 Manila
        assert afternoon.genre.slug == "beta"
        assert afternoon.source == "schedule"


def test_get_current_advances_and_persists(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True, duration=200)
    with Session(engine) as s:
        t0 = datetime(2026, 1, 1, 0, 0, 0)
        first = get_current(s, t0)
        assert first.offset_seconds == 0
        second = get_current(s, t0 + timedelta(seconds=30))
        assert second.offset_seconds == 30
        assert s.get(Setting, "broadcast_state") is not None


def test_corrupt_state_is_discarded(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True)
        s.merge(Setting(key="broadcast_state", value="{not json"))
        s.commit()
    body = _client(engine).get("/api/now").json()
    assert body["source"] == "default"
    assert body["genre"]["slug"] == "morning"


def test_load_discards_valid_json_non_object(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        s.merge(Setting(key="broadcast_state", value="[]"))
        s.commit()
        assert _load(s) is None


def test_load_normalizes_aware_timestamp(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        s.merge(
            Setting(
                key="broadcast_state",
                value=json.dumps(
                    {
                        "genre_id": 1,
                        "track_ids": [1],
                        "durations": [200],
                        "index": 0,
                        "started_at_utc": "2026-01-01T00:00:00+00:00",
                    }
                ),
            )
        )
        s.commit()
        state = _load(s)
        assert state is not None
        assert state.started_at.tzinfo is None


def test_load_discards_non_int_genre_id(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        s.merge(
            Setting(
                key="broadcast_state",
                value=json.dumps(
                    {
                        "genre_id": "abc",
                        "track_ids": [1],
                        "durations": [200],
                        "index": 0,
                        "started_at_utc": "2026-01-01T00:00:00",
                    }
                ),
            )
        )
        s.commit()
        assert _load(s) is None


def test_now_recovers_when_snapshot_track_is_gone(tmp_path, monkeypatch):
    monkeypatch.setattr("app.broadcast._rng_factory", lambda seed: _KeepOrderRNG())
    engine = _engine(tmp_path)
    with Session(engine) as s:
        st = _seed_genre(s, "morning", default=True, video="old")
        pl = s.exec(select(Playlist).where(Playlist.genre_id == st.id)).one()
        s.add(
            TrackCache(
                playlist_id=pl.id,
                youtube_video_id="keep",
                title="T",
                artist="A",
                position=1,
                duration_seconds=200,
            )
        )
        s.commit()
        old_id = s.exec(
            select(TrackCache).where(TrackCache.youtube_video_id == "old")
        ).one().id

    client = _client(engine)
    first = client.get("/api/now").json()
    assert first["track"]["youtube_video_id"] == "old"

    with Session(engine) as s:
        s.exec(delete(TrackCache).where(TrackCache.id == old_id))
        s.commit()

    second = client.get("/api/now").json()
    assert second["track"]["youtube_video_id"] == "keep"


def test_build_now_matches_endpoint_shape(tmp_path):
    from datetime import datetime

    from app.routers.now import build_now

    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True, video="bv", duration=200)
        body = build_now(s, datetime(2026, 1, 1, 0, 0, 0))
    assert body.source == "default"
    assert body.genre is not None and body.genre.slug == "morning"
    assert body.track is not None and body.track.youtube_video_id == "bv"
    assert body.offset_seconds == 0
    assert body.server_time


def test_now_reports_gap_between_songs(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True, duration=200)
    with Session(engine) as s:
        t0 = datetime(2026, 1, 1, 0, 0, 0)
        first = get_current(s, t0)
        assert first.phase == "playing"
        assert first.next_track.youtube_video_id == "vid"  # wraps on one track
        assert first.seconds_until_start == 202  # 200 s + 2 s gap

        during = get_current(s, t0 + timedelta(seconds=201))
        assert during.phase == "gap"
        assert during.track.youtube_video_id == "vid"  # previous track stays
        assert during.next_track.youtube_video_id == "vid"  # wraps on one track
        assert 0 < during.seconds_until_start <= 2
        assert during.offset_seconds == 199

        after = get_current(s, t0 + timedelta(seconds=202))
        assert after.phase == "playing"
        assert after.offset_seconds == 0


def test_gap_after_manual_play_but_placement_is_instant(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        st = _seed_genre(s, "morning", default=True, duration=200)
        genre_id = st.id

    with Session(engine) as s:
        t0 = datetime(2026, 1, 1, 0, 0, 0)
        play_now(s, genre_id, "vid", now=t0)
        assert get_current(s, t0).phase == "playing"
        assert get_current(s, t0 + timedelta(seconds=199)).phase == "playing"
        assert get_current(s, t0 + timedelta(seconds=200)).phase == "gap"
        started = get_current(s, t0 + timedelta(seconds=202))
        assert started.phase == "playing"
        assert started.offset_seconds == 0


def test_now_endpoint_serves_gap_fields(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        st = _seed_genre(s, "morning", default=True, duration=200)
        track_id = s.exec(
            select(TrackCache).where(TrackCache.youtube_video_id == "vid")
        ).one().id
        anchor = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(
            seconds=201
        )
        s.merge(
            Setting(
                key="broadcast_state",
                value=json.dumps(
                    {
                        "genre_id": st.id,
                        "track_ids": [track_id],
                        "durations": [200],
                        "index": 0,
                        "started_at_utc": anchor.isoformat(),
                    }
                ),
            )
        )
        s.commit()
    body = _client(engine).get("/api/now").json()
    assert body["phase"] == "gap"
    assert body["track"]["youtube_video_id"] == "vid"
    assert body["next_track"]["youtube_video_id"] == "vid"
    assert 0 < body["seconds_until_start"] <= 2


def test_now_reports_next_track_while_playing(tmp_path, monkeypatch):
    monkeypatch.setattr("app.broadcast._rng_factory", lambda seed: _KeepOrderRNG())
    engine = _engine(tmp_path)
    with Session(engine) as s:
        st = _seed_genre(s, "morning", default=True, video="first", duration=200)
        pl = s.exec(select(Playlist).where(Playlist.genre_id == st.id)).one()
        s.add(
            TrackCache(
                playlist_id=pl.id,
                youtube_video_id="second",
                title="T2",
                artist="A",
                position=1,
                duration_seconds=120,
            )
        )
        s.commit()
    with Session(engine) as s:
        t0 = datetime(2026, 1, 1, 0, 0, 0)
        first = get_current(s, t0)
        assert first.phase == "playing"
        assert first.track.youtube_video_id == "first"
        assert first.next_track.youtube_video_id == "second"
        assert first.seconds_until_start == 202

        later = get_current(s, t0 + timedelta(seconds=30))
        assert later.next_track.youtube_video_id == "second"
        assert later.seconds_until_start == 172


def test_now_endpoint_reports_preload_lead(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True)
    body = _client(engine).get("/api/now").json()
    assert body["preload_lead_seconds"] == get_settings().preload_lead_seconds


def test_broadcast_endpoints_are_coroutines():
    # Regression test for the AnyIO worker-pool deadlock: lock-first route
    # handlers must be coroutine functions so FastAPI serializes their
    # responses on the event loop instead of another worker thread while the
    # request's DB session still holds a connection.
    import inspect

    from app.routers import now, schedule

    assert inspect.iscoroutinefunction(now.now)
    assert inspect.iscoroutinefunction(schedule.schedule_now)


def test_now_track_carries_the_loudness_offset(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        _seed_genre(s, "morning", default=True, video="loud")
        row = s.exec(select(TrackCache)).one()
        row.gain_db = -7.0
        s.add(row)
        s.commit()
    body = _client(engine).get("/api/now").json()
    assert body["track"]["volume_offset_db"] == -2.0
    assert body["next_track"]["volume_offset_db"] == -2.0  # one track, wraps


def test_now_peeks_next_in_manual_queue(tmp_path):
    engine = _engine(tmp_path)
    with Session(engine) as s:
        st = _seed_genre(s, "morning", default=True, video="one", duration=100)
        pl = s.exec(select(Playlist).where(Playlist.genre_id == st.id)).one()
        s.add(
            TrackCache(
                playlist_id=pl.id,
                youtube_video_id="two",
                title="T2",
                artist="A",
                position=1,
                duration_seconds=100,
            )
        )
        s.commit()
        genre_id = st.id
    with Session(engine) as s:
        t0 = datetime(2026, 1, 1, 0, 0, 0)
        play_now(s, genre_id, "one", now=t0)
        state = get_current(s, t0 + timedelta(seconds=10))
        assert state.phase == "playing"
        assert state.track.youtube_video_id == "one"
        assert state.next_track.youtube_video_id == "two"
        assert state.seconds_until_start == 92  # 100 s + 2 s gap - 10 s


def test_now_peeks_across_a_schedule_flip(tmp_path):
    engine = _engine(tmp_path)
    every_day = [0, 1, 2, 3, 4, 5, 6]
    with Session(engine) as s:
        alpha = _seed_genre(s, "alpha", video="av", duration=100)
        beta = _seed_genre(s, "beta", video="bv", duration=100)
        s.add(
            ScheduleSlot(genre_id=alpha.id, days_of_week=every_day, start_time="05:00")
        )
        s.add(
            ScheduleSlot(genre_id=beta.id, days_of_week=every_day, start_time="06:00")
        )
        s.commit()
    with Session(engine) as s:
        # Mon 05:58:30 Manila = Sun 21:58:30 UTC; the track boundary (06:00:12
        # Manila) crosses into beta, so the peek must resolve beta's track.
        t0 = datetime(2026, 1, 4, 21, 58, 30)
        state = get_current(s, t0)
        assert state.genre.slug == "alpha"
        assert state.track.youtube_video_id == "av"
        assert state.next_track.youtube_video_id == "bv"
        assert state.seconds_until_start == 102

        later = get_current(s, t0 + timedelta(seconds=10))
        assert later.next_track.youtube_video_id == "bv"
        assert later.seconds_until_start == 92
