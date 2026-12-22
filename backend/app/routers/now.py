from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlmodel import Session
from starlette.concurrency import run_in_threadpool

from app.broadcast import get_current, utcnow
from app.config import get_settings
from app.db import get_session
from app.routers.genres import tracks_for_genre
from app.schemas import GenreOut, NowOut, TrackOut

router = APIRouter(prefix="/api", tags=["now"])


def build_now(session: Session, ts: datetime) -> NowOut:
    state = get_current(session, ts)
    genre_out = None
    if state.genre is not None:
        genre_out = GenreOut(
            id=state.genre.id,
            name=state.genre.name,
            slug=state.genre.slug,
            is_default=state.genre.is_default,
            color=state.genre.color or "",
            description=state.genre.description,
            track_count=len(tracks_for_genre(session, state.genre.id)),
        )
    return NowOut(
        genre=genre_out,
        track=TrackOut.model_validate(state.track) if state.track else None,
        offset_seconds=state.offset_seconds,
        server_time=ts.replace(tzinfo=timezone.utc).isoformat(),
        source=state.source,
        phase=state.phase,
        next_track=(
            TrackOut.model_validate(state.next_track) if state.next_track else None
        ),
        seconds_until_start=state.seconds_until_start,
        preload_lead_seconds=get_settings().preload_lead_seconds,
    )


@router.get("/now", response_model=NowOut)
async def now(session: Session = Depends(get_session)) -> NowOut:
    # Keep the blocking broadcast/DB work in a worker thread, but keep the
    # route itself a coroutine so FastAPI validates and serializes the
    # response on the event loop.  A sync route would serialize in the same
    # bounded AnyIO worker pool; under a burst, every worker can end up
    # waiting for the broadcast lock while requests that already hold a DB
    # connection wait for a free worker to serialize, deadlocking the pool.
    return await run_in_threadpool(build_now, session, utcnow())
