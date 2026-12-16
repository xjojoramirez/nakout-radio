#!/usr/bin/env python3
"""Push fetched plain-text lyrics from the local library to live.

The script talks only to the two HTTP APIs:

  GET  <local>/api/library/export
  GET  <live>/api/library/export
  POST <live>/api/library/import[?dry_run=true]

It copies only lyrics data matched by YouTube video id: the ``lyrics`` text,
its ``sources.lyrics`` attribution and the ``lyrics_at`` checked marker. Live
album/year/label/story/charts and every other detail field are preserved.
Tracks that were checked locally and definitively have no lyrics are pushed as
their checked marker (unless live already has lyrics), so live's background
worker does not retry them forever.

The live import route must be enabled for the duration of the push:

  LIBRARY_IMPORT_ENABLED=true

It uses only the standard library, so it runs on any machine with Python 3.10+.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

SCHEMA_VERSION = 1


def _base(value: str) -> str:
    return value.rstrip("/")


def _call(
    method: str,
    url: str,
    *,
    key: str,
    payload: dict | None = None,
    timeout: float,
) -> dict:
    headers = {
        "Authorization": f"Bearer {key}",
        "Accept": "application/json",
    }
    data = None
    if payload is not None:
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(request, timeout=timeout) as response:
            body = response.read()
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        hint = ""
        if exc.code in (404, 422) and "/api/library/import" in url:
            hint = (
                " (the target import route or lyrics schema is missing; "
                "deploy the lyrics backend and set LIBRARY_IMPORT_ENABLED=true)"
            )
        raise SystemExit(
            f"{method} {url} failed with HTTP {exc.code}: {detail}{hint}"
        ) from exc
    except URLError as exc:
        raise SystemExit(f"{method} {url} failed: {exc.reason}") from exc
    try:
        return json.loads(body)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"{method} {url} returned non-JSON data") from exc


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def build_track(
    live_track: dict, local_track: dict
) -> tuple[dict | None, str | None]:
    """Overlay local lyrics onto a live track.

    Returns ``(track, kind)`` where kind is ``"lyrics"`` when lyric text was
    overlaid, ``"miss"`` when only the checked marker was added, or ``None``
    when there is nothing to push.
    """
    local_detail = local_track.get("detail") or {}
    live_detail = live_track.get("detail") or {}
    local_lyrics = _text(local_detail.get("lyrics"))
    local_checked = local_detail.get("lyrics_at")

    if not local_lyrics:
        if not local_checked:
            return None, None
        # A definitive local miss: only mark live checked when live has no
        # lyrics yet, so a live/resynced text is never wiped.
        if _text(live_detail.get("lyrics")):
            return None, None
        if not live_track.get("detail"):
            return None, None
        merged = copy.deepcopy(live_track)
        merged["playlists"] = []
        detail = copy.deepcopy(live_detail)
        detail["lyrics_at"] = local_checked
        merged["detail"] = detail
        return merged, "miss"

    if "lyrics" in set(live_detail.get("locked_fields") or []):
        return None, "locked"

    merged = copy.deepcopy(live_track)
    merged["playlists"] = []
    detail = copy.deepcopy(live_detail)
    detail["lyrics"] = local_detail.get("lyrics")
    if local_checked:
        detail["lyrics_at"] = local_checked
    sources = dict(detail.get("sources") or {})
    local_sources = local_detail.get("sources") or {}
    if "lyrics" in local_sources:
        sources["lyrics"] = local_sources["lyrics"]
    else:
        sources.pop("lyrics", None)
    detail["sources"] = sources
    locks = list(dict.fromkeys(detail.get("locked_fields") or []))
    if (
        "lyrics" in set(local_detail.get("locked_fields") or [])
        and "lyrics" not in locks
    ):
        locks.append("lyrics")
    detail["locked_fields"] = locks
    merged["detail"] = detail
    return merged, "lyrics"


def collect_tracks(
    local_tracks: list[dict], live_tracks: list[dict]
) -> tuple[list[dict], dict[str, int]]:
    """Build the playlist-free push list and summary counts."""
    live_by_id = {
        track.get("youtube_video_id"): track for track in live_tracks
    }
    selected: list[dict] = []
    counts = {
        "lyrics": 0,
        "misses": 0,
        "locked": 0,
        "unmatched": 0,
        "noop": 0,
    }
    for local_track in local_tracks:
        detail = local_track.get("detail") or {}
        if not _text(detail.get("lyrics")) and not detail.get("lyrics_at"):
            continue
        video_id = local_track.get("youtube_video_id")
        live_track = live_by_id.get(video_id)
        if live_track is None:
            counts["unmatched"] += 1
            continue
        track, kind = build_track(live_track, local_track)
        if track is None:
            if kind == "locked":
                counts["locked"] += 1
            else:
                counts["noop"] += 1
            continue
        selected.append(track)
        counts["lyrics" if kind == "lyrics" else "misses"] += 1
    return selected, counts


def _format_result(result: dict) -> list[str]:
    lines = [
        f"  tracks:      {result.get('tracks_created', 0)} created, "
        f"{result.get('tracks_updated', 0)} updated, "
        f"{result.get('tracks_unchanged', 0)} unchanged",
        f"  memberships: {result.get('memberships_added', 0)} added, "
        f"{result.get('memberships_removed', 0)} removed, "
        f"{result.get('tracks_detached', 0)} detached",
        f"  details:     {result.get('details_created', 0)} created, "
        f"{result.get('details_updated', 0)} updated, "
        f"{result.get('details_unchanged', 0)} unchanged",
        f"  charts:      {result.get('charts_replaced', 0)} replaced",
    ]
    if result.get("locked_fields_skipped"):
        lines.append(
            f"  locks:       {result['locked_fields_skipped']} live field(s) kept"
        )
    return lines


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Push fetched local track lyrics to the live Nakout library."
        )
    )
    parser.add_argument(
        "--from",
        dest="source",
        default="http://localhost:8011",
        help="Local base URL (default: http://localhost:8011)",
    )
    parser.add_argument(
        "--to",
        dest="target",
        required=True,
        help="Live base URL, e.g. https://nakout.com",
    )
    parser.add_argument(
        "--key",
        default=os.environ.get("LIBRARY_API_KEY", ""),
        help="Bearer key for the local export (default: $LIBRARY_API_KEY)",
    )
    parser.add_argument(
        "--import-key",
        default=None,
        help="Bearer key for the live import (default: --key)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate and count on live without committing",
    )
    parser.add_argument(
        "--save",
        type=Path,
        help="Write the generated snapshot to this file",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=120.0,
        help="HTTP timeout in seconds (default: 120)",
    )
    args = parser.parse_args(argv)

    source_key = args.key.strip()
    if not source_key:
        parser.error("no local key: pass --key or set LIBRARY_API_KEY")
    import_key = (args.import_key or source_key).strip()

    source = _base(args.source)
    target = _base(args.target)

    local_snapshot = _call(
        "GET",
        f"{source}/api/library/export",
        key=source_key,
        timeout=args.timeout,
    )
    live_snapshot = _call(
        "GET",
        f"{target}/api/library/export",
        key=import_key,
        timeout=args.timeout,
    )
    for label, snapshot in (
        ("local", local_snapshot),
        ("live", live_snapshot),
    ):
        if snapshot.get("schema_version") != SCHEMA_VERSION:
            raise SystemExit(
                f"unsupported {label} snapshot schema_version: "
                f"{snapshot.get('schema_version')!r}"
            )

    local_tracks = local_snapshot.get("tracks") or []
    live_tracks = live_snapshot.get("tracks") or []
    selected_tracks, counts = collect_tracks(local_tracks, live_tracks)

    payload = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "playlists": [],
        "tracks": selected_tracks,
    }

    print(
        f"local snapshot: {len(local_tracks)} tracks, "
        f"{sum(1 for track in local_tracks if track.get('detail'))} details"
    )
    print(
        f"live snapshot:  {len(live_tracks)} tracks, "
        f"{sum(1 for track in live_tracks if track.get('detail'))} details"
    )
    print(
        f"selected:       {len(selected_tracks)} tracks "
        f"({counts['lyrics']} with lyrics, "
        f"{counts['misses']} checked misses)"
    )
    if counts["locked"]:
        print(f"skipped:        {counts['locked']} live-locked lyric field(s)")
    if counts["unmatched"]:
        print(
            f"skipped:        {counts['unmatched']} track(s) with no live match"
        )
    if counts["noop"]:
        print(
            f"skipped:        {counts['noop']} local miss(es) where live "
            "already has lyrics"
        )
    print(f"payload:        {len(selected_tracks)} tracks, 0 playlists")

    if not selected_tracks:
        print("nothing to push")
        return 0

    if args.save:
        args.save.write_text(
            json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        print(f"saved snapshot to {args.save}")

    url = f"{target}/api/library/import"
    if args.dry_run:
        url += "?dry_run=true"
    result = _call(
        "POST",
        url,
        key=import_key,
        payload=payload,
        timeout=args.timeout,
    )
    print("dry run: no live changes applied" if args.dry_run else "pushed")
    for line in _format_result(result):
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
