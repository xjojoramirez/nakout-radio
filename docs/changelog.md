# Changelog

Most recent entries first. Each entry notes whether a Docker container
restart is required (see `AGENTS.md` for the restart commands).

## 2026-12-22 - fix backend worker-pool deadlock in broadcast endpoints

The public `/api/now` and `/api/schedule/now` handlers were synchronous
routes that waited on the global broadcast lock inside the bounded AnyIO
worker thread pool, while their DB sessions kept connections checked out
until FastAPI serialized the response in that same pool. A burst of
requests could fill every worker with lock waiters, leaving the lock holder
waiting for a pooled DB connection and connection-holding requests waiting
for a worker to serialize their responses; the pool timed out every 30s and
the sync `/api/health` handler could no longer respond, marking the
container unhealthy. Both handlers are now coroutine endpoints that offload
their blocking DB/broadcast work with `run_in_threadpool`, so FastAPI
validates and serializes responses on the event loop instead of competing
for a worker slot. `/api/health` is now async as well so container
healthchecks do not depend on the worker pool. Added regression tests
pinning the coroutine endpoints. The frontend dev dependency Vite was also
bumped from 8.3.6 to 8.3.8 to clear the high-severity
`GHSA-p4f5-76q4-ffq7` audit failure that blocked CI; this is a build-time
dependency only.

- Files touched:
  - `backend/app/routers/now.py`
  - `backend/app/routers/schedule.py`
  - `backend/app/main.py`
  - `backend/tests/test_now.py`
  - `backend/tests/test_config.py`
  - `frontend/package.json`
  - `frontend/package-lock.json`
  - `docs/changelog.md`
- **Container restart required?** Yes - both backend and frontend:
  `docker compose up -d --build backend frontend`
- **Verification:**
  - `backend\.venv\Scripts\python.exe -m pytest -q` -> 530 passed, 1 warning
  - `backend\.venv\Scripts\python.exe -m ruff check app tests` -> all checks passed
  - Frontend `npm ci`, lint, typecheck, typecheck:e2e, unit tests -> 388 passed
  - Frontend build, bundle-size check and `npm audit --audit-level=high` ->
    within budget, 0 vulnerabilities
  - Local ASGI burst repro: 80 concurrent `/api/now` requests now complete
    with 200s and the connection pool returns to checkedout=0 (previously
    deadlocked with the pool exhausted).

## 2026-12-16 - plain-text lyrics for tracks

Tracks now have a full plain-text `lyrics` field stored in our own track
details API, alongside the existing short `lyric_snippet` pull-quote. The
public detail payload exposes `lyrics` and a derived `lyrics_source`
attribution; the field is lockable, counts as detail content, and round-trips
through the library export/import like stories. In Studio, the track editor
has a multiline Lyrics box and a **Fetch lyrics** button that queries YouTube
Music by video id via `ytmusicapi` and falls back to LRCLIB by cleaned artist,
title and duration; locked or manually edited lyrics are never overwritten,
and hand edits clear stale provider attribution. The background enrichment
worker also runs a lyrics stage: startup or **Enrich missing** fills plain
lyrics for every unchecked track, remembers definitive misses with `lyrics_at`
and transient failures with `lyrics_error`, and the Studio Library progress
now reports details, stories and lyrics counts. Tracks with existing,
locked or manually edited lyrics are skipped. The radio page's Liner notes
gains a Lyrics tab (only when lyrics exist) that preserves line breaks,
scrolls long text and credits the source. Library export/import carries
`lyrics_at` too, and `scripts/push_lyrics.py` mirrors local lyrics (plus checked
misses) to live without touching any other detail fields or playlists.

- Files touched:
  - `backend/alembic/versions/f9a0b1c2d3e4_track_lyrics.py`
  - `backend/alembic/versions/a0b1c2d3e4f5_track_lyrics_status.py`
  - `backend/app/models.py`
  - `backend/app/schemas.py`
  - `backend/app/track_details.py`
  - `backend/app/library.py`
  - `backend/app/library_schemas.py`
  - `backend/app/enrichment/base.py`
  - `backend/app/enrichment/lyrics.py`
  - `backend/app/enrichment/pipeline.py`
  - `backend/app/enrichment/__init__.py`
  - `backend/app/routers/tracks.py`
  - `backend/requirements.txt`
  - `backend/tests/test_lyrics.py`
  - `backend/tests/test_enrichment.py`
  - `backend/tests/test_migration_track_lyrics.py`
  - `backend/tests/test_library_import.py`
  - `backend/tests/test_push_lyrics.py`
  - `scripts/push_lyrics.py`
  - `frontend/src/types.ts`
  - `frontend/src/api/client.ts`
  - `frontend/src/components/liner/LinerNotes.tsx`
  - `frontend/src/components/liner/LinerNotes.dom.test.tsx`
  - `frontend/src/components/admin/TrackDetailEditor.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `frontend/src/styles/listening-room.css`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `frontend/src/hooks/useTrackDetails.dom.test.ts`
  - `docs/studio/changelog.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — both frontend and backend:
  `docker compose up -d --build backend frontend`
- **Verification:**
  - Backend: `.venv\Scripts\python.exe -m pytest -q` (528 passed),
    `.venv\Scripts\python.exe -m ruff check .` (clean).
  - Frontend: `npm test` (388 passed), `npm run typecheck`, `npm run lint`.
  - Live smoke check of `lookup_youtube_music` returned plain lyrics through
    `ytmusicapi` 1.12.4.

## 2026-12-14 - keep reviewed track titles and artists across playlist syncs

Playlist sync rewrites each track's `title` and `artist` from YouTube, so a
hand-corrected upload (a channel name used as the artist, a mislabelled live
video) would revert on the next sync. A new `track_metadata_overrides` setting
maps a YouTube video id to the reviewed title and artist; both the playlist
sync and the library import apply it, while blank or unknown fields are
ignored.

- Files touched:
  - `backend/app/library.py`
  - `backend/app/sync.py`
  - `backend/tests/test_sync.py`
  - `backend/tests/test_library_import.py`
  - `docs/changelog.md`
- **Container restart required?** Yes — backend only:
  `docker compose up -d --build backend`
- **Verification:**
  - `.venv\Scripts\python.exe -m pytest -q tests/test_sync.py tests/test_library_import.py`
    (24 passed).
  - `.venv\Scripts\python.exe -m ruff check app tests` (clean).

## 2026-12-14 - cue the next track early, buffer it only for the last five seconds

The pre-roll used to play the next track muted for the whole
`PRELOAD_LEAD_SECONDS` window (20 s), downloading and decoding tens of
seconds of a song that might never air. It now cues the video (load + pause)
at the top of a shorter 10 s lead window, then starts muted playback only five
seconds before the boundary. The swap still seeks to the live position, so
the pre-rolled buffer is reused. Connections with Save-Data or an effective
type of `slow-2g`/`2g`/`3g` skip the pre-roll and fall back to the existing 2 s
gap warm load, and muted buffering stays parked while a background app owns
the audio focus.

- Files touched:
  - `frontend/src/hooks/useYouTubePlayer.ts`
  - `frontend/src/hooks/useYouTubePlayer.dom.test.ts`
  - `backend/app/config.py`
  - `backend/app/schemas.py`
  - `backend/.env.example`
  - `backend/tests/test_config.py`
  - `docs/changelog.md`
- **Container restart required?** Yes — both frontend and backend:
  `docker compose up -d --build backend frontend`
- **Verification:**
  - Frontend: `npm test` (383 passed), `npm run typecheck`, `npm run lint`.
  - Backend: `.venv\Scripts\python.exe -m pytest -q` (499 passed),
    `.venv\Scripts\python.exe -m ruff check .`.

## 2026-12-01 - sync the latest live library and broadcast state to local

Live had moved on since the last sync: 12 new tracks, 12 new detail records,
182 new chart rows and 11 new schedule slots. A consistent snapshot of live was
copied over the local database so both sides serve the same library, play
history and broadcast state.

- Took a SQLite backup snapshot of the live database.
- Backed up the local database, stopped the local backend, replaced
  `/data/radio.db` with the live snapshot, restored ownership and removed stale
  `-wal`/`-shm` files, then started the backend.
- Backups: `local-radio-pre-live-sync-20261201.db` and
  `/data/live-radio-snapshot-20261201.db`.
- Files touched:
  - `docs/changelog.md`
  - local and live SQLite databases in their Docker volumes (not tracked)
- **Container restart required?** No rebuild. The local `backend` container was
  stopped and started only to swap the database file.
- **Verification:**
  - Local and live table counts match: 1,163 tracks, 1,127 details, 1,112
    play-history rows, 9,290 chart rows, 11 genres, 11 playlists, 25 schedule
    slots and 13 settings.
  - The `broadcast_state` checksum matches on both sides
    (`3f5dff084aeb948b3a504825339d09f2`), and `video_overrides` is identical.
  - Local and live `/api/now` both reported I Was Only Joking by Rod Stewart
    (`Dbm8ZxIy98I`, 368 seconds, source `schedule`) within one second of each
    other.
  - Local listener check: iframe `Dbm8ZxIy98I`, `readyState: 4`,
    `paused: false`, current time advanced from 0:42 to 0:45.
  - Headless embed test of all 12 newly added uploads: every one reached
    `readyState: 4` and played.
  - `pragma quick_check` is `ok` on both databases.

## 2026-12-01 - split schedule blocks with a block menu instead of moving the slot

Clicking a schedule block opened the edit form directly. Changing the start
time moved the existing slot, so entering 8:00 inside a 7:00-10:30 block made
the 7:00 start disappear. The block menu now separates editing from inserting,
and inserting at 8:00 keeps the 7:00 slot, ends it at 8:00, and runs the new
slot from 8:00 to 10:30.

- Clicking a block in the Week or Day timeline now opens a small menu with
  "Edit slot" and "Insert a slot at HH:MM".
- The insert form preview shows the previous genre ending at the new start,
  the new slot's range and the next slot.
- Changing a start time in the edit form shows a move warning and an
  "Add as a new slot at HH:MM instead" action that leaves the original slot
  untouched.
- The duplicate-start warning now matches the backend: duplicates are rejected
  with 409, not saved with the newer slot winning.
- Files touched:
  - `frontend/src/components/admin/ScheduleTimeline.tsx`
  - `frontend/src/components/admin/SchedulePanel.tsx`
  - `frontend/src/styles/listening-room.css`
  - `frontend/src/components/admin/ScheduleTimeline.dom.test.tsx`
  - `frontend/src/components/admin/SchedulePanel.dom.test.tsx`
  - `docs/superpowers/specs/2026-12-01-schedule-insert-menu-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes, frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm test` - 379 tests passed.
  - `npm run typecheck` - clean.
  - `npm run lint` - clean.
  - Local Studio check on a copy of the live database: a 7:00-10:30 block,
    inserted Grunge at 8:00, and saved. The slot count went from 25 to 26,
    Monday kept 7:00 Alt R&B and added 8:00 Grunge, and the preview showed
    "Before: Alt R&B / Neo-soulfunk now ends at 8:00 AM." and "Next: Reggae
    at 10:30 AM."
  - The edit form showed "This moves the slot from 7:00 AM to 9:00 AM.
    7:00 AM will no longer have a scheduled start." and the add-as-new action.

## 2026-11-27 - swap the unembeddable Redbone video for a playable album upload

The listener page showed Redbone by Childish Gambino but the embed reported
"Video unavailable" while the Studio kept the broadcast live. The Topic video
`4a4zu5t83yY` is blocked in embeds even though the Data API reports
`embeddable: true`. The album upload `C_U8N8MTeLI` plays normally and matches
the 5:27 runtime.

- Replaced the library video for track 6525 with `C_U8N8MTeLI` and moved the
  existing detail record to the new id.
- Added `4a4zu5t83yY -> C_U8N8MTeLI` to `video_overrides`.
- Kept the live broadcast state at index 3 with the 327-second duration.
- Copied a consistent live snapshot back to local so both databases have the
  same library, play history and broadcast state.
- Backups: `/data/live-radio-pre-redbone-fix-20261127.db`,
  `local-radio-pre-live-sync-redbone-20261127.db` and
  `/data/live-radio-snapshot-redbone-20261127.db`.
- Files touched:
  - `docs/changelog.md`
  - local and live SQLite databases in their Docker volumes (not tracked)
- **Container restart required?** No. Data-only change.
- **Verification:**
  - Local and live `/api/now` returned Redbone with `youtube_video_id:
    C_U8N8MTeLI`, `duration_seconds: 327`.
  - Live listener check while Redbone was on air: iframe `C_U8N8MTeLI`,
    `readyState: 4`, `paused: false`, current time advanced from 5:21 to 5:24.
  - Local and live table counts match: 1,151 tracks, 1,115 details, 1,069
    play-history rows, 9,108 chart rows, 11 genres, 11 playlists and 14
    schedule slots. The `broadcast_state` checksum matches.
  - `pragma quick_check` is `ok` on both databases.

## 2026-11-27 - swap the unembeddable Sweat video for the official Topic album upload

The listener page showed Sweat by Inner Circle but the embed reported "Video
unavailable" while the Studio kept the broadcast live. The Topic video
`IevYS8wPrk8` from the 2016 compilation is blocked in embeds even though the
Data API reports `embeddable: true`. The official Topic album upload
`P-i4oRmNbb0` plays normally and runs 3:47.

- Replaced the library video for track 6831 with `P-i4oRmNbb0` and moved the
  existing detail record to the new id.
- Added `IevYS8wPrk8 -> P-i4oRmNbb0` to `video_overrides`.
- Applied the same swap to the live database, restarted Sweat at index 31 of
  the live Reggae run, then copied a consistent live snapshot back to local so
  both databases have the same library, play history and broadcast state.
- Backups: `local-radio-pre-sweat-fix-20261127.db`,
  `/data/live-radio-pre-sweat-fix-20261127.db`,
  `local-radio-pre-live-sync-20261127.db` and
  `/data/live-radio-snapshot-20261127.db`.
- Files touched:
  - `docs/changelog.md`
  - local and live SQLite databases in their Docker volumes (not tracked)
- **Container restart required?** No. Data-only change.
- **Verification:**
  - Local and live `/api/now` report Sweat with `youtube_video_id:
    P-i4oRmNbb0`, `duration_seconds: 227`.
  - Local and live table counts match: 1,151 tracks, 1,115 details, 1,063
    play-history rows, 9,108 chart rows, 11 genres, 11 playlists and 14
    schedule slots. The `broadcast_state` checksum matches.
  - Headless local and live listener checks: iframe `P-i4oRmNbb0`,
    `readyState: 4`, `paused: false`, current time advancing; the page shows
    On air.
  - `pragma quick_check` is `ok` on both databases.

## 2026-11-27 - swap the unembeddable Dawn of Time video for the newer Topic upload

The listener page showed Dawn of Time but never played it while the Studio kept
the broadcast live. The YouTube Topic video `JWd2D9YP4po` returns "Video
unavailable" in the embed even though the Data API still reports
`embeddable: true`. The newer Topic upload `K8nshkSkVcw` plays normally and is
the same 4:19 recording.

- Replaced the library video for track 6834 with `K8nshkSkVcw`, moved the
  existing detail record to the new id, and kept the track at index 9 of the
  current Reggae run.
- Added `JWd2D9YP4po -> K8nshkSkVcw` to the `video_overrides` setting so future
  playlist syncs keep the playable upload.
- Backup: `local-radio-post-dawn-fix-20261127.db`.
- Files touched:
  - `docs/changelog.md`
  - local SQLite database in Docker volume `nakout-radio_radio_data` (not
    tracked)
- **Container restart required?** No. Data-only change.
- **Verification:**
  - `GET /api/now` reports Dawn of Time with `youtube_video_id:
    K8nshkSkVcw`, `duration_seconds: 259`.
  - Headless listener check: iframe `K8nshkSkVcw`, `readyState: 4`,
    `paused: false`, current time advancing; the page shows On air.
  - `pragma quick_check` is `ok`.

## 2026-11-27 - shrink the mobile track title

The listening-room title rendered at 42.9px on a 390px phone, so mid-length
titles hit the two-line clamp and showed an ellipsis. Reduced the phone font
size from `clamp(2rem, 11vw, 2.7rem)` to `clamp(1.7rem, 8.2vw, 2.2rem)`
(about 32px at 390px); long titles now fit in two lines.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - Playwright at 390x844: computed title size 31.98px (was 42.9px);
    "Instant Crush (feat. Julian Casablancas)" renders in two lines with no
    ellipsis.
  - `npm run lint`, `npm run typecheck` and `npm run build` pass.

## 2026-11-26 - apply the reviewed local data to live

Replaced the live radio database with the local snapshot after the 34-track
review, the Peacepipe video swap and the genre descriptions. Live and local
static tables match at the snapshot.

- Live backup: `/home/jojo/nakout-backups/live-radio-pre-live-apply-20261126.db`
  (copy at `C:\Users\SD\nakout-backups\live-radio-pre-live-apply-20261126.db`).
- Local snapshot applied:
  `C:\Users\SD\nakout-backups\local-radio-live-apply-20261126.db`.
- Live state: 1,115 tracks, 1,115 details, 1,102 summaries, 659 stories,
  13 with no summary, 0 needs_review; 11 playlists, 11 genres and 14 schedule
  slots. Reggae and Grunge descriptions are present.
- Peacepipe now points at `zj9geIPYREw`; `ArqULV1JFlw` returns 404 and the
  `video_overrides` setting is present.
- The live backend image at the time of the data push did not include the
  `video_overrides` sync hook. The data is correct now; deploying this change
  makes the override durable. Until then, a live playlist sync would restore
  the Topic video.
- Files touched:
  - `docs/changelog.md`
  - `docs/story-worklist.md`
  - live SQLite database in the live backend volume (not tracked)
- **Container restart required?** The live backend was stopped briefly for
  the database swap and restarted healthy; no image rebuild.
- **Verification:**
  - `/api/library/meta`: 1,115 tracks, 1,115 details, 11 playlists,
    11 genres and 9 standalone tracks.
  - `/api/genres/reggae` and `/api/genres/grunge` return the new
    descriptions.
  - `/api/tracks/zj9geIPYREw` returns the Peacepipe summary and story;
    `/api/tracks/ArqULV1JFlw` is 404.
  - `/api/schedule/today`: 10 slots; `/api/now` is playing.
  - Static table hashes match for `alembic_version`, `genre`, `playlist`,
    `trackcache`, `trackchartentry`, `trackdetail` and `scheduleslot`.
  - `pragma quick_check` is `ok`.

## 2026-11-26 - add Reggae and Grunge genre descriptions

The two playlists added by the live schedule had no About copy. Added
three-line descriptions in the same voice as the other genres: Reggae covers
roots, dub, ska and the Pinoy bands; Grunge covers the '90s alt-rock canon
and the bands that kept the distortion alive.

- Files touched:
  - `docs/changelog.md`
  - local SQLite database in Docker volume `nakout-radio_radio_data` (not
    tracked)
- Backup: `local-radio-post-genre-descriptions-20261126.db`.
- **Container restart required?** No. Data-only change.
- **Verification:**
  - `GET /api/genres/reggae` returns the new 319-character description and
    37 tracks.
  - `GET /api/genres/grunge` returns the new 388-character description and
    89 tracks.
  - `pragma quick_check` is `ok`.

## 2026-11-26 - swap the unembeddable Peacepipe video for the official lyric video

The listener page could not play Peacepipe's Drop Your Gun while the Studio
kept showing the broadcast as live. The YouTube Topic video `ArqULV1JFlw`
returns embed error 150 ("Video unavailable") even though the Data API still
reports `embeddable: true`; the official lyric video `zj9geIPYREw` plays
normally.

- Replaced the track's library video with `zj9geIPYREw` (same recording,
  5:22), moved the existing detail record and prose to the new id, and
  restarted the track in the Reggae run.
- Added a `video_overrides` setting (`{"ArqULV1JFlw": "zj9geIPYREw"}`) and a
  hook in the playlist sync so the dead id is mapped to the playable official
  upload on future syncs. The YouTube playlist itself still contains the
  Topic video; updating it remains the clean long-term fix.
- The listener page now loads the lyric video and reports On air; verified in
  a headless Chromium with the iframe at readyState 4 and advancing.
- Backup: `local-radio-post-peacepipe-fix-20261126.db` (final local state).
- Files touched:
  - `backend/app/library.py`
  - `backend/app/sync.py`
  - `backend/tests/test_sync.py`
  - `docs/changelog.md`
  - local SQLite database in Docker volume `nakout-radio_radio_data` (not
    tracked)
- **Container restart required?** Yes — backend only:
  `docker compose up -d --build backend`
- **Verification:**
  - `backend\.venv\Scripts\python.exe -m pytest -q backend/tests/test_sync.py
    backend/tests/test_library.py backend/tests/test_youtube.py` — 54 passed.
  - `video_overrides` maps `ArqULV1JFlw` to `zj9geIPYREw`; an `IncomingTrack`
    through `apply_video_overrides` returns the lyric id and thumbnail.
  - `GET /api/now` reports Peacepipe — Drop Your Gun with
    `youtube_video_id: zj9geIPYREw`.
  - Headless listener check: iframe `zj9geIPYREw`, `readyState: 4`,
    `paused: false`, current time advancing; the page shows On air.
  - `pragma quick_check` is `ok`.

## 2026-11-26 - review and compose the 34 prose-less live-mirror tracks

Reviewed the 34 records that the live mirror left without a summary. Seven
read-only reviewer agents audited identity, facts, charts and sources; the
composer wrote 21 summaries and 13 stories and filled the empty facts the
sources supported. The review also corrected 16 detail records and three
library artist/title fields locally.

- Prose: 21 summaries and 13 stories, each locked with a source URL. The 13
  records that stay prose-less are covers, karaoke, channel uploads,
  duplicates or DSP-only.
- Detail fixes: Seven Mary Three labels to Mammoth Records and My My
  Billboard Mainstream Rock #19 (1996); The Expendables to Right Time Records
  and 2004-09-28; Fortunate Youth genres to Reggae / Reggae rock; Junior
  Kilat Buwad Suka Sili to track 1 and Party Pipol Ur On TV to Party Pipol Ur
  On Dub TV / Galaxy Records; Isla Era to 2006 / Reggae; Hemp Republic's
  Fireflies to the vocal track 4 and ISRC TCAGD2245921; Peacepipe to Galaxy
  Records; Smashing Pumpkins' Luna summary and link (the old summary was about
  the La Luna nightclub); Bob Marley's Is This Love to Kaya, 1978,
  Tuff Gong / Island.
- Library metadata: OBEreggae to Junior Tucker, V Neck TV to O-Shen and Hatsu
  Kaishi to Enchi, with corrected titles. The O-Shen record also gained a
  summary, album Rascal in Paradise, 2002 and the Hobo House on the Hill
  label.
- Backups: `local-radio-pre-review-20261126.db` (pre-review mirror),
  `local-radio-post-compose-pre-fix-20261126.db` (before the fact fixes) and
  `local-radio-post-review-20261126.db` (final); the correction script is
  `C:\Users\SD\nakout-backups\review-fixes-20261126.py`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
  - local SQLite database in Docker volume `nakout-radio_radio_data` (not
    tracked)
- **Container restart required?** No. Data-only changes; the backend stayed up
  and healthy.
- **Verification:**
  - Local counts: 1,115 tracks, 1,102 summaries, 659 stories, 13 with no
    summary, 456 with no story and 0 needs_review; 493 locked summaries and
    314 locked stories.
  - `pragma quick_check` is `ok`; `/api/library/meta` reports 1,115 tracks,
    1,115 details, 11 playlists and 11 genres; `/api/health` returns HTTP 200.
  - Spot checks: Luna's summary and Wikipedia link are corrected, Is This Love
    is Kaya / 1978 / Tuff Gong / Island, Junior Tucker is 1980 / Island,
    Seven Mary Three labels are Mammoth Records and My My has the Mainstream
    Rock row.
  - `backend\.venv\Scripts\python.exe -m pytest -q backend/tests/test_changelog.py`
    — 13 passed.

## 2026-11-26 - mirror all live data into local

Replaced the local SQLite database with a consistent snapshot of the live
database so local matches production exactly. The library pull ran first, then
the full database swap brought over the schedule, settings and runtime state
the library API does not carry.

- Snapshot: 1,115 tracks (1,151 membership rows), 1,115 details, 9,107 chart
  rows, 11 playlists, 11 genres, 14 schedule slots and 11 settings.
- Local-only records were removed by the mirror: five standalone tracks (Linda
  Ronstadt, Nelly, The Pussycat Dolls, Jennifer Lopez, DJ Kane) and their
  details.
- Backups: `C:\Users\SD\nakout-backups\local-radio-pre-live-pull-20261126.db`,
  `local-radio-pre-mirror-20261126.db`, `live-radio-mirror-20261126.db` and
  `live-snapshot-20261126.json`; the live copy is
  `/home/jojo/nakout-backups/live-radio-mirror-20261126.db`.
- Files touched:
  - `docs/changelog.md`
  - local SQLite database in Docker volume `nakout-radio_radio_data` (not
    tracked)
- **Container restart required?** No image rebuild. The local backend was
  stopped briefly for the database swap and restarted healthy.
- **Verification:**
  - Live and local table hashes are identical for `alembic_version`, `genre`,
    `playlist`, `revokedsession`, `scheduleslot`, `setting`, `trackcache`,
    `trackchartentry`, `trackdetail` and `trackplay`.
  - Local `/api/library/meta`: 1,115 tracks, 9 standalone, 1,115 details,
    11 playlists and 11 genres, matching live.
  - `/api/schedule/today` is identical to live (10 slots today); SQLite
    `pragma quick_check` is `ok`.

## 2026-11-26 - make the favicon crawlable and refresh the search cache

- `/favicon.ico` was falling through the SPA rewrite and returning
  `index.html`, so Google could keep the old mark. The icon build now packs
  the 16, 32 and 48 PNGs into a real ICO and the head links it with
  `sizes="any"`.
- The SVG, PNG and Apple touch icon links carry `?v=2`, and the OG and
  JSON-LD logo URL carries `?v=2`, so crawlers and social cards refetch the
  new files instead of reusing cached ones.
- Files touched:
  - `frontend/index.html`
  - `frontend/vite.config.ts`
  - `frontend/public/favicon.ico`
  - `frontend/scripts/render-icons.mjs`
  - `docs/superpowers/specs/2026-11-26-rebrand-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes, frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run render:icons` pass, ICO has 16, 32 and 48 entries
  - `npm run typecheck` pass
  - `npm test` 36 files, 375 tests pass
  - `npm run lint` pass
  - `npm run build` pass
  - `npm run check:bundle` pass, JS 89.2 kB / 95.0 kB and CSS 17.9 kB / 19.0 kB

## 2026-11-26 - rebrand the public description and icon set

- The public copy now leads with "Always on. Know the music." and describes the
  shared broadcast, the day-long genre turns, and the details behind each song.
  The title, meta description, OG tags, Twitter tags, JSON-LD and README intro
  all use the new voice. No long dashes in the new copy.
- The logo and favicons move from wood and amber to the Listening Room palette:
  graphite `#121a1d`, cream `#e9e4d8` and teal `#79c7b8` on `#090b0e`. The mark
  keeps the tabletop radio shape, with a record for a speaker and liner-note
  lines in the dial.
- `favicon.svg` is a 64px simplification that drops the record grooves, dial
  lines and second knob so the mark survives 16px. The Apple touch and social
  logos get a full-bleed `#090b0e` background.
- Files touched:
  - `frontend/index.html`
  - `frontend/vite.config.ts`
  - `frontend/public/logo.svg`
  - `frontend/public/favicon.svg`
  - `frontend/public/favicon-16.png`
  - `frontend/public/favicon-32.png`
  - `frontend/public/favicon-48.png`
  - `frontend/public/apple-touch-icon.png`
  - `frontend/public/logo-512.png`
  - `frontend/scripts/render-icons.mjs`
  - `README.md`
  - `docs/superpowers/specs/2026-11-26-rebrand-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes, frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run render:icons` pass, five PNGs at 16, 32, 48, 180 and 512
  - 16, 32, 48, 180 and 512 renders inspected against the dark and cream grounds
  - `npm run typecheck` pass
  - `npm test` 36 files, 375 tests pass
  - `npm run lint` pass
  - `npm run build` pass
  - `npm run check:bundle` pass, JS 89.2 kB / 95.0 kB and CSS 17.9 kB / 19.0 kB

## 2026-11-25 - keep the liner notes width stable across mobile tabs

- The listener body now stretches `#root` horizontally while keeping its
  vertical centring. Previously the mobile page shrink-wrapped to the active
  tab's content, so the liner card changed width when switching from Story to
  Details or Charts.
- Story, Details and Charts now share the same 359px liner card and 329px
  panel at a 390px viewport, with no horizontal overflow.
- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 36 files, 375 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Rebuilt Docker frontend measured at 390×844: Story, Details and Charts
    each render the liner at 359px / panel at 329px with no horizontal overflow.

## 2026-11-25 - update the E2E flow for the new Studio

- The end-to-end test now opens the collapsed `+ New genre` form before filling
  the genre fields, and selects the schedule genre with the new `Genre` select
  instead of the removed radio chips.
- Files touched:
  - `frontend/e2e/app.spec.ts`
  - `docs/changelog.md`
- **Container restart required?** No (test-only change).
- **Verification:**
  - `npm run typecheck:e2e` — pass
  - `npm run lint` — pass
  - Playwright E2E against a fresh compose stack on ports 8031/8032 —
    1 test passed (2.5s)

## 2026-11-25 - raise the frontend CSS bundle budget

The Listening Room theme adds a large listener/Studio stylesheet. The gzipped
CSS bundle is 17.9 kB, so the CSS budget moves from 13 kB to 19 kB; the JS
budget stays at 95 kB (current 89.2 kB). This is a CI guard only.

- Files touched:
  - `frontend/scripts/check-bundle-size.mjs`
  - `docs/changelog.md`
- **Container restart required?** No.
- **Verification:**
  - `npm run build` — pass
  - `npm run check:bundle` — pass (JS 89.2/95 kB, CSS 17.9/19 kB)

## 2026-11-25 - dark theme is the default; switcher removed

- Removed the sun/moon theme switch from the listener header, Studio header
  and Studio login.
- Removed the `theme.ts` store, `ThemeSwitch` component and its test, the
  `theme-init.js` boot file and its nginx no-cache rule.
- The app now always renders the original dark Listening Room theme. The
  document keeps `color-scheme: dark` and the dark browser theme colour; no
  script reads or writes a theme preference.
- The Evening Moss light tokens and glass rules remain in
  `listening-room.css` behind `[data-theme="light"]` for a future option, but
  no UI sets that attribute.
- Files touched:
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/pages/AdminPage.tsx`
  - `frontend/src/main.tsx`
  - `frontend/src/styles/listening-room.css`
  - `frontend/index.html`
  - `frontend/nginx.conf`
  - deleted `frontend/src/components/ThemeSwitch.tsx`
  - deleted `frontend/src/components/ThemeSwitch.dom.test.tsx`
  - deleted `frontend/src/theme.ts`
  - deleted `frontend/public/theme-init.js`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 36 files, 375 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked the rebuilt Docker frontend at 1440×1000 and 390×844: dark theme
    renders by default, there is no theme switch in the listener, Studio or
    login, `data-theme` is unset, and there is no horizontal overflow.

## 2026-11-25 - Evening Moss light palette

- The light theme moves to the darkest approved Sea Glass step: page
  `#aec2a9`, frosted panel `#e7f1e4`, ink `#0b1710`, muted `#384e3f`, accent
  `#19462e`. It is still a light theme; the glass cards stay pale and text
  contrast remains strong.
- The glass tint, green shadow, botanical glows and input borders were
  adjusted to match the deeper sage.
- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 37 files, 378 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked the rebuilt Docker frontend at 1440×1000: listener and Studio
    Genres. No horizontal overflow. Contrast: ink 9.7:1, muted 4.8:1, accent
    5.7:1 on the Evening Moss page.

## 2026-11-25 - unframed Sea Glass wash and deeper sage

- Removed the rounded ambient frame and its border. The blurred artwork is now
  full-bleed (`100vw + 24px`, clipped at the body) and starts 60px above the
  page, so it dissolves from the browser edge into the listener page with no
  panel edge or seam.
- Deepened the light palette a step without making it a dark theme: page
  `#d5e1cf`, frosted panel `#f4faf1`, ink `#122019`, muted `#4f6355`, accent
  `#245c3e`, with the glass tint and shadows adjusted to match.
- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 37 files, 378 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked the rebuilt Docker frontend at 1440×1000 and 390×844: the ambient
    fills the full viewport, there is no border or side seam, there is no
    horizontal overflow, and the darker green remains light (12.4:1 ink,
    4.7:1 muted, 5.8:1 accent on the page background).

## 2026-11-25 - Sea Glass light theme, framed ambient and balanced page

The approved light direction is now live:

- Light mode is **Sea Glass**: sage mist background, soft green and warm
  botanical glows, frosted liner notes, dock, Studio cards, rows, login,
  schedule editor and dialogs with a white glass rim and green shadow. The
  accent is a deep sea green; the deck and vinyl stay graphite.
- The `.lr-ambient` div now gets a crisp 1px rounded rim. The artwork moved
  into a blurred pseudo-element (`--lr-art`) so the border is not blurred, and
  a bottom mask fades frame and artwork together without cutting through the
  hero on phones.
- Vertical spacing is balanced: the listener page uses 24px top/bottom padding
  (18px on phones) and centres itself when the content is shorter than the
  viewport, so the gap above the header matches the gap above the dock.
  Mobile width now uses `100%` plus auto margins instead of `100vw`, giving
  even side gutters with a scrollbar.
- Dark mode keeps its existing palette and flat surfaces; the ambient frame
  and balanced page spacing apply to both themes.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `frontend/src/pages/RadioPage.tsx`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 37 files, 378 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked the rebuilt Docker frontend at 1440×1000 and 390×844: Sea Glass
    listener, dark listener, Studio genres, schedule and editor, login and the
    add-playlist dialog. The ambient rim is visible, the frame fades cleanly,
    the page gaps measure 52px above and 48px above the dock, and there is no
    horizontal overflow.
  - Text contrast on the Sea Glass palette: ink 13.2:1, muted 4.8:1, accent
    5.4:1 on the page background.

## 2026-11-25 - light theme and a theme switcher

The Listening Room palette is now a dark/light pair, switchable at runtime:

- Dark keeps the current ink-and-teal look and remains the default when no
  preference is stored. Light uses a warm paper background, ink text and a
  deeper teal that keeps text contrast at AA size.
- A sun/moon switch sits in the listener header, the Studio header and the
  Studio login. First visit follows the OS; an explicit choice is stored in
  `localStorage` and restored before first paint by `public/theme-init.js`
  (same-origin, so it satisfies the Caddy CSP).
- Every listener and Studio surface switches: page glows, cards, fields,
  dialogs, timeline, schedule sheet, toast, library and dock. The turntable
  plinth and vinyl stay graphite in both themes.
- The browser `theme-color` meta and `color-scheme` follow the active theme.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `frontend/src/theme.ts`
  - `frontend/src/components/ThemeSwitch.tsx`
  - `frontend/src/components/ThemeSwitch.dom.test.tsx`
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/pages/AdminPage.tsx`
  - `frontend/src/main.tsx`
  - `frontend/public/theme-init.js`
  - `frontend/index.html`
  - `frontend/nginx.conf`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 37 files, 378 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked the rebuilt Docker frontend in dark and light at 1440×1100 and
    390×844: listener, Studio Genres / Now Playing / Library / Schedule, the
    schedule editor, add-playlist dialog, login, both themes. The switch
    updates live, the stored choice survives reload, a fresh visit follows the
    OS scheme, and there is no horizontal overflow.
  - Checked through Caddy at `https://localhost/` with the CSP active:
    `theme-init.js` loads with `Cache-Control: no-cache`, the light theme is
    applied, and there are no console or CSP errors.

## 2026-11-25 - studio copy polish

The Auto transport now explains itself with “Follow the schedule at the next
slot”. Library’s unassigned filter and row badge say “No Nakout playlist” /
“no Nakout playlist” so the playlist terminology is consistent across the
Studio.

- Files touched:
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 36 files, 375 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked the rebuilt Docker frontend at 390px: no horizontal overflow.

## 2026-11-25 - studio schedule editor and readable week blocks

The schedule is easier to read and edit without losing any existing controls:

- Add/Edit now opens a sticky side editor on desktop and a bottom sheet on
  phones. The calendar stays visible beside it.
- The editor shows the computed start → end time, duration and next slot, warns
  before saving when another slot starts at the same time, and can delete the
  slot in place. The genre picker is a compact select instead of a tall chip
  grid.
- Week blocks wrap their genre names over two lines instead of truncating to a
  single letter; every block keeps the full “genre · time” tooltip and an
  accessible name. The week grid fits the reduced width beside the editor.
- Opening Schedule from a genre card now opens the editor with that genre
  already selected.

- Files touched:
  - `frontend/src/components/admin/SchedulePanel.tsx`
  - `frontend/src/components/admin/SchedulePanel.dom.test.tsx`
  - `frontend/src/pages/AdminPage.dom.test.tsx`
  - `frontend/src/styles/listening-room.css`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 36 files, 375 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Rebuilt Docker frontend checked at 1440×1000 and 390×844: side editor and
    mobile sheet open with the genre prefilled, the computed preview and
    same-start warning render, the week grid fits without horizontal scroll at
    desktop, and there is no page overflow. Screenshots captured of the normal,
    conflict and mobile states.

## 2026-11-25 - studio playlist flow: Nakout playlists and genre shortcuts

Renamed the Studio playlist concept to **Nakout playlist** throughout the
Nakout playlists tab, the add dialog, genre cards, sync actions and popup flow.
Genres now act as the starting point for the station setup:

- Every genre card has the same actions: Add Nakout playlist, Schedule, Play
  now, Edit and a quiet Delete link.
- The New genre form is collapsed behind a `+ New genre` button.
- Add Nakout playlist opens a dialog with the genre already locked, so no
  second genre selection is needed. It supports pasted links and the Nakout
  channel browser, shows link/duplicate validation, and offers "Schedule this
  genre" after a successful add.
- The Nakout playlists tab gained a header add button, per-genre `+ Add`
  buttons, a searchable list, `Sync` / `Sync all` wording and friendly
  “Nakout playlist” row labels instead of raw YouTube IDs (IDs remain in the
  link tooltip).
- Now Playing’s global sync is labelled “Sync Nakout playlists”.

- Files touched:
  - `frontend/src/components/admin/AddPlaylistDialog.tsx` (new)
  - `frontend/src/components/admin/AddPlaylistDialog.dom.test.tsx` (new)
  - `frontend/src/utils/playlist.ts` (new)
  - `frontend/src/components/admin/GenresPanel.tsx`
  - `frontend/src/components/admin/PlaylistsPanel.tsx`
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/pages/AdminPage.tsx`
  - `frontend/src/styles/listening-room.css`
  - the matching DOM tests
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 36 files, 372 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Rebuilt Docker frontend checked at 1440×1000 and 390×844: the genre cards
    wrap cleanly, the locked-genre dialog fits with 10px mobile side margins,
    the Nakout playlists tab shows the new labels and per-group add buttons,
    and there is no horizontal overflow. Screenshots captured.

## 2026-11-25 - make the current schedule row stand out

The active row in Today’s schedule now has a teal wash across the full row, a
3px teal inset bar, a glowing teal dot before the playlist name, semibold name
text and a teal time. The bottom hairline also picks up a teal tint. This makes
the on-air genre easier to spot in the two-column desktop list and the
single-column mobile list.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 372 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Rebuilt Docker frontend checked at 1280×900 and 390×844: active row shows
    the tint, 3px bar, dot, 600 name and teal time; no clipping or horizontal
    overflow. Screenshots captured at both widths.

## 2026-11-25 - remove Instrument Serif and run on two families

Instrument Serif is gone from the app, including the Studio. The Google Fonts
request now loads only Inter (400/500/600) and JetBrains Mono (400/500).
`--font-display` points at Inter, the `--lr-serif` tokens are removed, and the
Studio headings use Inter 600. No serif references remain in the app source.

- Files touched:
  - `frontend/index.html` (font request)
  - `frontend/src/styles/vintage.css` (`--font-display`)
  - `frontend/src/styles/listening-room.css` (`--lr-serif`, Studio heading weight)
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 372 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked the rebuilt Docker frontend: the listener loads only Inter and
    JetBrains Mono, and the only Google Fonts request contains those two
    families. Logged into the Studio at 1440×1000: computed families there are
    only Inter and JetBrains Mono, with Inter 600 headings and no horizontal
    overflow. Screenshots captured of the listener and Studio.

## 2026-11-25 - set section and popup titles in Inter

The “Liner notes” section heading and every `.modal-title` (playlist about,
confirm, changelog, track editor) now use Inter 600 instead of Instrument
Serif. The liner heading is 1rem with −0.01em tracking; modal titles stay at
1.5rem (1.3rem on phones) with −0.025em tracking. No new font was added.
Instrument Serif remains for the Studio’s display headings.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 372 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Rebuilt Docker frontend checked at 1280×900 and 390×844: “Liner notes”
    renders in Inter 600 at 16px, popup titles in Inter 600 at 24px (20.8px on
    phones), one line, no overflow. Screenshots captured of the page and the
    playlist popup at both widths.

## 2026-11-25 - set track titles in Inter

The now-playing track title now uses Inter at weight 600 (down slightly to
`clamp(2.45rem, 4.7vw, 3.7rem)`, tracking −0.038em) instead of Instrument
Serif. No new font was added: the change uses the project's existing Inter
family and matches the wordmark and Studio deck. Instrument Serif still sets
the section headings ("Liner notes", "Today's schedule").

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 372 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Rebuilt Docker frontend checked at 1280×900, 390×844, 360 and 320: the
    title renders in Inter 600, one line, no clipping and no horizontal
    overflow. Screenshots captured at desktop and 390px.

## 2026-11-25 - remove the tagline and enlarge the now-playing kicker

Dropped the editorial “A quiet room, a loud song.” line above the liner notes,
along with its CSS and DOM test. The now-playing kicker (“Alt R&B /
Neo-soulfunk · live now”) is now 0.68rem (10.88px, up from 9.6px) with slightly
tighter tracking, so it reads more clearly without wrapping or clipping.

- Files touched:
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/styles/listening-room.css`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 372 tests pass (the tagline test was removed)
  - `npm run lint` — pass
  - `npm run build` — pass
  - Rebuilt Docker frontend checked at 1280×900 and 390×844: the tagline is
    gone, the kicker renders at 10.88px (294px wide, not clipped) and there is
    no horizontal overflow. Screenshots captured at both widths.

## 2026-11-24 - limit the project to three font families

Removed Bricolage Grotesque and DM Mono from the Google Fonts request and from
the root tokens. The project now uses three families: Inter (body, controls,
wordmark), Instrument Serif (track titles and headings) and JetBrains Mono
(labels, times, metadata). The listener and Studio wordmarks are now Inter with
wide tracking instead of the serif, per the preview annotation. Un-themed
vintage elements also resolve to the same three families, so no dead font
requests remain.

- Files touched:
  - `frontend/index.html` (font request)
  - `frontend/src/styles/vintage.css` (root font tokens)
  - `frontend/src/styles/listening-room.css` (sans wordmarks)
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 373 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Desktop (1280×900) and mobile (390×844) screenshots checked against the
    rebuilt Docker frontend: Inter wordmark, Instrument Serif title, JetBrains
    Mono labels, no other families requested.

## 2026-11-24 - return the vinyl face to black with the art as the centre label

The record now looks like the original deck again: a black vinyl disc with
concentric grooves, and the current track's artwork as a round centre label
(42% of the disc, inset 29%) with a spindle hole and a thin cream ring. The
artwork no longer fills the whole record. The same change applies to the Studio
Now Playing deck. The square plinth, tonearm, and blurred room tint remain.

- Files touched:
  - `frontend/src/components/deck/TurntableDeck.tsx` (art stays on the label)
  - `frontend/src/styles/listening-room.css` (black vinyl + label sizing)
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 373 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked in the rebuilt Docker frontend at 390px: black grooved disc,
    129px round label (42% of the 308px record), artwork inside the label,
    square plinth and tonearm unchanged, no horizontal overflow. A Playwright
    screenshot was captured at 390×844.

## 2026-11-24 - set the record player on a square plinth

The Listening Room deck is now a square graphite plinth (18px radius,
hairline edge, soft shadow). The artwork disc sits on a circular platter inset
8%, with the dashed rotation ring around the platter and the tonearm pivot on
the plinth's top-right corner. The arm idles at −2° and swings to 24° while
playing. The Studio Now Playing deck uses the same plinth.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run build` — pass (CSS-only change; typecheck and the 373 tests were
    unchanged from the previous commit)
  - Checked in the rebuilt Docker frontend at desktop and 390px: square plinth
    with 18px radius, platter inset 8%, pivot on the top-right corner, no
    horizontal overflow. Screenshot captured at 390px.

## 2026-11-24 - restore the tonearm on the artwork disc

The Listening Room disc reads as a turntable again. It now has a slim cream
tonearm on a graphite pivot mounted just outside the disc, a teal centre dot,
and a dark headshell with a teal stylus line. The arm rests at 4° and swings to
24° while the station is playing; the Studio Now Playing deck uses the same
treatment. The RPM badges remain hidden.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run build` — pass (CSS-only change; typecheck and the 373 tests were
    unchanged from the previous commit)
  - Checked in the rebuilt Docker frontend at desktop and 390px: pivot and arm
    are visible, the arm swings to 24°, the pivot stays inside the viewport and
    there is no horizontal overflow.
  - Screenshot captured at 390px: pivot outside the disc, arm over the artwork,
    headshell near the centre label.

## 2026-11-24 - rename the muted-state action to Stop listening

The dock still starts with "Tune in", but the audible/muted-in state now reads
"Stop listening" instead of "Tune out" — clearer for first-time listeners and
screen readers, and less likely to be read as "tune out / ignore". The
underlying action is unchanged: it mutes and unmutes the player.

- Files touched:
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 373 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass

## 2026-11-24 - bring the volume controls into the Listening Room

The player dock's volume knob is now a graphite dial with a glowing teal
indicator, and the horizontal fader is a hairline track with a teal fill and a
round dot thumb. The fader's `--v` custom property moved from the thumb to the
fader root so the fill can track the value. On phones the dock now swaps the
decorative VU meter for the volume controls, keeping them reachable; the dock
tokens also moved onto `body:has(.radio-page.listening-room)` because the dock
is a sibling of `.radio-page`.

- Files touched:
  - `frontend/src/styles/listening-room.css`
  - `frontend/src/components/deck/VolumeFader.tsx`
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 373 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Checked in the rebuilt Docker frontend: at desktop the dock resolves the
    teal tokens, a graphite 36px knob, a 12px teal thumb and a 2px fader
    track; at 390px the volume controls are visible, the VU meter is hidden
    and there is no horizontal overflow.

## 2026-11-24 - apply the Listening Room to the Studio and popups

Extended design option 3 beyond the listener page. The Studio now remaps the
vintage tokens inside `.admin-page`: ink background, teal accent, cream text,
Inter body, JetBrains Mono labels and Instrument Serif headings. The shell uses
a serif wordmark, hairline header, quiet underline tabs, hairline cards/rows,
teal primary buttons and focus rings. The Now Playing deck becomes the same
artwork disc with teal VU bars. All popups (playlist about, confirm, changelog,
track editor) and toasts use a blurred dark overlay with an ink panel and serif
title. Mobile keeps the existing responsive layouts: scrolling tabs, a centred
280px studio deck, a full-height track editor and `dvh`-capped popups.

- Files touched:
  - `frontend/src/styles/listening-room.css` (Studio + popup layer)
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md`
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 373 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass
  - Visual: Studio login and the listener playlist-about popup checked against
    the running Docker frontend; the computed popup shell is #0f1518 with a
    hairline border, Instrument Serif title and Inter body. Studio panels behind
    the login require the admin password, so they were not screenshot-checked.

## 2026-11-24 - add the Listening Room listener theme (design option 3)

Reworked the public radio page into the "Listening Room" direction: the
turntable becomes an artwork disc (the current track's thumbnail fills the
record, with grooves overlaid and a blurred copy tinting the room), the hero
uses Instrument Serif + Inter + JetBrains Mono, and the schedule, liner notes
and floating player dock switch to the ink/cream/teal system. Scoped to
`.radio-page.listening-room`, so the Studio keeps its existing vintage skin.
The Studio reskin is a follow-up, not part of this change. The mockup's
editorial line ("A quiet room, a loud song.") now renders above the liner
notes; the mobile stack stretches the progress bar and schedule to full width,
and the ambient artwork layer no longer causes horizontal scrolling.

- Files touched:
  - `frontend/src/styles/listening-room.css` (new theme layer)
  - `frontend/src/main.tsx` (import the new stylesheet after `vintage.css`)
  - `frontend/src/pages/RadioPage.tsx` (theme class, ambient layer, tagline)
  - `frontend/src/pages/RadioPage.dom.test.tsx` (tagline test)
  - `frontend/src/components/deck/TurntableDeck.tsx` (artwork on the record face)
  - `frontend/index.html` (Instrument Serif, Inter, JetBrains Mono fonts)
  - `docs/superpowers/mockups/2026-11-24-design-directions.html` (reference)
  - `docs/superpowers/specs/2026-11-24-listening-room-design.md` (new spec)
  - `docs/changelog.md`
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm run typecheck` — pass
  - `npm test` — 35 files, 373 tests pass
  - `npm run lint` — pass
  - `npm run build` — pass

## 2026-11-20 - review the six prose-less tracks and push Sikat Na Si Pedro

Reviewed the six records that had no summary or story. Five are cover,
duplicate or metadata-only rows; only Philippine Violators' Sikat Na Si Pedro
had enough sourcing for prose, so that record was corrected and composed.

- Sikat Na Si Pedro (`fEWvdubB3Js`): artist was the YouTube channel Famous or
  Forgotten Music and the album was the Various Artists compilation *Pinoy Bato
  (Pinoy Rock 90s)*; corrected to Philippine Violators, the 1994 album *Sikat
  Na Si Pedro* (Akasha Records, track 1, cat. AKCD-944), and dropped the band
  prefix from the title.
- Prose: a 183-character summary and a 227-character story from the NoBenta
  Bong Espiritu interview, with the song's lyrics supporting the Pedro
  narrative. The summary and corrected edition cite the MusicBrainz release,
  with the catalog number from Discogs; the story cites the interview.
- Push: the corrected identity, six edition fields, two prose fields and all
  eight locks were pushed to live on 2026-11-20. Live memberships stayed at
  1,016 and the track's charts stayed empty; the live import route was enabled
  only for the push and is back on false.
- Review results for the other five: Teeth's Sorry and SANDWICH's Masilungan are
  duplicates of curated records (`ow_huCIxbqU`, `OMyjALB1J_w`); Party Tyme's
  Funkytown is a karaoke cover on the New Wave playlist next to the Lipps Inc.
  original; Equinox Stars' Let's Groove is a licensed Just Dance 2016 cover; For
  Reverse's Envisioned has no coverage beyond DSP metadata. No prose was written
  for those five.
- Totals after the pass: 993 tracks, 988 with a summary, 592 with a story, 5
  with neither, 472 with locked prose.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice only to toggle `LIBRARY_IMPORT_ENABLED` for the push; no
  application code or image changed, and local services were not restarted.
- **Verification:**
  - `detail_tools show fEWvdubB3Js` and `GET /api/tracks/fEWvdubB3Js` return
    Philippine Violators, *Sikat Na Si Pedro*, 1994, Akasha Records, track 1,
    AKCD-944, the composed summary and the story.
  - All eight corrected/composed fields are locked; the summary and edition
    sources are MusicBrainz, except the Discogs catalog number, and the story
    source is the NoBenta interview.
  - Live `GET /api/library/tracks/fEWvdubB3Js` matches local on artist, title,
    album, album_artist, date/year, label, catalog, track, country, summary,
    story and all eight locks. Live totals are 993 tracks and 993 details.
  - `POST /api/library/import` returns 404 after the route was disabled.
  - Pre-fix backups:
    `C:\Users\SD\nakout-backups\local-radio-pre-sikat-fix-20261120.db` and
    `/home/jojo/nakout-backups/live-radio-pre-sikat-20261120.db`;
    correction scripts:
    `C:\Users\SD\nakout-backups\sikat-fix-20261120.py`,
    `C:\Users\SD\nakout-backups\sikat-sources-20261120.py` and
    `C:\Users\SD\nakout-backups\push-sikat-20261120.py`.

## 2026-11-20 - compose and review the 18 new tracks

Composed prose for the 18 tracks that arrived after the 2026-11-11 review, then
audited every record with five read-only reviewer agents and corrected the
prose, editions, credits and chart rows they flagged.

- Composition: 17 summaries and 13 stories. For Reverse — Envisioned stays
  empty because no reputable source exists beyond DSP metadata. Negative Self
  Talk, Glum, I Won't Quit On You, WILLOW's Flowers and Michael Franks' The Lady
  Wants to Know have summaries but no story because no sourced song-specific
  anecdote exists.
- Edition fixes: the seven Hayley Williams tracks moved to the album's
  2025-08-28 release date (Good Ol' Days to 2025-10-29); I Won't Quit On You
  moved from its single metadata to *Ego Death At A Bachelorette Party* track
  17. Michael Franks moved from the 1998 compilation *The Best Of Michael
  Franks: A Backward Glance* to *Sleeping Gypsy* (1977-01-22, Warner Bros.
  Records, track 1) with the original cover.
- Prose corrections: Glum lost an unsupported slow/acoustic claim; Negative
  Self Talk lost unsupported soft/mantra wording; Ice In My OJ corrected the
  Jumping Inside attribution; Kill Me now says they left the city, not the
  desert; Good Ol' Days and its grandfather voicemail are NME-sourced; Warm
  Honey dropped the false claim that WILLOW wrote and produced every song on
  *The 1st*; Paramore's Forgiveness now says first written for *After
  Laughter*, not track one; Claire Rosinkranz's Backyard Boy dropped an
  uncited father name and the video crew.
- Story precision from review: Secondhand Serenade's Broken, Of Mice & Men's
  This One's for You and Belmont's Pushing Daisies were rewritten to match
  their interviews; Belmont now credits Jason Inguagiato as engineer, not
  producer.
- Charts: Glum gained NZ Hot Singles 32 (2025); Good Ol' Days gained US Hot
  Rock & Alternative Songs 41 and NZ Hot Singles 27 (2025); Paramore's
  Forgiveness gained US Hot Rock Songs 35 and NZ Heatseekers 7 (2017). All
  chart rows are locked with their Wikipedia source.
- Credits and tags: Secondhand Serenade gained Composer John Vesely; Of Mice &
  Men gained Producers Joey Sturgis and Nick Sampson; Belmont gained composer,
  producer, engineer, mixing, mastering and vocal-engineer rows and moved to
  Pop Punk / Rock; Warm Honey's label is now MSFTSMusic / Roc Nation /
  Interscope with Soul rock / Pop genres.
- Totals after the pass: 993 tracks, 987 with a summary, 591 with a story, 6
  with neither, 471 with locked prose and 2,006 locked fields. Live matches
  local at the same track, summary, story and locked-prose counts.
- Push: 12 tracks of facts (21 fields), 17 prose records updated and 3 chart
  sets replaced. The live import route was enabled only for the pushes and is
  back on false; live memberships stayed at 1,016.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - documentation and local SQLite data
  only; no application code or image changed. The live backend was recreated
  twice only to toggle `LIBRARY_IMPORT_ENABLED` for the push.
- **Verification:**
  - Every one of the 18 records was read back with `detail_tools show`; each
    prose or corrected fact field has a source URL and a lock, and no field is
    locked without evidence.
  - Live export after the push matches local on all 18 records (prose, facts,
    charts, credits and locks), and live totals are 993 tracks / 987 summaries
    / 591 stories / 1,016 memberships. `POST /api/library/import` returns 404
    after the route was disabled.
  - Public API spot checks: `/api/tracks/M9SP6F2O1Ls` returns *Sleeping Gypsy*
    / 1977 / Warner Bros. Records / track 1, and `/api/tracks/A3NpYhV7V1w`
    returns the rewritten Glum summary and the NZ Hot Singles row.
  - Pre-fix backup:
    `C:\Users\SD\nakout-backups\local-radio-post-compose-pre-review-20261120.db`;
    live pre-push backup:
    `/home/jojo/nakout-backups/live-radio-pre-batch38-20261120.db`; correction
    script: `C:\Users\SD\nakout-backups\review-fixes-20261120-batch38.py`.

## 2026-11-20 - tighten the playlist About modal

Narrowed the playlist **About** modal to the standard 440 px card and gave the
description a looser 1.65 line height. Each non-empty description line now
renders as its own paragraph, so multi-line editorial copy such as "Best for..."
and "Listen when..." reads as separate statements instead of one block.

- Files touched:
  - `frontend/src/components/PlaylistAboutDialog.tsx`
  - `frontend/src/components/PlaylistAboutDialog.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md`
- **Container restart required?** Yes - frontend only:
  `docker compose up -d --build frontend`
- **Verification:**
  - `npm test`: 372 passed across 35 files.
  - `npm run typecheck`, `npm run lint` and `npm run build` clean.
  - `npm run check:bundle` within budget (JS 87.4 kB / 95 kB, CSS 11.3 kB /
    13 kB).

## 2026-11-20 - playlist descriptions for listeners

Every Nakout playlist (genre) now has an optional editorial description of up
to 500 characters, edited in Studio under Genres. Listeners can open an **About
this playlist** modal from the live show name, the dock genre and every row in
Today's schedule. The modal shows the description and the five automatically
derived top artists, and never shows a track list.

- Files touched:
  - Backend:
    - `backend/alembic/versions/e8f9a0b1c2d3_genre_description.py`
    - `backend/app/models.py`
    - `backend/app/routers/admin.py`
    - `backend/app/routers/genres.py`
    - `backend/app/routers/now.py`
    - `backend/app/routers/schedule.py`
    - `backend/app/schemas.py`
  - Frontend:
    - `frontend/src/api/client.ts`
    - `frontend/src/components/PlaylistAboutDialog.tsx`
    - `frontend/src/components/admin/GenresPanel.tsx`
    - `frontend/src/pages/RadioPage.tsx`
    - `frontend/src/styles/vintage.css`
    - `frontend/src/types.ts`
    - `frontend/src/utils/deck.ts`
  - Tests:
    - `backend/tests/test_admin.py`
    - `backend/tests/test_genres.py`
    - `backend/tests/test_migration_genre_description.py`
    - `backend/tests/test_now.py`
    - `backend/tests/test_schedule_today.py`
    - `frontend/src/api/client.test.ts`
    - `frontend/src/components/PlaylistAboutDialog.dom.test.tsx`
    - `frontend/src/components/admin/GenresPanel.dom.test.tsx`
    - `frontend/src/hooks/useTodaySchedule.dom.test.ts`
    - `frontend/src/pages/AdminPage.dom.test.tsx`
    - `frontend/src/pages/RadioPage.dom.test.tsx`
    - `frontend/src/utils/deck.unit.test.ts`
  - Docs:
    - `docs/superpowers/specs/2026-11-20-playlist-descriptions-design.md`
    - `docs/superpowers/plans/2026-11-20-playlist-descriptions.md`
    - `docs/changelog.md`
- **Container restart required?** Yes - frontend and backend:
  `docker compose up -d --build backend frontend`
- **Verification:** backend suite passed (497 tests; `ruff check .` clean);
  frontend suite passed (371 tests across 35 files); `npm run typecheck`,
  `npm run lint` and `npm run build` clean; `npm run check:bundle` within
  budget (JS 87.4 kB / 95 kB, CSS 11.3 kB / 13 kB).

## 2026-11-13 - show Nakout playlist in library track details

The Studio library's track-details modal now has a read-only **Nakout
playlist** section listing the genre queue(s) used in Now Playing that
include the track, with each genre's colour. YouTube source playlist labels
are not shown, and the editable **Genres** field still holds the track's
original editorial genres.

- Files touched:
  - `backend/app/schemas.py`
  - `backend/app/track_details.py`
  - `backend/tests/test_track_details.py`
  - `frontend/src/types.ts`
  - `frontend/src/components/admin/TrackDetailEditor.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md`
- **Container restart required?** Yes - frontend and backend:
  `docker compose up -d --build backend frontend`
- **Verification:** backend suite passed (489 tests; `ruff check app tests`
  clean); frontend suite passed (360 tests across 34 files), `npm run
  typecheck` and `npm run lint` both clean.

## 2026-11-11 - trim home details and simplify credits

The homepage liner-notes Details tab no longer shows ISRC, track number or disc
number; album, album artist, release, label, catalog, genre, BPM, key, country
and language remain. Credits now put the name in readable cream text with the
role in quiet mono type right beside it, separated by thin rules instead of
tiny cramped columns; the source role "Main" is displayed as "Main artist".
Album artist and a Main credit that repeat the on-air artist are hidden, so
only differing credits such as soundtracks and compilations remain. Fact labels
and section headings got a small legibility bump too.

- Files touched:
  - `frontend/src/components/liner/LinerNotes.tsx`
  - `frontend/src/components/liner/LinerNotes.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md`
- **Container restart required?** Yes - frontend only:
  `docker compose up -d --build frontend`
- **Verification:** `npm run typecheck` clean; `npm run lint` clean; full
  frontend suite passed (358 tests).

## 2026-11-11 - pull live, compose batch 37 and push the one-by-one cleanup

Pulled live into local (903 to 917 tracks, 14 new), resolved the remaining
"Release" identities, composed the six eligible tracks, reviewed them and pushed
nine records to live.

- Identity fixes: the two "Release" uploads are Teri DeSario's Fallin'
  (*Moonlight Madness*, 1979) and Mcoy Fundales' Salawikain (*Kami nAPO Muna
  Ulit*, 2007); the New Wave "Release" entry is Industry's State Of The Nation.
  All three artist labels were corrected locally and pushed.
- One-by-one pass: Wolfgang's OPM playlist copy gained a 130-character summary,
  Teeth's Sorry gained a 146-character summary, and Sandwich's Masilungan gained
  a 296-character story. Their duplicates stay empty with no playlist.
- Batch 37: 6 summaries and 5 stories for Teri DeSario, Mcoy Fundales, Paramore,
  Knuckle Puck, LANY and Alesana. Alesana has no story.
- Review fixes: Salawikain's story no longer implies a co-write; Alesana moved
  from 2011 to the 2006 Tragic Hero original; Paramore's label to Fueled by
  Ramen; Knuckle Puck's genres to Rock / Pop Punk.
- Push: 5 tracks and 14 fact fields, 9 prose records (443 unchanged) and 3
  artist names. The import route was enabled only for the push and disabled
  afterwards.
- Local and live: 917 tracks and details, 5 with no prose, 373 with no story and
  452 with locked prose.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - documentation only; the live backend was
  recreated twice only to toggle `LIBRARY_IMPORT_ENABLED`.
- **Verification:**
  - Live export after the push matches local; spot checks include Teri DeSario's
    *Moonlight Madness* facts, the Mcoy Fundales credit, Alesana's 2006 Tragic
    Hero row and the Industry artist label.
  - `POST /api/library/import` returns 404 after disabling the route.
  - Post-push live snapshot:
    `C:\Users\SD\nakout-backups\live-snapshot-post-push-20261111-b.json`.

## 2026-11-11 - push batches 34-36 to live

Enabled the live import route, pushed the reviewed facts and locked prose, then
disabled the route again.

- Facts: 22 tracks updated, 74 fields. Five tracks (Manomano, Pupil, Butterfly
  Carnival, Stonefree, Young Stunna) had no locked facts and only needed prose.
- Prose: 444 tracks selected (442 summaries, 279 stories), 27 updated and 417
  unchanged.
- Live totals after the push: 903 tracks and details, 9 with no prose, 371 with
  no story and 444 with locked prose.
- Verification:
  - The live export after the push matches local on the corrected ids; spot
    checks include Session Road's 2004 *Suntok Sa Buwan*, Sponge Cola's 2007
    *Kami nAPO Muna ULIT*, The Outfield's 1985 *Play Deep*, The Chongkeys' 2006
    *Doobie Nights*, True Faith's OctoArts EMI label and both Glitch *Illementz*
    rows.
  - `POST /api/library/import` returns 404 after disabling the route; the live
    backend was recreated twice only to toggle `LIBRARY_IMPORT_ENABLED`.
  - Post-push live snapshot:
    `C:\Users\SD\nakout-backups\live-snapshot-post-push-20261111.json`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - documentation only; no application code
  or configuration changed.

## 2026-11-11 - review batches 34-36 and correct local facts

Audited the 27 tracks composed in batches thirty-four to thirty-six with six
read-only reviewer agents and applied 23 record corrections in the local
library. The corrections were pushed to live later the same day.

- Edition fixes: both Kjwan tracks to *2StepMarv* / 2006-11-06 / Barnyard Music
  Philippines / EMI Philippines; Rivermaya to *Tuloy Ang Ligaya* / 2001-10-15;
  Rocksteddy's Leslie to 2008 and Superhero to 2007; Sandwich's Selos to
  2008-02-12; both Session Road tracks to *Suntok Sa Buwan* / 2004-09-22, tracks
  7 and 5; Sponge Cola's Tambay to 2011-09-16 and Barkada to *Kami nAPO Muna
  ULIT* / 2007-08-24, disc 1; both Sandwich tracks to 2003, with catalog P4S 001
  on 2 Trick Pony; The Outfield to 1985-11-12; Sugarfree to 2006 *Kami nAPO
  Muna*; Teeth's Darating and Shooting Star to 1999 *I Was a Teenage Tree* and
  Tampo to 1997 *Time Machine*; The Chongkeys' Diksyonaryo to 2006 *Doobie
  Nights* / Galaxy Records; True Faith to the 1994 OctoArts EMI label.
- Prose fixes: Kjwan's Pintura story dropped the MYX award claim; Sandwich's
  Butterfly Carnival story now spells Raimund; The Chongkeys' Diksyonaryo
  summary now describes the 2006 compilation edition.
- Credits: Sponge Cola's Barkada gained Songwriter Jim Paredes; Teeth's Baga at
  Usok gained the band's vocals, guitar, drums, bass and composer credits.
- Cleared or corrected identifiers: The Chongkeys' and Glitch's Parasite ISRCs
  were cleared as later-edition codes; Parasite and Last Laugh gained their CD
  track numbers; Cool Off's stale story timestamp was cleared.
- Open items: Stonefree's Anghel keeps 2006 against Wikipedia's 2007 album date
  and needs a human decision; optional stories for Manomano's Nene, Sandwich's
  Young Stunna, Teeth's Baga at Usok and Shooting Star, The Outfield's Talk To
  Me and Glitch's Last Laugh were left for a later composition pass.
- Local totals: 903 tracks and details, 9 tracks with no prose, 371 with no
  story and 444 with locked prose. Live stays at 417 locked-prose tracks.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No.
- **Verification:**
  - Every corrected field carries an editor source URL and a lock; the applied
    script is `C:\Users\SD\nakout-backups\review-fixes-20261111-batches34-36.py`.
  - Pre-fix backup:
    `C:\Users\SD\nakout-backups\local-radio-pre-review-fixes-20261111.db`.
  - No chart rows were touched, no live change was made and the live import
    route remains `false`.

## 2026-11-11 - compose thirty-sixth story batch locally

Composed the last batch of currently eligible empty tracks in the local
library: 7 summaries and 2 stories. The batch was reviewed with batches 34 and
35 in the same session and remains unpushed.

- Facts: Glitch's Parasite gained album *Illementz*, year 2000 and label
  OctoArts EMI Music, Inc. from the original Philippine CD (3 locked fields).
  Its digital-edition ISRC was written by the composer and cleared by the
  review. The other six tracks already had every fact.
- Prose: 7 summaries; Sugarfree's Batang-Bata Ka Pa and True Faith's Huwag Na
  Lang Kaya (Acoustic Version) also gained stories. Teeth's Darating, Shooting
  Star and Tampo, The Chongkeys' Diksyonaryo and Glitch's Parasite have no story
  because no source gave a song-specific origin anecdote.
- Edition items for the review: Sugarfree's 2021 against the 2006 *Kami nAPO
  Muna*; Teeth's three tracks against the 1999 *I Was a Teenage Tree* and 1997
  *Time Machine*; The Chongkeys' 2023 DistroKid edition against the 2006
  *Doobie Nights*; True Faith's PolyEast label against the 1994 OctoArts EMI
  credit.
- Local totals after composition: 903 tracks and details, 9 tracks with no
  prose, 371 with no story and 444 with locked prose.
- Batch thirty-six ids: `wEfOsYN5MPU`, `8mZpW7_kdmw`, `kItYg1tVvIU`,
  `_NnwjTR2u1w`, `mH3_NV7AK94`, `icH2Zz2Ta_8`, `5L2YT6d16aI`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No.
- **Verification:**
  - All seven records show a locked summary with a source URL; two also show a
    locked story with a source URL; Glitch's three new facts carry the Discogs
    release URL.
  - No contemporary chart rows were added and no live change was made.

## 2026-11-11 - pull live and compose thirty-fifth story batch locally

Pulled the live library into local and composed batch thirty-five in the local
library only. The batch is not reviewed and has not been pushed. Live last
changed on 2026-11-10 with the review push, so the pull carried no new field
values: 903 tracks and details on both sides, 12 details updated for metadata
timestamps and 17 locked fields kept local.

- Facts: Glitch's Last Laugh gained album *Illementz*, year 2000 and label
  OctoArts EMI Music, Inc. from the original Philippine CD (3 locked fields).
  Its digital-reissue ISRC was left empty. No other fact fields changed.
- Prose: 10 tracks gained summaries and 4 gained stories. Session Road's Cool
  Off, Sandwich's Masilungan, Sandwich's Young Stunna, Teeth's Baga at Usok,
  The Outfield's Talk To Me and Glitch's Last Laugh have no story because no
  source gave a song-specific origin anecdote.
- Known edition items for the review: both Session Road tracks store *Session
  Road* / 2017 against the 2004 *Suntok Sa Buwan*; Sponge Cola's Tambay stores
  the 2014 digital edition against the 2011 *Araw Oras Tagpuan*; Sponge Cola's
  Barkada stores the 2012 collection against the 2007 *Kami nAPO Muna ULIT*;
  Sandwich's 2 Trick Pony and Masilungan store 2017 against the 2003 *Thanks to
  the Moon's Gravitational Pull*; The Outfield's Talk To Me stores 1986 against
  the 1985-11-12 *Play Deep*. Glitch's Last Laugh follows the 2000 OctoArts EMI
  CD while Deezer lists the current PolyEast name.
- Local totals: 903 tracks, 903 details, 16 tracks with no prose, 373 with no
  story and 437 with locked prose. Live is unchanged at 417 locked-prose tracks.
- Batch thirty-five ids: `B_6jVnl1MEI`, `DGoQCwFCILg`, `S-097hSJqXk`,
  `7jP02y0wrkk`, `O1s-xVnvC-8`, `OMyjALB1J_w`, `bes56enRMvs`,
  `7TQa9aGybi4`, `TENnDeu2lqo`, `lhng-216UQ4`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No.
- **Verification:**
  - All ten records show a locked summary with a source URL; four also show a
    locked story with a source URL; Glitch's three new facts carry the Discogs
    release URL.
  - Live pull before composition: 903 tracks, 0 created, 12 updated, 891
    unchanged, 0 membership and 0 chart changes, 17 locked fields kept local.
  - Pre-pull backup:
    `C:\Users\SD\nakout-backups\local-radio-pre-live-pull-20261111.db`.
  - No live change was made and the live import route remains `false`.

## 2026-11-10 - document story batches 31-34

Brought `docs/story-worklist.md` up to date with the 2026-11-10 story work:
batches 31-33 (40 tracks) composed, reviewed and pushed to live, including the
27-track review pass (91 fact fields, 51 prose fields and 82 chart rows), and
batch 34 (10 tracks) composed locally with 10 summaries and 7 stories. The
worklist now records the batch 34 edition conflicts, the remaining 26 empty
tracks, and a refreshed next-batch table that excludes the cover/karaoke and
duplicate uploads.

- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - documentation only.
- **Verification:** local counts queried through `docker compose exec -T backend`
  after composition: 903 tracks and details, 26 with no prose, 377 with no story
  and 427 with locked prose; the ten batch 34 ids all have locked summaries and
  seven have locked stories. Live still has 417 locked-prose tracks because
  batch 34 has not been pushed.

## 2026-11-09 - document the CI/CD pipeline

Added `docs/ci-cd.md`, a single reference for how a commit travels from a pull
request to production: the stage table and why checks run cheapest-first,
build-once artifact promotion to GHCR, the nightly k6 canary, operating notes
for red runs and budget/threshold changes, deploy and rollback commands, the
terminology (continuous delivery rather than GitOps) and a file map.

Linked it from the README's Production deploy section and the `AGENTS.md`
runtime notes. Removed the stale "add a CI workflow" entry from
`docs/follow-ups.md`, which had already landed.

- Files touched:
  - `docs/ci-cd.md`
  - `README.md`
  - `AGENTS.md`
  - `docs/follow-ups.md`
  - `docs/changelog.md`
- **Container restart required?** No - documentation only.
- **Verification:** every referenced path, workflow job and step was checked
  against `.github/workflows/ci.yml` and `.github/workflows/load.yml`. No code
  or served configuration changed, so no tests were run.

## 2026-11-09 - add a nightly k6 load test

Added `.github/workflows/load.yml`, a scheduled (03:17 UTC) and manually
dispatchable load canary. It builds the checked-out commit into a throwaway
compose project (`nakout-load`), waits for health, installs k6 on the runner
and runs `load/k6/listener-load.js`:

- 20 virtual users ramping up over 60s against `/api/health`, `/api/genres`,
  `/api/schedule/today` and the frontend through nginx
- 5 listeners holding real WebSocket connections to `/api/ws/listeners`
- thresholds: checks > 99%, failed requests < 1%, p95 < 500 ms, WebSocket
  handshake p95 < 2s and at least one listener message

The summary is uploaded as the `k6-summary` artifact (14 days), container logs
are dumped on failure and the stack is always torn down with `down -v`.
Threshold failures fail the run, so GitHub's default failure notifications
apply; successful nights stay quiet. It never touches production and is not a
pull request gate.

- Files touched:
  - `.github/workflows/load.yml`
  - `load/k6/listener-load.js`
  - `.gitignore`
  - `docs/changelog.md`
- **Container restart required?** No - CI only.
- **Verification:** k6 2.3.0 was run locally against a throwaway compose stack
  (ports 18011/18012): 3,960 requests, 0.00% failed, p95 11 ms, 100% checks,
  35 WebSocket sessions and 155 listener messages, exit 0. The first run
  exposed a reconnect loop in the WebSocket scenario - closing on the first
  broadcast made each VU reconnect about a thousand times per second - fixed
  by holding each connection for 8s. A containerised run failed about 1.2% of
  frontend requests because Docker Desktop's `host.docker.internal` proxy
  refused connections; running k6 on the host, as CI does, passes cleanly.

## 2026-11-09 - fail pull requests that grow the frontend bundle

Added `frontend/scripts/check-bundle-size.mjs` and an `npm run check:bundle`
script. After a production build it sums the gzipped JS and CSS in `dist/`
(gzip level 9, kB) and exits non-zero when either budget is exceeded:

| Type | Current | Budget |
| --- | --- | --- |
| JS | 86.3 kB | 95 kB |
| CSS | 10.9 kB | 13 kB |

The frontend CI job now runs `npm run build` followed by
`npm run check:bundle`, so a feature or dependency that inflates the bundle
fails the pull request with the actual and allowed sizes. Raising a budget is
a one-line change in the script and therefore visible in review;
`BUNDLE_JS_BUDGET_KB` and `BUNDLE_CSS_BUDGET_KB` override the budgets for
local experiments.

- Files touched:
  - `frontend/scripts/check-bundle-size.mjs`
  - `frontend/package.json`
  - `.github/workflows/ci.yml`
  - `docs/changelog.md`
- **Container restart required?** No - CI and tooling only.
- **Verification:** `npm run build` passed; `npm run check:bundle` reports
  JS 86.3 kB / 95 kB and CSS 10.9 kB / 13 kB; forcing
  `BUNDLE_JS_BUDGET_KB=10` exits 1 with the expected overage. The frontend CI
  job runs the same build and check steps on every pull request.

## 2026-11-09 - publish and promote container images on GHCR

CI now publishes the `backend` and `frontend` images to public GitHub
Container Registry packages on every green `main` run:

- `ghcr.io/xjojoramirez/nakout-radio-backend`
- `ghcr.io/xjojoramirez/nakout-radio-frontend`

The `images` job builds once per commit and pushes a tag with the full commit
SHA, using the workflow `GITHUB_TOKEN` (no new secrets) plus OCI source and
revision labels. Pull requests still build and inspect the image locally
without pushing. The frontend image is built with
`VITE_SITE_URL=https://nakout.com`, so the canonical URL, sitemap and Open
Graph tags are correct in production (the old placeholder was
`https://example.invalid`).

A new `promote` job runs after `integration` and `e2e` and retags the exact
pushed image as `latest` with `docker buildx imagetools create`, so `latest`
only ever points at a commit that passed lint, unit tests, the image build,
the compose checks and the browser suite - no rebuild and no new digest.
Workflow concurrency now cancels superseded pull request runs but queues
`main` runs, so a promote is never cancelled halfway.

`docker-compose.yml` gained `image:` entries using `${IMAGE_TAG:-latest}`.
Deploys can pull the artifact CI tested instead of rebuilding on the host:

```bash
IMAGE_TAG=<sha> docker compose pull
IMAGE_TAG=<sha> docker compose up -d --no-build
```

Local development and the CI `integration`/`e2e` jobs still build from source
through `build:` and are unchanged. Deployment stays manual.

- Files touched:
  - `.github/workflows/ci.yml`
  - `docker-compose.yml`
  - `README.md`
  - `AGENTS.md`
  - `docs/changelog.md`
- **Container restart required?** Not for this PR itself, but the compose file
  changed: the first deploy recreates `backend` and `frontend` from the
  published images with
  `IMAGE_TAG=<sha> docker compose pull && docker compose up -d --no-build`.
  `caddy` is unchanged.
- **Verification:** `actionlint` passed; `docker compose config` interpolates
  both images correctly with and without `IMAGE_TAG`; YAML parses. A local
  compose stack built and started with the new image names, the backend
  healthcheck passed and the Playwright E2E suite passed against it. The
  PR-run CI builds and verifies both images without pushing; the `main` run
  after merge verifies the GHCR push and `latest` promotion.

## 2026-11-09 - add Playwright E2E smoke test to CI

Added Playwright 1.65 with a single Chromium smoke test that drives the real
compose stack in a browser: the public homepage on an empty station (including
the WebSocket listener count), the studio login with a wrong and then the
correct password, creating a genre, scheduling it every day, seeing it on the
public schedule, and logging out. External requests (fonts, the YouTube iframe
API) are aborted so the run is deterministic and offline; loudness and
enrichment are disabled in the CI environment.

A new `e2e` CI job starts the compose stack, installs Chromium with
`--with-deps`, runs `npm run test:e2e`, uploads the Playwright report and trace
on failure, and always tears the stack down with `down -v`. The frontend job
also typechecks the E2E sources through `tsconfig.e2e.json`, and oxlint now
covers `e2e/` and the Playwright config. Vitest excludes `e2e/**` so it does
not try to run Playwright specs as unit tests.

- Files touched:
  - `frontend/package.json`
  - `frontend/package-lock.json`
  - `frontend/playwright.config.ts`
  - `frontend/tsconfig.e2e.json`
  - `frontend/e2e/app.spec.ts`
  - `frontend/vite.config.ts`
  - `frontend/.dockerignore`
  - `.gitignore`
  - `.github/workflows/ci.yml`
  - `docs/changelog.md`
- **Container restart required?** No - tests, tooling and docs only.
- **Verification:** `npm run lint`, `npm run typecheck`,
  `npm run typecheck:e2e`, `npm test` (355 unit tests) and `npm run build`
  passed; the E2E suite passed locally against a throwaway compose project
  (`nakout-ci-local`, ports 18011/18012) from a freshly migrated empty
  database, twice, in about 2s per run; the project was then torn down with
  `down -v`.

## 2026-11-09 - add an integration smoke test to CI

Added an `integration` job to `.github/workflows/ci.yml` that runs after the
frontend and backend jobs. It writes a throwaway `backend/.env`, builds the
compose stack with `docker compose -p nakout-ci up -d --build backend
frontend`, and then verifies the real system:

- `/api/health`, `/api/genres` and `/api/schedule/today` on the backend
- the built frontend `index.html`
- the nginx `/api/` reverse proxy through the frontend container
- the admin login/session flow using the real JWT secret from the env file
- Alembic is at `head` and `alembic check` reports no pending model changes
- a WebSocket handshake through nginx to `/api/ws/listeners` (expects
  `{"count": 1}`)

The stack is torn down with `docker compose down -v` even when a step fails,
and container logs are dumped on failure. Loudness and enrichment are disabled
in CI so the job makes no outbound calls.

- Files touched:
  - `.github/workflows/ci.yml`
  - `docs/changelog.md`
- **Container restart required?** No - CI workflow and docs only.
- **Verification:** workflow YAML parses; the same flow was run locally with a
  throwaway compose project (`nakout-ci-local`, ports 18011/18012): all HTTP,
  proxy, admin-session, migration and WebSocket checks passed, then the
  project was torn down with `down -v`.

## 2026-11-09 - upgrade backend dependencies and audit them in CI

Upgraded the backend security surface: FastAPI 0.115.0 to 0.162.2, Starlette
0.38.6 to 1.10.0, PyJWT 2.9.0 to 2.15.1, pytest 8.3.3 to 9.2.0 and
pytest-asyncio 0.24.0 to 1.4.1.post1. Starlette's TestClient now uses
`httpx2`, and the test HMAC keys are at least 32 bytes so PyJWT's
`InsecureKeyLengthWarning` stays meaningful. `pip-audit` is now part of the
backend CI job, gating on `requirements-dev.txt`, and reports no known
vulnerabilities. The frontend runtime base image also moved from
`nginx:1.27-alpine` to `nginx:1.28-alpine`.

Production `SECRET_KEY` should be at least 32 bytes; PyJWT 2.15 warns below
that length.

- Files touched:
  - `backend/requirements.txt`
  - `backend/requirements-dev.txt`
  - `backend/tests/conftest.py`
  - `backend/tests/test_auth.py`
  - `backend/tests/test_changelog.py`
  - `backend/tests/test_queue.py`
  - `frontend/Dockerfile`
  - `.github/workflows/ci.yml`
  - `docs/changelog.md`
- **Container restart required?** Yes - backend and frontend:
  `docker compose up -d --build backend frontend`
- **Verification:** Ruff clean; 487 tests passed with no warnings;
  `pip-audit` reports no known vulnerabilities; backend and frontend images
  build locally (65.1 MB and 26.1 MB).

## 2026-11-09 - build Docker images in CI

Added an `images` job to `.github/workflows/ci.yml` that runs after lint and
tests, builds the backend and frontend images with Buildx, tags each with the
commit SHA, and verifies the loaded image. The GitHub Actions build cache is
kept per service. The frontend build stage moved from the EOL `node:20-alpine`
to `node:24-alpine`, matching CI and Vite 8's Node requirement.

- Files touched:
  - `.github/workflows/ci.yml`
  - `frontend/Dockerfile`
  - `docs/changelog.md`
- **Container restart required?** Yes - frontend only (Dockerfile base image):
  `docker compose up -d --build frontend`
- **Verification:** workflow YAML parses; local `npm run build` passed on
  Node 24; backend and frontend images build locally, and the CI run on this
  branch validates the tagged images.

## 2026-11-09 - add static checks to CI

Added backend Ruff 0.17.4 with `ruff.toml` selecting `E4`, `E7`, `E9`, `F`
and `I`; `E402` is ignored in `alembic/env.py` and `tests/test_ws.py`, which
adjust `sys.path` before importing app modules. Ruff fixed 41 findings, mostly
import ordering plus a few unused imports and one lambda assignment.

Added frontend oxlint 1.92.0 via `npm run lint`, with warnings treated as
errors. It found four unused symbols, all removed. Oxlint was chosen over
ESLint because ESLint 10 currently pulls a dev-only `minimatch` advisory with
no non-breaking fix, which would have regressed the audit gate; oxlint is a
zero-dependency binary.

CI now runs lint before tests in both jobs, and the frontend audit step gates
the full dependency tree now that it reports 0 vulnerabilities.

- Files touched:
  - `.github/workflows/ci.yml`
  - `backend/ruff.toml`
  - `backend/requirements-dev.txt`
  - backend Python files (import ordering, unused imports, one lambda)
  - `frontend/package.json`
  - `frontend/package-lock.json`
  - `frontend/src/api/client.ts`
  - `frontend/src/components/admin/ChangelogDialog.dom.test.tsx`
  - `frontend/src/components/admin/SchedulePanel.dom.test.tsx`
  - `frontend/src/utils/deck.unit.test.ts`
  - `docs/changelog.md`
- **Container restart required?** Yes - backend and frontend:
  `docker compose up -d --build backend frontend`
- **Verification:** `ruff check .` clean; `npm run lint` clean;
  `npm run typecheck` clean; 355 frontend tests and 487 backend tests passed;
  `npm audit` reports 0 vulnerabilities.

## 2026-11-09 - upgrade frontend build and test toolchain

Upgraded Vite 5.4.21 to 8.3.6, Vitest 2.1.9 to 5.1.0,
`@vitejs/plugin-react` 4.7.0 to 6.2.1 and jsdom 25.0.1 to 29.1.1. Vitest 5
provides the jest-dom matcher types through its own entry point, so the test
setup now imports `@testing-library/jest-dom/vitest` and the tsconfig `types`
array drops the generic jest-dom entry. A full `npm audit` now reports 0
vulnerabilities, including the dev-only `tinypool` critical.

- Files touched:
  - `frontend/package.json`
  - `frontend/package-lock.json`
  - `frontend/src/test/setup.ts`
  - `frontend/tsconfig.json`
  - `docs/changelog.md`
- **Container restart required?** Yes - frontend only:
  `docker compose up -d --build frontend`
- **Verification:** `npm run typecheck` clean; `npm test` 355 passed;
  `npm run build` succeeded on Vite 8 (288.73 kB JS / 87.40 kB gzip);
  `npm audit` reports 0 vulnerabilities.

## 2026-11-09 - upgrade react-router-dom to 7

Upgraded `react-router-dom` from 6.30.6 to 7.18.5. The app only uses
`BrowserRouter`, `Routes` and `Route`, which are unchanged in v7, so no
application code changed. This clears the only advisory in a shipped
dependency; `npm audit --omit=dev` now reports 0 vulnerabilities. The six
remaining findings are all dev tooling (Vitest/Vite/esbuild) and are handled
in the next toolchain upgrade.

- Files touched:
  - `frontend/package.json`
  - `frontend/package-lock.json`
  - `docs/changelog.md`
- **Container restart required?** Yes - frontend only:
  `docker compose up -d --build frontend`
- **Verification:** `npm run typecheck` clean; `npm test` 355 passed;
  `npm run build` succeeded; `npm audit --omit=dev` reports 0.

## 2026-11-09 - fix flaky TrackLibraryPanel count assertion

The new CI run on `main` exposed a timing race in
`TrackLibraryPanel.dom.test.tsx`: the test asserted `onCountChange` had been
called immediately after `findByText`, but the component reports the count in a
`useEffect`, so under runner contention the assertion could run before React
flushed passive effects. Wrapped the assertion in `waitFor`, matching the
existing `PlaylistsPanel` and `SchedulePanel` tests.

- Files touched:
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `docs/changelog.md`
- **Container restart required?** No - test and docs only.
- **Verification:** reproduced 2 failures in 40 contention runs before the
  change; after the change, repeat runs plus the full suite must stay green.

## 2026-11-09 - add GitHub Actions CI for unit tests

Added `.github/workflows/ci.yml` running two parallel jobs on every pull
request and on pushes to `main`: the frontend job installs from the lockfile
and runs `tsc --noEmit` plus Vitest, and the backend job runs pytest on Python
3.12. The frontend job gates on production high/critical advisories with
`npm audit --omit=dev --audit-level=high` and prints the full audit without
blocking, so the two deferred dependency upgrades stay visible but do not turn
CI red.

- Files touched:
  - `.github/workflows/ci.yml`
  - `docs/changelog.md`
- **Container restart required?** No - CI and docs only.
- **Verification:** local baseline `npm run typecheck` clean, `npm test` 355
  passed, `pytest -q` 487 passed. The first CI run on this branch is the
  end-to-end check for the workflow itself.

## 2026-11-06 - push batches 29-30 and the 27-30 review corrections to live

Pushed the batch 29-30 prose and every reviewed fact correction from batches
27-30 to production. `LIBRARY_IMPORT_ENABLED` was enabled for the pushes and
restored to `false` afterwards; the live backend was recreated to toggle the
flag and is healthy.

- Facts: 33 tracks, 106 changed fields (album, dates, label, track number, ISRC,
  genres, credits and album artist).
- Prose: 24 tracks updated: the 20 batch 29-30 tracks plus four reviewed tracks
  whose summaries or stories changed (Deftones' CMND/CTRL, Jose Mari Chan,
  Kamikazee's Chiksilog and Eugene Wilde).
- Live locks: five prose fields on four tracks were locked on live from earlier
  pushes, so they were unlocked first, then re-locked by the push.
- Direct live fixes the import route cannot express: the Pierce the Veil track
  identity changed from the label to `Pierce the Veil` / `She Makes Dirty Words
  Sound Pretty`, and Engelbert's *Quando Quando* ISRC was cleared.
- Batch 29 covered the 2005-2006 tribute and original editions (Itchyworms,
  Kamikazee, Kjwan, Siakol, Tito Mina, Kenny Rankin). Batch 30 covered Brownman
  Revival's new facts, Drip, both Kapatid albums, the Deftones US dates, Grin
  Department, Siakol's *Gabay* and Engelbert's 1970 Decca album.
- Live now has 903 tracks and details against 895 local: the eight extra live
  tracks are standalone songs (Ozzy Osbourne, Mr. Mister, The Outfield, three
  Rolling Stones tracks, Wolfgang and The Story So Far) that postdate the last
  local pull. Both libraries have 8 playlists and 345 locked-prose tracks.
- Local totals are 93 tracks with no prose and 428 with no story; live is 96 and
  431 because three of the standalone tracks have no prose.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on `false`.
- **Verification:**
  - All forty reviewed ids match on facts, prose, sources, locks and track
    identity; only the order of `locked_fields` can differ.
  - Public `/api/tracks` spot checks returned Engelbert's *A Man Without Love* /
  1968 / Decca / track 6 with a blank ISRC, Orient Pearl's *Orient Pearl 1* /
  1995 / Tone Def / track 4, and Brownman Revival's *Ayos Din* / 2007 / track 2 /
  ISRC PHBO10700886.
  - Live and local both have 8 unique playlists; memberships are 936 live and
  929 local, all unique, with no duplicates. `/api/schedule/today` matches.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-06 - review batches 27-30 and correct local facts

Ran eight read-only reviewer agents over the forty tracks in batches 27-30 and
applied the findings in the local library. Nothing was pushed; live still has
the pre-review values. Every corrected field is locked with a source URL.

- 33 tracks corrected: 100 fact fields, 9 credit entries, 7 prose fields, one
  ISRC cleared and two library identity fields fixed.
- Batch 27: Itchyworms to *Noontime Show* / 2005-10-11; Deftones' CMND/CTRL to
  2010-05-04; Limp Bizkit to nu metal, rap rock and alternative metal with five
  songwriter credits; Orient Pearl to *Orient Pearl 1* / 1995-05-22 / Tone Def /
  track 4; Jose Mari Chan to 1985 WEA with reachable-source prose; Pierce the
  Veil's artist and title identity fixed, plus 2010-06-22 and bonus track 13;
  Gloc-9 gained two songwriter credits.
- Batch 28: Hilera to 2006-10-30 and punk rock; Join The Club to 2005 on Redrum;
  Kamikazee to *Maharot* / 2006 / track 5; Itchyworms' *Di Na Muli* album artist
  to Various Artists; Glitch to OctoArts EMI and nu metal/rapcore; Greyhoundz to
  EMI Music Philippines; Grin Department to *2Nah Ahgen* / 2001; Eugene Wilde to
  the 1985 *Rappin'* soundtrack; Engelbert's *Quando Quando* to the 1968 *A Man
  Without Love* with the 1998 ISRC cleared.
- Batch 29: Itchyworms to *Kami nAPO Muna* / 2006; Kamikazee to *Maharot* /
  2006; Kjwan to 2004 on Sony Music Philippines; Deftones' *Risk* to the standard
  *Diamond Eyes*; Glitch to OctoArts EMI; Siakol to 1996; Tito Mina to *Tito O.
  Mina* / 1983 on Blackgold; Kenny Rankin to 1980 on Atlantic.
- Batch 30: Brownman Revival gained track 2, 2007-02-22, ISRC PHBO10700886, the
  reggae genre and an album artist; Drip to *Kami nAPO Muna* / 2006 with a story
  naming the band; Kapatid to the 2006 EMI *Luha* and 2003 Sony debut; Deftones'
  *Royal* and *When Girls Telephone Boys* to the standard US dates; Grin
  Department to *2Nah Ahgen* / 2001; Siakol to 2005 on Alpha; Engelbert to the
  1970 Decca *We Made It Happen*.
- Open annotations: the FR-prefixed ISRCs on Itchyworms, Kamikazee and Jose Mari
  Chan are digital-era codes; several pre-1990 albums have no documented release
  day, so year-only dates are stored. No chart claims were found on any of the
  forty tracks.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No.
- **Verification:**
  - Every changed field and every locked field carries a source URL; no locked
    field was left unsourced.
  - Summary lengths are 108-172 characters and story lengths 157-369.
  - Local totals are unchanged: 895 tracks, 895 details, 93 with no prose, 428
    with no story and 345 with locked prose. Live is unchanged at 113 / 441 /
    325.
  - Pre-review backups:
    `C:\Users\SD\nakout-backups\local-radio-pre-batch27-review-20261106.db`,
    `...pre-batch28...`, `...pre-batch29...` and `...pre-batch30...`.
    Post-review backup:
    `C:\Users\SD\nakout-backups\local-radio-post-review-27-30-20261106.db`;
    change report:
    `C:\Users\SD\nakout-backups\review-corrections-27-30-20261106.json`.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-06 - compose thirtieth story batch locally

Composed batch thirty in the local library only. The batch is not reviewed and
has not been pushed.

- Facts: Brownman Revival's Paniwalaan Mo gained album *Ayos Din*, year 2007
  and label Sony BMG Music Entertainment (3 locked fields). Its track number 2
  is verified but not writable through `detail_tools`, and the recording has no
  ISRC. No other fact fields changed.
- Prose: 10 tracks gained summaries and 7 gained stories. Kapatid's Prayer,
  Deftones' When Girls Telephone Boys and Grin Department's Picture Mo Inday
  have no story because no source gave a song-specific origin anecdote.
- Known edition items for the review: Drip's 2012 collection against the 2006
  *Kami nAPO Muna*; Introvoys' 2010 reissue against 1994 and the misleading
  `(Live)` tag; Kapatid's *Luha* 2021 against 2006 and *KAPATID* 2021 against
  2003, both with Universal Philippines against the original EMI/Sony credits;
  Grin Department's 2009 date against 2001; Siakol's *Kabilang Mundo* 2006
  against a possible 2005 CD; and Engelbert's 2017 Decca reissue against the
  1970 *We Made It Happen*. Deftones' Royal and When Girls Telephone Boys
  verify clean, though the 2010-04-23 date remains a canonical-date question.
- Local totals: 895 tracks, 895 details, 93 tracks with no prose, 428 with no
  story and 345 with locked prose. Live is unchanged at 113 / 441 / 325.
- Batch thirty ids: `IhthDnQWrZw`, `8gSxdKK2Bz4`, `8Hl1eNn5rHQ`,
  `9CWSKyy4p7Q`, `xQciT9ZXbgQ`, `Tx9svogMLlk`, `oPvWJFbiakI`,
  `m14z8PirD2w`, `iE3mRENrmZg`, `blhEVJkgAtQ`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No.
- **Verification:**
  - All ten records show a locked summary with a source URL; seven also show a
    locked story with a source URL; Brownman Revival's three new facts carry the
    MusicBrainz release URL.
  - Pre-review backup:
    `C:\Users\SD\nakout-backups\local-radio-pre-batch30-review-20261106.db`.
  - No live change was made and the live import route remains `false`.

## 2026-11-06 - compose twenty-ninth story batch locally

Composed batch twenty-nine in the local library only. The batch is not reviewed
and has not been pushed; the review will run when batch thirty starts.

- Facts: no fact fields changed; every track already had an album, year, label,
  ISRC and credits.
- Prose: 10 tracks gained summaries and 6 gained stories. Kamikazee, Glitch,
  Siakol and Tito Mina have no story because no source gave a song-specific
  origin anecdote.
- Known edition items for the review: Itchyworms' 2012 *Kami Napo Muna The
  Collection* against the 2006 *Kami nAPO Muna*; Kamikazee's 2014 reissue
  against *Maharot* (2006); Kjwan's 2015 reissue against 2004 and `Kjwan Music`
  against Sony Music Philippines; Deftones' *Diamond Eyes (Deluxe)* against the
  standard album; Glitch's PolyEast label against OctoArts EMI; Siakol's 2005
  digital date against the 1996 original; Tito Mina's 2009 *SCE: Both in Love*
  against the 1983 *Tito O. Mina* LP on Blackgold; and Kenny Rankin's 2009 Rhino
  Atlantic reissue against the 1980 Atlantic original. The Francis M and Kitchie
  Nadal tribute placements are correct.
- Local totals: 895 tracks, 895 details, 103 tracks with no prose, 435 with no
  story and 335 with locked prose. Live is unchanged at 113 / 441 / 325.
- Batch twenty-nine ids: `YcnkTNBksb4`, `EiR87BGeiAE`, `qEDxfghgSOE`,
  `y52jDU7Vl9E`, `zdTiI3rtbP4`, `-1mH96_bVM0`, `4tzPTNcBuUA`,
  `8ytpdC-Hn1g`, `oydXQThKkO4`, `q3fbglFvBN8`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No.
- **Verification:**
  - All ten records show a locked summary with a source URL; six also show a
    locked story with a source URL.
  - Pre-review backup:
    `C:\Users\SD\nakout-backups\local-radio-pre-batch29-review-20261106.db`.
  - No live change was made and the live import route remains `false`.

## 2026-11-06 - push twenty-eighth story batch to live

Pushed batch twenty-eight to production without a separate reviewer pass; the
track details/story review is still pending. `LIBRARY_IMPORT_ENABLED` was
enabled on the live backend for the push and restored to `false` afterwards;
the live backend was recreated to toggle the flag and is healthy.

- Facts: no fact fields changed; every track already had an album, year, label,
  ISRC and credits.
- Prose: 10 tracks updated (10 summaries and 7 stories); 315 previously locked
  tracks were already current on live.
- Known review items: Hilera's 2014 reissue against the 2006 original (date and
  genre also differ); Join The Club's 2016 reissue against 2005; Kamikazee's
  *Their Greatest Hits* 2015 against *Maharot* (2006, track 5); Itchyworms'
  2019 soundtrack against the 2016 PhilPop compilation and a Janine Teñoso
  album artist; Glitch's PolyEast label and Pop genre against the 2000 OctoArts
  EMI credit; Greyhoundz's `Greyhoundz` label and 2024 Dutch ISRC; Grin
  Department's 2009 date against 2001 and the `2NAH Ahgen` casing; Eugene
  Wilde's *Hits Anthology* against the 1985 *Rappin'* soundtrack; and
  Engelbert's 2023 *Dance Album* metadata against the 1968 *A Man Without Love*
  recording. Glitch, Greyhoundz and Grin Department have no story.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 113 tracks with no prose, 441 with no
  story and 325 with locked prose. Batch twenty-eight ids: `qsH59dPs6TE`,
  `uB7T72AfxBQ`, `v52-Acb-rvg`, `rBUuKRXFknQ`, `kJhW-QXFpHM`,
  `_21qeXs3i5Y`, `nC9o8Djv_sw`, `mPuClJykoSI`, `XQPrywW28x8`,
  `j2etakoV-rg`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match apart from `generated_at`.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks; only the order of `locked_fields`
    differs.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-06 - push twenty-seventh story batch to live

Pushed batch twenty-seven to production without a separate reviewer pass; the
track details/story review is still pending. `LIBRARY_IMPORT_ENABLED` was
enabled on the live backend for the push and restored to `false` afterwards;
the live backend was recreated to toggle the flag and is healthy.

- Facts: 3 tracks, 11 changed fields.
- Prose: 10 tracks updated (10 summaries and 5 stories); 305 previously locked
  tracks were already current on live.
- Restored batch seventeen entries: Boldstar — *Kumot At Unan*, Brownman
  Revival — *Dahan Dahan* and Dicta License — *Ang Ating Araw*.
- Fact changes: Boldstar to *Kami nAPO Muna* (2006, Universal Records, track 8,
  PH, Songwriter Danny Javier); Dicta License's release date to 2005-09-21; and
  Pierce The Veil's *Selfish Machines* (2010, Equal Vision Records) with
  songwriter credits Vic Fuentes and Jonny Craig.
- Known review items: Gloc-9's release date (2007-03-16 against 2007-05-20) and
  missing songwriter credits; Itchyworms' *Noon Time Show* / 2014 against the
  original *Noontime Show* / 2005; Deftones' 2010-04-23 date against 2010-05-04;
  Limp Bizkit's Pop/Rock genres and `ZZ` ISRC prefix; Orient Pearl's 2020
  compilation against *Orient Pearl 1* (1994/1995, track 4) and a 2020 ISRC;
  Jose Mari Chan's 2019 Universal reissue against the 1985 WEA original, with a
  login-gated Scribd songbook source; and Pierce The Veil's library artist/title
  mismatch, missing ISRC and *Selfish Machines* placement.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 123 tracks with no prose, 448 with no
  story and 315 with locked prose. Batch twenty-seven ids: `FP75Ps4DuwA`,
  `YVNIhxP80GA`, `QSj3gaMJ5Mw`, `B1ZpqEFCAoQ`, `HEZ2E_nkMhY`,
  `QY2Izgkku0Q`, `2i6-xwzCs0k`, `eAGF_t9Cb8A`, `Gsm_8mdKsoA`,
  `EhJoM1PKGhw`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match apart from `generated_at`.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks; only the order of `locked_fields`
    differs.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-06 - push twenty-sixth story batch to live

Pushed batch twenty-six to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 10 tracks, 25 changed fields.
- Prose: 10 tracks updated (10 summaries and 8 stories); 295 previously locked
  tracks were already current on live.
- Edition, label and genre corrections: Rico Blanco's *Bye Bye Na* to *Himig
  Handog Love Songs 2: Love The 2nd Time* (2003-12-01, Star Records, track 1),
  not the 2016 digital single; Parokya Ni Edgar's release date and year to
  2003, not the 2014 digital reissue; Rivermaya's *Awit Ng Kabataan* to the
  self-titled *Rivermaya* (1994-11, track 10), not *Greatest Hits* 2001;
  Teeth's *Laklak* to the self-titled *Teeth* (1995, track 6) with alternative
  rock/grunge genres, not *Dogs Can Fly* 2003; Brownman Revival's genres to
  reggae; Deftones' *Street Carp* to *White Pony* (2000-06-20, Maverick, track
  5) with the original ISRC USMV20000034, not the 2020 deluxe edition; Limp
  Bizkit's genres to nu metal/grunge; Siakol's label to Synergy Music
  Corporation; Karen Wyman's label to Columbia; and Larusso's label to EMI
  Music France.
- Prose fixes: Parokya Ni Edgar's summary dropped the unsupported "instead of
  frontman Chito Miranda" clause and its story now names the song and band;
  Teeth's story says the re-recording crossed over into the mainstream rather
  than "for mainstream radio"; Brownman Revival's story source now points at
  the Rey Valera page for the authorship; Larusso's story now names *On ne
  s'aimera plus jamais* and leads with its origin; and Karen Wyman's summary
  and story were restored from the pre-live-mirror backup because the live
  mirror had cleared them. Limp Bizkit and Siakol have no story because no
  source gave a song-specific origin anecdote.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 133 tracks with no prose, 453 with no
  story and 305 with locked prose. Batch twenty-six ids: `LIuXKqwozeU`,
  `w2pVa1NJaEQ`, `41OKPv-i7hk`, `rEc7z_SHDQA`, `gMftByc4cJ0`,
  `yt86EOxIgwE`, `_Ss4KLVTirw`, `vfJRLQdzHgg`, `JFE-cVPrVAQ`,
  `Z3rBpv7Wdgw`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match apart from `generated_at`.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks; only the order of `locked_fields`
    differs.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push twenty-fifth story batch to live

Pushed batch twenty-five to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 10 tracks, 35 changed fields.
- Prose: 10 tracks updated (10 summaries and 8 stories); 285 previously locked
  tracks were already current on live.
- Edition corrections: Wolfgang's Anino genres to hard rock/alternative metal;
  Sandwich's Sugod to 24 February 2006 on EMI Philippines; Sponge Cola's
  Jeepney to Palabas (2004-10-18, Sony BMG Music Philippines); Kamikazee's
  Unang Tikim to May 2009; Deftones' Feiticeira to White Pony (2000-06-20,
  Maverick, ISRC USMV20000030); Limp Bizkit's Show Me What You Got to
  1999-06-22 on Flip/Interscope; Wolfgang's Halik Ni Hudas to the self-titled
  1995 debut on Tone Def Records; Russell Hitchcock's label to Arista with
  Goffin/King and Michael Lloyd credits and a year-only date; The Beach Boys'
  California Dreamin' to Made in U.S.A. (1986-07-07, disc 2 track 6); and
  Silverstein's Call It Karma to Discovering the Waterfront (2005-08-16,
  Victory, track 11, ISRC USVIC0525711, post-hardcore).
- Prose fixes: Kamikazee's summary now names 4:20 and Hot Mami; Deftones'
  summary regained the possessive apostrophe; Silverstein's summary dropped the
  incorrect Neil Boshart co-writer credit; and The Beach Boys' story now cites
  Made in U.S.A. and says electric rather than 12-string guitar.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 143 tracks with no prose, 461 with no
  story and 295 with locked prose. Batch twenty-five ids: `y6lB5NA_MTc`,
  `2wpCG2DsbRs`, `sZoahxuHQDc`, `zI9XFq5-AnE`, `4VxsE1YHUck`,
  `S5D3W8FnR7I`, `5w5Ct6m_Ero`, `B-SvRkRhQM8`, `_SjWyd7LxZ8`,
  `qDypM0OWy7Q`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push twenty-fourth story batch to live

Pushed batch twenty-four to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 7 tracks, 13 changed fields.
- Prose: 10 tracks updated (10 summaries and 6 stories); 275 previously locked
  tracks were already current on live.
- Edition corrections: Teeth's genres to alternative rock/grunge; Tropical
  Depression's Bilog Na Naman Ang Buwan to the 1994 Viva album; Gloc-9's label
  to Star Records; Greyhoundz's Pigface to the album casing 7 Corners of Your
  Game on Sony Music Philippines; Weedd's Long Hair to 1995; Jim Capaldi's Old
  Photographs to Carrere; and COLORS' Never Mind to the 1985 Discomagic
  12-inch with Italo-disco genres.
- Prose fixes: Cueshé's summary now dates Pasensya Na as the February 2007
  fourth single rather than August 2006; Weedd's summary dropped the
  unsupported school-haircut-protest claim; COLORS' summary was tightened and
  its recording story added.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 153 tracks with no prose, 469 with no
  story and 285 with locked prose. Batch twenty-four ids: `xPzSx8YlEhE`,
  `Yc6gQHdsod0`, `_MQHBr-2c_E`, `c7bFBOwdIlw`, `IPzNdVw72wU`,
  `kk2xqXFQilY`, `iy9BxkHq-X0`, `eQwcypxIVqw`, `I1NQ3tMpbwM`,
  `cRGqiBjnEqc`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push twenty-third story batch to live

Pushed batch twenty-three to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 9 tracks, 49 changed fields. Grin Department had prose only.
- Prose: 10 tracks updated (10 summaries and 5 stories); 265 previously locked
  tracks were already current on live.
- Edition corrections: Kitchie Nadal's label and songwriter credit; Parokya ni
  Edgar's Harana to Buruguduystunstugudunstuy (1997, track 17); Sandwich's
  Betamax to 2008-02-12 on EMI Philippines, with its story corrected; Yano's
  Senti to 1994-06-30, track 11, with its Main credit restored; Deftones' Korea
  to 2000-06-20 on Maverick at track 8; Slapshock's Anino Mo to 2002-06-02 on
  EMI Philippines; Seals & Crofts' First Love to 1980-06 on Warner Bros.
  Records; Torch's Build Me Up Buttercup clarified as a 1983 cover reissued in
  2016; and New Found Glory's Stay (I Missed You) to 2007-09-18 on Drive-Thru
  Records. Grin Department keeps the 2008 self-titled edition that matches the
  upload.
- Prose fixes: Sandwich's story no longer places Sugod on S Marks the Spot;
  Slapshock's summary dropped the unsourced Tagalog-language claim.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 163 tracks with no prose, 475 with no
  story and 275 with locked prose. Batch twenty-three ids: `2J2_bkJ_UG4`,
  `4hmodo8yDCo`, `yBn842DCdjI`, `OO_uTxR98nE`, `4I5TV6ZHokM`,
  `mBiouDt-Nt4`, `1OA84A4NPlk`, `mN6y6RE852g`, `ynyUCfqWiUs`,
  `KvUsCHDBv4c`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push twenty-second story batch to live

Pushed batch twenty-two to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 10 tracks, 47 changed fields.
- Prose: 10 tracks updated (10 summaries and 7 stories); 255 previously locked
  tracks were already current on live.
- Edition corrections: Rivermaya's Liwanag sa Dilim to the December 2004
  special edition of Between the Stars and Waves; Sugarfree's Prom to
  Dramachine (2004-02-19, with producer credits); Kamikazee's Ambisyoso to
  Maharot (2006-01-16, track 9); Orange & Lemons' empty record filled with
  Strike Whilst the Iron Is Hot (2005-04-28, track 2); Greyhoundz's Party At
  802 label to Sony Music Philippines with the 1999-07-29 CD date; Queso's
  Angee Rozul credit changed to Co-Producer; The Youth's Basura to Album Na
  Walang Pamagat (1994, PolyCosmic Records); Regina Spektor's The Call to the
  2009 Sire single; Eric Gadd's credits and summary clarified while keeping
  the 2014 short-edit fields; and Neck Deep's Parachute to pop punk/
  alternative rock with producer and writer credits.
- Prose fixes: Kamikazee's summary no longer says the wished-for objects come
  free; Eric Gadd's summary identifies the 2014 single as the shorter edit.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 173 tracks with no prose, 480 with no
  story and 265 with locked prose. Batch twenty-two ids: `5duJxdXc0T4`,
  `eVmH6KScvSE`, `2ZbZL4Pc1YU`, `2vYtbUabbsQ`, `inTQVH2BiCg`,
  `4YBq8g3NkAY`, `dljGqOHOkHA`, `pCEUpVukAe8`, `jYxL0v7bwB0`,
  `boo0AhpPwZk`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push twenty-first story batch to live

Pushed batch twenty-one to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 10 tracks, 51 changed fields.
- Prose: 10 tracks updated (10 summaries and 4 stories); 245 previously locked
  tracks were already current on live.
- Edition corrections: Sugarfree's Burnout to Sa Wakas (2003-01-28); Sponge
  Cola's Bitiw to Transit (2006-09-08); Kamikazee's Halik to Romantico
  (2012-03); Rico Blanco's Antukin to 2008-08-08; Deftones' MX to 1997-10-28;
  Limp Bizkit's Just Like This to 1999-06-22 on Flip/Interscope; Datu's Tribe
  to Pinoy rock/heavy metal; Tiffany's It's the Lover to 1988-11-21 on MCA;
  Lou Bega's Angelina to 2001-05-28 on Unicade Music; and New Found Glory's
  The Promise to the canonical album title, 2007-09-18 and Drive-Thru Records.
- Prose fixes: Kamikazee's summary now calls Halik a love song; Deftones' MX
  story attributes the long silences to the track, not the album; New Found
  Glory's story now says the When in Rome original was reintroduced by
  Napoleon Dynamite, not that the cover plays in the film.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 183 tracks with no prose, 487 with no
  story and 255 with locked prose. Batch twenty-one ids: `d0n3vgtsnzY`,
  `cdBMMoX3O3s`, `iyHhNTd0OwU`, `HBWng9xZNN8`, `k9kgN2938lI`,
  `cxd4dpbySXg`, `nqH3UDnaO-4`, `ukqBUGKTXMg`, `vQ0CQmAUMfM`,
  `X7-pvbkofyg`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, sources and locks.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push twentieth story batch to live

Pushed batch twenty to production. `LIBRARY_IMPORT_ENABLED` was enabled on the
live backend for the push and restored to `false` afterwards; the live backend
was recreated to toggle the flag and is healthy.

- Facts: 10 tracks, 52 changed fields.
- Prose: 10 tracks updated (10 summaries and 3 stories); 235 previously locked
  tracks were already current on live.
- Edition corrections: Itchyworms to Noontime Show (2005-10-11); Join The Club
  to 2005 on Redrum Music/Warner Music Philippines; Cueshé's label to Musiko
  Records; Imago to 2001-06-27; Deftones' Rickets to 1997-10-28; Limp Bizkit's
  9 Teen 90 Nine to 1999-06-22 on Flip/Interscope; Teeth's Laklak to the 1995
  self-titled album, track 6; Jose Mari Chan to Constant Change (1989-05-25);
  Fatima Rainey's album title cleaned, label Warner Music Sweden, track 2 and
  ISRC SEPQA9641020; Neck Deep's December (again) identified as the 2016
  Hopeless single, 2016-07-18, track 1 and ISRC USHR21679012.
- Prose fix: Itchyworms' story no longer claims the SPOT.ph songwriting advice
  was the specific backstory of Beer.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 193 tracks with no prose, 491 with no
  story and 245 with locked prose. Batch twenty ids: `hv2C-tJrcrs`,
  `Wa8S8MlrqFU`, `2gBIoxRVd-M`, `8KLzefx02mE`, `5WC_tw2q7C8`,
  `nIC4J7_Y9Ig`, `askPs708P4Q`, `UV4snWQJHhs`, `6-DSCo1s-S0`,
  `lROGjLQQHAg`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, prose, cover, sources and locks.
  - Playlist ids and the 929 track memberships are unique in both exports.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push nineteenth story batch to live

Pushed batch nineteen to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 10 tracks, 56 changed fields.
- Prose: 10 tracks updated (10 summaries and 6 stories); 225 previously locked
  tracks were already current on live.
- Edition corrections: Yano to the self-titled 1994 Alpha album; Rivermaya to
  Tuloy ang Ligaya (2001-10-15); Parokya Ni Edgar to Gulong Itlog Gulong
  (1999-08); Kamikazee to Maharot (2006-01-16); Greyhoundz to Sony Music
  Philippines; Deftones to Maverick (1995-10-03); Wolfgang to Semenelin
  (1996-06-15); Top Suzara to Carry On (2006); Europe to the 1985 Italo disco
  12-inch on Shure Music; Taking Back Sunday to Victory Records (2004-07-27).
- Europe is the Italian Italo disco trio, not the Swedish rock band; the
  summary names Stefano Urso, Luigi C. Swother and Roberto Russo.
- Prose fixes: Yano's story now avoids the unsupported phonetic-respelling
  claim; Kamikazee's story credits Chito Miranda and Kaye Abad; Greyhoundz's
  guest list moved from summary to credits; Top Suzara gained a story and lost
  the stale former-Freestyle wording.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 203 tracks with no prose, 494 with no
  story and 235 with locked prose. Batch nineteen ids: `h_gFoFatzNE`,
  `XvZCJHP6rkI`, `TSfXeEodCTw`, `-9KU0T3wZH8`, `lSPh7dJM4lc`, `T-De_zAKxwU`,
  `N7VOppMpo2o`, `N9YuNQWiu6E`, `A3_rTPV4d2k`, `WxXI16_c1iQ`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, country,
    credits, summary, story, sources and locks.
  - No duplicate playlist ids or duplicate track memberships.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - push eighteenth story batch to live

Pushed batch eighteen to production. `LIBRARY_IMPORT_ENABLED` was enabled on
the live backend for the push and restored to `false` afterwards; the live
backend was recreated to toggle the flag and is healthy.

- Facts: 9 tracks, 36 changed fields. Saosin had no locked fact fields and was
  skipped by the facts push.
- Prose: 10 tracks updated (10 summaries and 6 stories); 215 previously locked
  tracks were already current on live.
- Charts: four Industry rows added and locked: Australia (Kent Music Report)
  78, Italy (Hit Parade) 3, Sweden 10 and Billboard Hot 100 81.
- Library identity: live `trackcache.artist` for `pWTUc_nZKG8` corrected from
  Release to Industry; the detail album artist is Industry.
- Live and local now both have 895 tracks, 895 details, 8 playlists, 8 genres,
  9 schedule slots, 6066 chart rows, 213 tracks with no prose, 500 with no
  story and 225 with locked prose. Batch eighteen ids: `12eR72YJM64`,
  `GRJqHELAA54`, `gBDeQdtHCX0`, `PhQpuXwWJEk`, `XhCBruock0E`, `1sHmtERxHMw`,
  `xOQg24J5fWk`, `cU9q06KoVzo`, `pWTUc_nZKG8`, `ZJh4a1TNdJs`.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No image rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED` and is now back on
  `false`.
- **Verification:**
  - Live and local exports both return 895 tracks and 8 playlists.
  - Live and local `/api/library/meta` match.
  - Live and local `/api/schedule/today` match.
  - All ten batch tracks match on album, release facts, genres, credits,
    summary, story, charts and locks; only `locked_fields` ordering differs.
  - Live public `/api/tracks/pWTUc_nZKG8` returns Industry, 1984 and four
    chart rows.
  - No duplicate playlist ids or duplicate track memberships remain.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - compose and review eighteenth story batch

Composed ten more tracks locally from the live mirror. Batch eighteen is local
only; nothing was pushed. The pre-batch local database is backed up at
`C:/Users/SD/nakout-backups/local-radio-pre-batch18-20261105-110126.db`.

- Composed 10 tracks: 10 summaries and 6 stories. Rivermaya, Kamikazee, Datu's
  Tribe and Saosin have no story because no source gave a song-specific origin
  anecdote. Slapshock's story was added after review from the EMI Philippines
  press release archived at Titik Pilipino.
- Reviewer corrections on nine tracks: Rivermaya to Atomic Bomb (1997-01-31,
  track 2); Parokya Ni Edgar to Khangkhungkherrnitz (1996, track 9, ISRC
  FR6V82353109); Sugarfree to the canonical Sa Wakas date (2003-01-28);
  Kamikazee to Kami nAPO Muna (2006, track 3); Deftones to Around the Fur
  (1997-10-28, Maverick, disc 1); Slapshock to 2006-05-26 with alternative
  metal/metalcore genres; Jose Mari Chan to Constant Change (1989-05-25);
  Datu's Tribe album casing, 1995 date and Pinoy rock/heavy metal genres; and
  Release to Industry (album artist, 1984, track 5, new wave).
- The Release upload is actually Industry's recording. The library artist and
  detail album artist were corrected to Industry. Four weekly chart rows were
  added and locked: Australia (Kent Music Report) 78, Italy (Hit Parade) 3,
  Sweden 10 and Billboard Hot 100 81.
- Every changed fact field is locked with its source URL. Current local totals:
  895 tracks, 895 details, 8 playlists, 8 genres, 9 schedule slots and 6066
  chart rows. Remaining: 213 tracks with no prose, 500 with no story and 225
  with locked prose.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - local library data and docs only.
- **Verification:**
  - `GET /api/library/export` returns 200 with 895 tracks and 8 playlists.
  - `/api/library/meta`: 895 tracks, 895 details, 8 playlists, 8 genres.
  - `/api/schedule/today` unchanged: the same 8 slots and current slot 2.
  - Public `/api/tracks/<id>` for all ten batch tracks returns the corrected
    album/year and summary/story; Industry returns four chart rows.
  - No duplicate playlist ids or duplicate track memberships remain.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests`: 487 passed.

## 2026-11-05 - mirror live library and schedule data into local

Replaced the local SQLite database with a consistent snapshot of the live
database so the local station now matches production, including the schedule.
The local-only batch seventeen records and local test schedules were
overwritten; the pre-mirror database is backed up at
`C:/Users/SD/nakout-backups/local-radio-pre-live-mirror-20261105-102635.db`.
The live snapshot itself is at
`C:/Users/SD/nakout-backups/live-radio-mirror-2026-11-05.db`.

- Snapshot: 895 unique tracks (929 playlist memberships), 895 details, 6062
  chart rows, 8 playlists, 8 genres, 9 schedule slots and 10 settings.
- Local and live now return identical `/api/library/meta` counts and identical
  `/api/schedule/today` payloads.
- Static table comparison matched exactly for genre, playlist, trackcache,
  trackdetail, trackchartentry and scheduleslot. Only the runtime trackplay
  and broadcast_state tables moved after the local restart.
- Remaining after mirror: 223 tracks with no prose, 506 with no story, 215 with
  locked prose.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - local library data and docs only. The
  local backend was stopped briefly for the database swap and restarted
  healthy.
- **Verification:**
  - Live and local `/api/library/meta`: 895 tracks, 895 details, 8 playlists,
    8 genres.
  - Live and local `/api/schedule/today`: same 8 slots and current slot 2.
  - Local database integrity check: ok.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests/test_changelog.py`:
    13 passed.

## 2026-11-05 - repair duplicate local NU Metal playlist

A local playlist sync left two `playlist` rows for the same YouTube playlist
id (`PLa-l4IQg3DDs`, NU Metal), each with the same 120 tracks. The library
export rejected the duplicate memberships and returned 500. Removed the newer
row and its 120 duplicate memberships; the original keeps all 120 tracks.

- Post-batch sync: 7 tracks added (4 with summaries, 3 without), all eight
  playlists refreshed. Local now has 902 tracks, 216 with no prose, 504 with no
  story and 225 with locked prose.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - local library data and docs only.
- **Verification:**
  - `GET /api/library/export` returns 200 with 902 tracks and 8 playlists.
  - No duplicate `(youtube_video_id, playlist_id)` memberships remain.

## 2026-11-05 - compose and review seventeenth story batch

Pulled the current live library into local, then composed and reviewed ten
more tracks. Batch seventeen is local only; nothing was pushed.

- Pull: live had 895 tracks (5 created, 15 updated, 1 detail updated) and 8
  playlists; local now has 895 tracks and 895 details. The five new live tracks
  arrived with summaries (two with stories), so they joined the no-story
  backlog, not the no-prose backlog; no memberships were removed.
- Composed 10 tracks: 10 summaries and 6 stories. Greyhoundz, Jim Capaldi,
  Karen Wyman and Datu's Tribe had a sourced song-specific story during
  composition; Boldstar and Deftones gained theirs after review. Brownman
  Revival, Cueshé, Dicta License and Fatima Rainey have no story because no
  source gave a song-specific origin anecdote.
- Reviewer corrections on eight tracks: Boldstar to Kami nAPO Muna (2006,
  Universal Records, track 8, PH); Cueshé genres to pop rock and a rewritten
  summary; Dicta License release date 2005-09-21; Greyhoundz label Sony Music
  Philippines; Deftones label Maverick and release date 1995-10-03; Jim Capaldi
  label Carrere / EMI; Karen Wyman label Columbia; Fatima Rainey album, 1997
  date, Warner Music Sweden label, track 2 and ISRC SEPQA9641020.
- Every corrected fact field is locked with a source URL. The added stories and
  the rewritten Cueshé summary are locked with their sources.
- Remaining: 213 tracks with no prose, 500 with no story, 225 with locked prose.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md`
- **Container restart required?** No - docs and local library data only.
- **Verification:**
  - Local export: 895 tracks, 213 with no summary, 500 with no story, 225 with
    locked prose; the 213 no-prose tracks split 137 OPM Tunog Kalye, 30 NU
    Metal, 16 Classic Love Songs, 11 Pinoy Bato, 10 New Wave and 9 Emo Night.
  - All ten composed records are `curated`; summaries are 95-163 characters and
    the six stories are 224-290 characters.
  - Every changed fact field and every new or rewritten prose field has a
    `sources` URL and a lock; spot checks confirmed Boldstar track 8, 2006 and
    PH; Deftones 1995-10-03 and Maverick; Fatima Rainey track 2, 1997 and
    SEPQA9641020.
  - Post-batch live dry-run: 6 local detail records differ from live (the
    reviewed batch), 34 locked fields kept local, and 0 membership or chart
    changes.
  - `backend/.venv/Scripts/python.exe -m pytest -q backend/tests/test_changelog.py`:
    13 passed.

## 2026-10-30 - push story batch sixteen to live

Pushed the reviewed batch sixteen to production.

- Facts: 9 tracks updated, 24 changed fields (album, release date/year, label,
  track number and genres); 0 tracks created or detached, 0 membership or chart
  changes. Sleeping With Sirens had no locked fact fields and was skipped.
- Stories: 215 locked tracks selected (213 summaries, 135 stories); 10 tracks
  updated, 205 unchanged. Live now has 667 summaries, 387 stories and 215
  locked-prose tracks.
- No chart rows changed.
- Live import was enabled only for the push and is disabled again; an
  authenticated dry-run POST to `/api/library/import` returns 404.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No repo rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED`.
- **Verification:**
  - Live and local both have 890 tracks and 890 details.
  - All ten batch sixteen ids match on facts, summary/story, locks and charts.
  - Public API spot checks returned FreeMan 1995-04 track 13, Sincerely Yours
    1993 track 8, and Giyang 1995-11-14 with its three genres.
  - Import route returns 404 with import off.

## 2026-10-30 - compose and review sixteenth story batch

Pulled live before composing, then composed and reviewed ten more tracks.
At composition time batch sixteen was local only; live still had 205
locked-prose tracks.

- Pull: 1 track updated (Francis M) and 2 locked prose fields kept local; both
  libraries stayed at 890 tracks.
- Composed 10 tracks: 10 summaries and 7 stories (Bamboo, Disturbed and
  Razorback have no song-specific anecdote; Razorback's album-title story was
  cleared at review). Remaining: 223 tracks with no prose, 503 with no story,
  215 with locked prose.
- Reviewer corrections: 24 fact-field changes on nine tracks. Original editions
  for Francis M (FreeMan, 1995-04, Musiko/BMG, track 13) and Chris Walker
  (Sincerely Yours, 1993, Pendulum, track 8); Bamboo date 2007-02-16 and genre;
  Agaw Agimat label Alpha Records, 1995, rock; Dong Abay label Synergy Music
  Corporation; Limp Bizkit label Flip/Interscope and nu metal/rap metal;
  Disturbed date 2000-03-07 and nu metal; Juris date 2012-09-21; Razorback date
  1995-11-14 and heavy metal/hard rock/Pinoy rock genres.
- Prose: two stories were adjusted (Dong Abay's engineer credit, Juris's
  film-theme wording) and Razorback's off-topic story was cleared. Francis M's
  Evil Stepsisters typo was fixed before review.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No - docs and local data only.
- **Verification:**
  - 10 records checked: summaries 97-176 chars, stories 189-311 where present;
    every locked field has an http source.
  - Fact fields locked with Wikipedia, MusicBrainz, Deezer, Discogs or
    BusinessMirror sources.
  - All 10 public `/api/tracks/<id>` checks returned 200.
  - Library counts: 890 details, 667 with prose, 223 without, 503 without a
    story, 215 with locked prose.
  - Live was not pushed.

## 2026-10-30 - push story batches thirteen to fifteen to live

Pushed the three reviewed local batches to production.

- Facts: 27 tracks updated, 105 changed fields (album, album artist, release
  date/year, label, track number, ISRC, genres and credits); 0 tracks created or
  detached, 0 membership or chart changes. Three tracks had no locked fact
  fields and were skipped.
- Stories: 205 locked tracks selected (203 summaries, 128 stories); 30 tracks
  updated, 175 unchanged. Live now has 205 tracks with locked prose, 657
  summaries and 380 stories.
- Charts: Boys Town Gang's eight 1982 weekly rows replaced the empty live chart
  for `PErizgPzwHM`.
- Two verification gaps were closed after the first pass: Brownman Revival's
  album artist was added, and Alamid's old acoustic-single ISRC was cleared.
- Live import was enabled only for the push and is disabled again; an
  authenticated dry-run POST to `/api/library/import` returns 404.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No repo rebuild. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED`.
- **Verification:**
  - Live and local both have 890 tracks and 890 details.
  - All 30 pushed tracks match locally on facts, summary/story, locks and
    charts; live has 657 summaries, 380 stories and 205 locked-prose tracks.
  - Public API spot checks returned the corrected albums, years, labels and the
    eight Boys Town Gang chart rows.
  - Import route returns 404 with import off.

## 2026-10-30 - compose and review fifteenth story batch

Composed and reviewed ten more tracks locally. Batch fifteen is local only;
live still carries the 175 previously pushed tracks.

- Composed 10 tracks: 10 summaries and 9 stories (White Lion has no cited
  song-specific anecdote). Remaining: 233 tracks with no prose, 510 with no
  story, 205 with locked prose.
- Reviewer corrections: 37 fact-field changes on nine tracks. Original editions
  for Alamid (Alamid, 1994, Warner Music Philippines, track 4), After Image
  (Tag-Ulan, Tag-Araw, 1994, Dyna, track 8), Limp Bizkit (Three Dollar Bill,
  Y'all$, 1997-07-01, Flip/Interscope, track 9), Slapshock (Novena, 2004), Ella
  May Saison (Language of Soul, 1993, track 1), Juan Dela Cruz Band (Kahit Anong
  Mangyari, 1981, Blackgold, track 2) and Pierce The Veil (Selfish Machines,
  2010-06-22, track 4); White Lion date/genres; Brownman Revival track number
  and album artist. Alamid's acoustic-single ISRC was cleared.
- Five prose fields were adjusted after review: Brownman Revival now names the
  original Ikaw ang Aking Mahal, White Lion's summary dropped an unsupported
  clause, Ella May Saison gained the second writer and correct sequencing, and
  Juan Dela Cruz Band's No Touch story dropped a four-year claim.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No - docs and local data only.
- **Verification:**
  - 10 records checked: summaries 100-171 chars, stories 152-296 chars, every
    summary/story locked with an http source, no wiki markup.
  - Fact fields locked with Wikipedia, MusicBrainz, Deezer or Apple Music
    sources; `detail_tools show` matches the reviewed values.
  - All 10 public `/api/tracks/<id>` checks returned 200 with the corrected
    album/year.
  - Library counts: 890 details, 657 with prose, 233 without, 510 without a
    story, 205 with locked prose.

## 2026-10-30 - compose and review fourteenth story batch

Composed and reviewed ten more tracks locally. Batch fourteen is local only;
live still carries the 175 previously pushed tracks.

- Composed 10 tracks: 10 summaries and 9 stories (Greyhoundz has no cited
  song-specific anecdote). Remaining: 243 tracks with no prose, 519 with no
  story, 195 with locked prose.
- Reviewer corrections: 30 fact fields on eight tracks. Original editions for
  Scorpions (Blackout, 1982-03-08, Harvest/EMI), Rivermaya (Trip, 1996-02-14,
  BMG, track 4), Kamikazee (Romantico, 2012-03, track 11), Jose Mari Chan
  (Constant Change, 1989-05-25, track 2), Juan Dela Cruz Band (Kahit Anong
  Mangyari, 1981, Blackgold, track 1) and Boys Town Gang (Disc Charge, 1981,
  Moby Dick); Deftones label/date (Maverick, 1995-10-03); Greyhoundz label
  (PolyEast); plus provider genres on Juan Dela Cruz and Boys Town Gang.
- Five stories were rewritten after review (Deftones, Jose Mari Chan, Juan Dela
  Cruz Band, Neck Deep and Boys Town Gang) and Chiqui Pineda gained a sourced
  story. Boys Town Gang's eight 1982 weekly chart rows were added locally and
  `charts` was locked.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No - docs and local data only.
- **Verification:**
  - 10 records checked: summaries 114-171 chars, stories 245-338 chars, every
    summary/story locked with an http source, no wiki markup.
  - 30 corrected fact fields on 8 tracks locked with Wikipedia and MusicBrainz
    sources; prose sources include GMA and the artist's own blog. `detail_tools
    show` matches the reviewed values.
  - All 10 public `/api/tracks/<id>` checks returned 200 with the corrected
    album/year; Boys Town Gang returned 8 chart rows.
  - Library counts: 890 details, 647 with prose, 243 without, 519 without a
    story, 195 with locked prose.

## 2026-10-30 - pull live and compose thirteenth story batch

Pulled the current live library into local, then composed and reviewed ten more
tracks. Batch thirteen is local only; live still carries the 175 previously
pushed tracks.

- Pull: 890-track live snapshot, 27 tracks and 2 details updated locally, 0
  membership or chart changes.
- Composed 10 tracks: 10 summaries and 9 stories (Francis M has no cited
  song-specific anecdote). Remaining: 253 tracks with no prose, 528 with no
  story, 185 with locked prose.
- Reviewer corrections: 39 fact fields on all ten tracks. Original editions for
  Bamboo (As the Music Plays, 2004), Francis M (Happy Battle, 1996, BMG),
  Slapshock (Novena, 2004), Chicosci (Chicosci, 2006-06-06), Magazine 60
  (Pancho Villa, 1986, Polydor) and Juan Dela Cruz Band (Maskara, 1974,
  Vicor/Sunshine); labels for Deftones (Maverick), The Story So Far (Pure
  Noise), Clair Marlo (Sheffield Lab) and David Gates (Discovery); dates for
  Clair Marlo (1989) and David Gates (1994-09-06); and provider genres on eight
  tracks. Magazine 60's long version took the 2024 remaster ISRC
  FR9W18600287.
- Two stories were rewritten after review: Bamboo's now credits Nathan Azarcon
  with the verse and chorus and Bamboo with the second verse; Magazine 60's now
  names the song and artist.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No - docs and local data only.
- **Verification:**
  - Pull dry run/apply: 27 tracks, 2 details updated, 0 membership/chart
    changes; both libraries have 890 tracks.
  - 10 records checked: summaries 101-177 chars, stories 237-338 chars, every
    summary/story locked with an http source, no wiki markup.
  - 39 corrected fact fields on 10 tracks locked with MusicBrainz, Wikipedia,
    Discogs or Deezer sources; `detail_tools show` matches the reviewed values.
  - All 10 public `/api/tracks/<id>` spot checks returned 200 with the corrected
    album/year.
  - Library counts: 890 details, 637 with prose, 253 without, 528 without a
    story, 185 with locked prose.

## 2026-10-29 - push story batches ten to twelve to live

Pushed the last three reviewed batches to production.

- Facts: 17 tracks, 55 changed fields (album, album artist, release date/year,
  label, track number, ISRC, genres and country); 0 tracks created or detached,
  0 membership or chart changes.
- Stories: 175 locked tracks selected (173 summaries, 101 stories); 30 tracks
  updated, 145 unchanged. Live now has 175 tracks with locked prose, 627
  summaries and 353 stories.
- Live import was enabled only for the push and is disabled again; the live
  backend was recreated twice to toggle it. `POST /api/library/import` returns
  404 with import off.
- Live and local both have 890 tracks; every locked field matches.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Live backend only, twice, to toggle
  `LIBRARY_IMPORT_ENABLED`; it is back to `false`. No local restart.
- **Verification:**
  - Dry runs: 17 fact tracks / 55 fields; 175 story tracks, 30 updates.
  - Real pushes: same counts; 0 created/detached, 0 membership, 0 charts.
  - Live export comparison: 0 real fact diffs and 0 story diffs across all
    locked fields; 175 live tracks with locked prose.
  - `https://nakout.com/api/health` 200; import route 404 after disabling.

## 2026-10-29 - twelfth story batch

Composed and reviewed 10 more tracks. Batches ten to twelve are waiting for a
live push.

- Composed 10 tracks: 10 summaries and 5 stories (James Taylor, Neck Deep,
  A Rocket To The Moon, Dong Abay, Slapshock). Ugly Kid Joe, Bamboo,
  Greyhoundz and Timmy Thomas have no story; Engelbert's story was cleared
  after the version audit.
- Wrong version fixed: the Engelbert video is the 1999 dance re-recording on
  The Dance Album, not the 1968 original. Facts now say 1999, the summary
  describes the dance album, and the 1968-original story was cleared.
- Reviewer corrections: 20 fact fields on 8 tracks. Ugly Kid Joe to 1992,
  James Taylor to 1977, A Rocket To The Moon to the standard Wild & Free
  (2013-03-26), Bamboo to As the Music Plays (2004), Slapshock to 2002 /
  EMI Philippines, Greyhoundz's label to PolyEast, and Timmy Thomas to the
  1990 BCM single with the Radio Edit ISRC.
- Before this push, live carried 145 tracks; batches ten to twelve (30 tracks)
  were local only.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — docs and local data only.
- **Verification:**
  - 10 records checked: summaries 100-156 chars, stories 241-346 chars, every
    summary/story locked with an http source, no wiki markup.
  - Library counts: 890 tracks, 627 with prose, 263 without, 537 without a
    story, 175 with locked prose.

## 2026-10-29 - eleventh story batch

Composed and reviewed 10 more tracks. Batch ten and this batch are waiting for
a live push.

- Composed 10 tracks: 10 summaries and 6 stories (Scorpions, Rai
  Thistlethwayte, P.O.T., Deftones, Pierce The Veil, The Used). Four tracks
  have no story because no source gave a song-specific anecdote.
- Wrong match fixed: the D'Sound video is the 2006 acoustic recording, not the
  1998 studio single. Facts now match the 2006 Acoustic Live Session EP
  (daWorks, track 5, ISRC NOX9X3113505) and the summary was rewritten.
- Reviewer corrections: 20 fact fields on 5 tracks. Rai Thistlethwayte moved
  to the self-released Pocket Music EP (2013); P.O.T. to its 1997 debut album
  and a story clause without a source was removed; Deftones' label moved to
  Maverick and date to 1995-10-03; White Lion's genres to glam metal/hard
  rock. December Avenue's summary now says lead single.
- Scorpions' Lady Starlight keeps its 2015 remaster fields because the local
  audio is the remaster; the prose describes the 1980 original.
- Live carries these 10 since the 2026-10-29 push.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — docs and local data only.
- **Verification:**
  - 10 records checked: summaries 86-146 chars, stories 210-333 chars, every
    summary/story locked with an http source, no wiki markup.
  - Library counts: 890 tracks, 617 with prose, 273 without, 542 without a
    story, 165 with locked prose.

## 2026-10-29 - tenth story batch

Composed and reviewed 10 more tracks, including the three prose-less Emo
tracks from the live pull. Pushed to live on 2026-10-29; see the push entry.

- Composed 10 tracks: 10 summaries and 4 stories (Underoath, Sleeping With
  Sirens, Silent Circle, Ken Laszlo). Six tracks have no story because no
  source gave a song-specific anecdote.
- Identity fix: Skykittens69 is the YouTube uploader; the recording is Goodbye
  Tomorrow's By a Thread, from the 2004 EP Tied by Miles. Summary, album and
  album_artist credit Goodbye Tomorrow; the library artist/title still carry
  the YouTube strings.
- Reviewer corrections: 14 fact fields on 4 tracks, including the original
  editions for Underoath (Define the Great Line, 2006), Nazareth (Sound Elixir,
  1983) and Wolfgang (Wolfgang, 1995), plus the Goodbye Tomorrow album artist.
  Two summaries were trimmed or corrected (keshi, The Dawn).
- Silent Circle and Ken Laszlo keep their 2011/2015 edition metadata because
  the local audio is the later radio version, not the 1980s original.
- Live carries these 10 since the 2026-10-29 push.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — docs and local data only.
- **Verification:**
  - 10 records checked: summaries 60-160 chars, stories 260-324 chars, every
    summary/story locked with an http source, no wiki markup.
  - Library counts: 890 tracks, 607 with prose, 283 without, 548 without a
    story, 155 with locked prose.

## 2026-10-29 - pull six new live tracks into local

Pulled the six tracks that had been added to live since the last library pull.

- Import: 6 tracks created, 33 updated, 851 unchanged; 7 memberships added,
  0 removed or detached; 6 details created, 1 updated; 0 charts replaced.
- Local and live now both have 890 tracks. The three new tracks without prose
  are all Emo Night (Skykittens69, Sleeping With Sirens, Underoath); Black
  Sabbath, Poco and The Animals arrived with live prose.
- Locked local fields kept their sources: the import skips locked fields before
  touching their source entries.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No.
- **Verification:**
  - Local counts: 890 tracks, 597 with prose, 293 without, 552 without a story,
    145 with locked prose.
  - Spot checks: corrected album/label fields still point at their Wikipedia or
    MusicBrainz sources after the pull.

## 2026-10-29 - push story batches seven to nine to live

Pushed the reviewed local work from the last three batches to production.

- Facts: 22 tracks, 65 changed fields (album, release date/year, label, track
  and disc numbers), 0 tracks created or detached, 0 membership or chart
  changes.
- Stories: 145 locked tracks selected (143 summaries, 86 stories); 30 tracks
  updated, 115 unchanged. Live now has 145 tracks with locked prose, 597
  summaries and 338 stories.
- Live import was enabled only for the push and is disabled again; the live
  backend was recreated twice to toggle it. `POST /api/library/import` returns
  404 with import off.
- Live had 890 tracks vs 884 local. Six newer live tracks (Black Sabbath,
  Poco, Skykittens69, Sleeping With Sirens, The Animals, Underoath) were
  pulled into local immediately after; see the pull entry.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Live backend only, twice, to toggle
  `LIBRARY_IMPORT_ENABLED`; it is back to `false`. No local restart.
- **Verification:**
  - Dry runs: 22 fact tracks / 65 fields; 145 story tracks, 30 updates.
  - Real pushes: same counts; 0 created/detached, 0 membership, 0 charts.
  - Live export comparison: 0 fact diffs and 0 story diffs across all locked
    fields; 145 live tracks with locked prose.
  - `https://nakout.com/api/health` 200; import route 404 after disabling.

## 2026-10-29 - ninth story batch

Composed and reviewed 10 more tracks across OPM, NU metal, classic love,
emo and classic rock, correcting the provider editions the reviewers found.
Pushed to live on 2026-10-29; see the push entry.

- Composed 10 tracks: 10 summaries and 7 stories. Cueshé, Saosin and Neck
  Deep have no story because no source gave a song-specific anecdote.
- Reviewer corrections: 18 fact fields on 6 tracks: original album/year/date/
  label/track positions for Mike Hanopol (Awiting Pilipino, 1977, Blackgold)
  and Sergio Mendes (self-titled, 1983, A&M); label/date for Slapshock
  (OctoArts-EMI, June 1999) and Scorpions (Harvest/Mercury, 1982); label for
  Randy Crawford (Warner Bros.); release date for 6cyclemind (27 Jan 2007).
- Prose fix: Mike Hanopol's story dropped an unsupported "seminary before
  rock guitarist" sequence; 6cyclemind's summary source moved from the
  disambiguation page to the Home album article.
- These 10 were pushed with batches seven and eight on 2026-10-29.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — docs and local data only.
- **Verification:**
  - 10 local records checked: summaries 101-164 chars, stories 229-284 chars,
    every summary/story locked with an http source, no wiki markup.
  - 18 corrected fact fields on 6 tracks locked with Wikipedia/MusicBrainz
    sources; `detail_tools show` confirms the values and source URLs.
  - All 7 stories reviewed as same-recording and source-supported; 3
    summary-only tracks intentionally have no story.

## 2026-10-29 - seventh and eighth story batches

Composed and reviewed 20 more tracks, corrected reissue-era facts, and
polished two summaries and three stories. Pushed to live on 2026-10-29; see
the push entry.

- Composed 20 tracks across OPM, NU metal, classic love songs, emo, Pinoy
  rock, new wave and classic rock: 20 summaries and 10 stories. The other 10
  tracks have no story because no source gave a song-specific anecdote.
- Reviewer corrections: 47 fact fields on 17 tracks, mostly original
  album/year/date/label instead of Deezer compilation or remaster editions
  (Rivermaya, Juan de la Cruz Band, Deftones, Jo Boxers, Eraserheads, Bamboo,
  Passenger, Slapshock, Sugarfree, Céline Dion, Dan Fogelberg, James Ingram,
  Taking Back Sunday and Scorpions).
- Prose rewrites: Paramore and Taking Back Sunday summaries now name the song;
  their stories were tightened or added, and Eraserheads' Overdrive story lost
  the article-referencing wording. All rewritten fields keep their Wikipedia
  source and lock.
- These 20 were pushed on 2026-10-29; see the push entry.
- Jo Boxers' six weekly chart rows are still pending.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — docs and local data only.
- **Verification:**
  - 20 local records checked: summaries 102-166 chars, stories 223-347 chars,
    every summary/story locked with an http source, no wiki markup.
  - 47 corrected fact fields on 17 tracks locked with Wikipedia/MusicBrainz
    sources; Studio PUT responses and `detail_tools show` agree.
  - Public API spot checks: corrected album/year/label render.
  - All 10 stories reviewed as same-recording and source-supported; 10
    summary-only tracks intentionally have no story.

## 2026-10-29 - sixth story batch and Jay-Z chart history

Continued the track-story work with a live pull, ten composed tracks,
reviewer corrections to reissue-era facts, and the first weekly chart import
for Jay-Z's Empire State Of Mind.

- Pulled live first: 884 tracks, 31 track-cache updates, 0 membership, detail
  or chart changes.
- Composed 10 tracks: 10 summaries and 5 stories. After Image, Brownman
  Revival, Deftones, Siakol and Chicosci have no story because no source gave a
  song-specific anecdote.
- Reviewer corrections: original-release album/year/date on After Image,
  Gloc-9, Siakol, Chicosci, Fra Lippo Lippi and Calloway; label on Fra Lippo
  Lippi, Calloway and Jay-Z; two story wording fixes. The 16 corrected fields
  are locked with Wikipedia or AllMusic sources.
- Added 46 weekly chart rows for Jay-Z's Empire State Of Mind, with country
  codes and the `charts` lock; monthly Brazil and year-end rows were excluded.
- Live push: 16 fact fields on 7 tracks, 10 story updates (115-track push, 105
  unchanged), 46 chart rows on 1 track; 0 memberships, 0 tracks created or
  detached. The chart push used a one-off playlist-free payload; there is no
  dedicated chart script yet. Live import was enabled only for the pushes and
  is disabled again.
- Post-push `pull_library.py --dry-run`: 0 track, 0 detail and 0 chart changes.
- Files touched:
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — docs and data only. The live backend was
  recreated twice to toggle `LIBRARY_IMPORT_ENABLED`; it is back to `false`.
- **Verification:**
  - Local validation: 10 summaries (107-162 chars), 5 stories (278-338 chars),
    all locked with sources; no markup; 46 Jay-Z rows with no duplicates.
  - Reviewer post-fix audit: facts and charts OK after the CIS/Czech metadata
    corrections.
  - `python -m pytest backend/tests/test_push_facts.py -q` — 6 passed.
  - Facts dry run/apply: 7 tracks, 16 changed fields, 0 memberships, 0 charts.
  - Stories dry run/apply: 115 tracks selected, 10 updated, 105 unchanged,
    0 charts.
  - Chart dry run/apply: 1 chart replaced, 0 locks skipped.
  - Live export after the push: 10 summaries, 5 stories, corrected facts,
    46 Jay-Z chart rows.
  - `pull_library.py --dry-run` after the push: 0 changes.

## 2026-10-29 - hide the duplicate dock progress line on mobile

At ≤820px the in-page progress bar (with its times) is visible, so the fixed
player dock's top-edge progress line and its track read as a second scrub bar.
Both dock pseudo-elements are now hidden at that breakpoint; desktop keeps the
dock line and hides the in-page bar as before.

- Files touched:
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`. Hard-refresh the browser afterwards.
- **Verification:**
  - `npm test` — 355 passed across 34 test files.
  - `npm run build` — passed.
  - Headless Edge screenshot at 390×844 — only the in-page progress bar is
    visible; the dock top edge no longer paints a second line.

## 2026-10-28 - match the reference volume rail in the player dock

The horizontal volume control no longer inherits the vertical fader's filled
capsule and outer shadow; it now uses the reference's bare 8px rail and
22×30 amber cap.

- `.fader.horizontal` clears the base fader background, border radius and
  box shadow, matches the reference rail geometry, and uses the reference cap
  shadow.
- Files touched:
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`. Hard-refresh the browser afterwards.
- **Verification:**
  - `npm test` — 355 passed across 34 test files.
  - `npm run build` — passed.
  - Screenshot of the served dock at 1280×900 — thin rail and amber cap match
    the reference.

## 2026-10-28 - rebuild the radio page around the reference player dock

The homepage now follows
`dev reference/design/nakout now playing/Nakout Radio Player.html`: the mixer
is a fixed bottom player dock, and the page content is ordered for phones.

- The dock spans the viewport and carries the cover, DJ / genre, VU meter,
  time, volume knob plus horizontal fader, and the single Tune in / Tune out
  button. Its top edge doubles as the playback progress line.
- Desktop keeps the deck sticky in the left column and hides the duplicate
  in-page progress bar. At ≤820px the now-playing header comes first, the deck
  second, then progress, liner notes and schedule. The compact mobile dock is
  laid out as `dj / tune` and `vu / tune`, with the large tune button spanning
  both rows; cover, time and volume controls are hidden there as in the
  reference.
- `VolumeFader` gained an `orientation` prop and horizontal rail/cap styles;
  the radio page uses the horizontal variant in the dock.
- Layout rules are scoped to `.radio-page` and `.player-dock`, so the admin
  mixer keeps its inline two-column layout.
- Files touched:
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `frontend/src/components/deck/VolumeFader.tsx`
  - `frontend/src/components/deck/VolumeFader.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes — frontend only:
  `docker compose up -d --build frontend`. Hard-refresh the browser afterwards.
- **Verification:**
  - `npm test` — 355 passed across 34 test files.
  - `npm run typecheck` — passed.
  - `npm run build` — passed.
  - Headless Edge checks with no horizontal overflow:
    - 320×568: dock at y=469–568, tune button 124×59 at x=180–304.
    - 390×844: dock at y=745–844, tune button 150×59 at x=224–374.
    - 1280×900: dock at y=820–900, time and horizontal fader shown, in-page
      progress hidden.
## 2026-10-28 - reviewed facts push tool and live facts correction

Added `scripts/push_facts.py` for the narrow local -> live facts path, then
used it to correct the live metadata that the story push could not carry.

- The tool takes explicit `--video-id` / `--ids-file` values and sends only
  fact fields that are **locked locally**. It starts each track from the live
  detail, overlays the reviewed facts and their sources, and sends a
  playlist-free snapshot. Live prose, charts, timestamps and memberships are
  preserved. `--dry-run` prints a field-by-field live -> local diff.
- Locked 83 corrected fact fields on 35 tracks locally; 6 more were already
  locked by the composer. The live push covered 37 tracks and 89 fields.
- Added focused tests for locked-field selection, live-lock precedence,
  source requirements, playlist-free payloads and id-file parsing.
- Files touched:
  - `scripts/push_facts.py` (new)
  - `backend/tests/test_push_facts.py` (new)
  - `README.md`
  - `docs/story-worklist.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — the script, tests and docs are not
  served code. The live backend was recreated twice to toggle
  `LIBRARY_IMPORT_ENABLED`; it is back to `false`.
- **Verification:**
  - `python -m pytest backend/tests/test_push_facts.py -q` — 6 passed.
  - Full backend suite — 487 passed.
  - Facts dry run: 37 tracks, 89 changed fields, 0 membership changes, 0
    charts replaced.
  - Facts apply: 37 tracks and 37 details updated; 0 memberships, 0 charts.
  - Post-push comparison of the 37 tracks: 0 fact, prose, membership or chart
    mismatches; 0 missing live locks.
  - `pull_library.py --dry-run` after the push: 884 unchanged tracks, 0
    membership changes, 0 detail changes, 0 charts replaced.
  - Live import route returns 404 after the toggle was reverted.

## 2026-10-28 - story worklist and live story push

Added `docs/story-worklist.md` to record the remaining story work after five
composer batches, then pushed the curated stories to live.

- Worklist: 50 tracks composed, 105 tracks locked, 330 still without prose;
  remaining counts by genre and the next 10-track batch are recorded.
- Live push: 105 tracks selected (103 summaries, 64 stories), applied with
  `scripts/push_stories.py`. Playlist-free payload preserved every live
  membership and chart row.
- The live import route was enabled only for the push and is disabled again.
- Files touched:
  - `docs/story-worklist.md` (new)
  - `docs/changelog.md` (this entry)
- **Container restart required?** No — docs and data only. The live backend
  was recreated twice to toggle `LIBRARY_IMPORT_ENABLED`; it is back to
  `false`.
- **Verification:**
  - Dry run: 105 tracks selected, 0 memberships added/removed/detached, 0
    charts replaced.
  - Apply: 105 tracks and 105 details updated; 0 tracks created or detached.
  - Live meta: 884 tracks, 884 details, 0 standalone, 8 playlists, 8 genres.
  - Post-push comparison: 105/105 pushed tracks present on live, 0
    `summary`/`story`/`dj_note` mismatches.
  - Live import route returns 404 after the toggle was reverted.

## 2026-10-27 - push curated stories to live

Added `scripts/push_stories.py`, a story-only bridge for the local -> live
direction. It fetches both snapshots, matches tracks by video ID, copies only
`summary`, `story` and `dj_note`, and sends a playlist-free snapshot so live
playlists and non-story metadata are untouched.

- Default: only fields already locked locally. `--all` includes unlocked
  provider prose, `--no-lock` leaves transferred fields unlocked, and
  `--save` keeps the generated payload.
- Requires `LIBRARY_IMPORT_ENABLED=true` on live only for the push.
- Files touched:
  - `scripts/push_stories.py` (new)
  - `README.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No - tooling and docs only; no served code
  changed. The live import flag is a temporary operational toggle: recreating
  the live backend applies it, then recreating it again disables it.
- **Verification:**
  - Default local dry-run: 55 tracks selected (53 summaries, 34 stories), 356
    unlocked fields skipped, 0 membership changes, 0 detail updates because
    source and target were the same library.
  - `--all` local dry-run: 289 tracks selected (289 summaries, 154 stories),
    236 details updated only because locks were added, 0 membership changes.
  - Payload inspection: `playlists` empty, every track membership empty,
    live album/year/charts and other fields preserved (sample "Back In Black":
    album, 2014, 11 chart rows).

## 2026-10-27 - Nakout 2.0 music library API

Tracks are now permanent library records, and the live library can be pulled
into a local deployment through an authenticated API.

- `trackcache.playlist_id` is nullable. A row with no playlist is a standalone
  library track. Removing a track from a playlist now detaches it instead of
  deleting it; deleting a playlist or genre detaches its tracks too.
- Playlist sync updates rows in place, re-attaches returning tracks, and keeps
  row IDs stable. Details, stories, charts, locks and sources survive every
  membership change.
- New `/api/library` routes: `meta`, paginated `tracks` (with the virtual
  `group=unassigned` bucket), `tracks/{video_id}`, `export`, and a local-only
  `import`. All require `LIBRARY_API_KEY`; import also requires
  `LIBRARY_IMPORT_ENABLED=true`.
- `scripts/pull_library.py` downloads the live snapshot and posts it to the
  local import route (supports `--dry-run` and `--save`).
- Import merges: live wins except for locally locked fields, charts are
  replaced unless locked, and no track is ever deleted. Re-importing the same
  snapshot is a no-op.
- Studio's Library panel shows a "No playlist" badge and filter.
- V1 radio behavior, public routes, scheduling and playback are unchanged.

- Files touched:
  - `backend/app/models.py`
  - `backend/app/__init__.py`
  - `backend/app/config.py`
  - `backend/app/main.py`
  - `backend/app/library.py` (new)
  - `backend/app/library_schemas.py` (new)
  - `backend/app/routers/library.py` (new)
  - `backend/app/routers/admin.py`
  - `backend/app/routers/tracks.py`
  - `backend/app/sync.py`
  - `backend/app/schemas.py`
  - `backend/app/track_details.py`
  - `backend/alembic/versions/b7c1d2e3f4a5_nullable_playlist_id.py` (new)
  - `backend/.env.example`
  - `backend/tests/test_library.py` (new)
  - `backend/tests/test_library_import.py` (new)
  - `backend/tests/test_migration_nullable_playlist.py` (new)
  - `backend/tests/test_sync.py`
  - `backend/tests/test_admin.py`
  - `backend/tests/test_track_details.py`
  - `scripts/pull_library.py` (new)
  - `frontend/src/types.ts`
  - `frontend/src/api/client.ts`
  - `frontend/src/components/admin/TrackLibraryPanel.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `frontend/src/components/admin/GenresPanel.tsx`
  - `frontend/src/components/admin/GenresPanel.dom.test.tsx`
  - `frontend/src/components/admin/PlaylistsPanel.tsx`
  - `frontend/src/components/admin/PlaylistsPanel.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `README.md`
  - `docs/superpowers/specs/2026-10-27-music-library-api-design.md` (new)
  - `docs/superpowers/plans/2026-10-27-music-library-api.md` (new)
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - backend and frontend:
  `docker compose up -d --build backend frontend`. The backend migration makes
  `trackcache.playlist_id` nullable on start; the frontend image must be
  rebuilt for the badge/filter and confirmation copy. Hard-refresh the browser
  after the frontend rebuild.
- **Verification:** backend `pytest` 481 passed; frontend `npm run typecheck`
  passed, `npm test` 352 passed, `npm run build` passed. The migration was run
  on a copy of the local volume database first (392 track rows and 390 details
  preserved; `playlist_id` became nullable with the FK and index intact), then
  applied to the live local volume on rebuild. `/api/library` export/import was
  smoke-tested against the real local library: meta reported 390 unique
  tracks, 390 details, 3 playlists; an identical snapshot imported as a no-op;
  removing one membership detached the track, kept its detail, and re-importing
  re-attached it. `scripts/pull_library.py --dry-run` completed with an
  idempotent summary. The rebuilt local stack is healthy and serves the new
  frontend bundle.

## 2026-10-27 - short researched stories

The Story tab now shows a short highlight instead of an article dump.

- Wikipedia enrichment writes a first-sentence summary (220 characters max)
  and one filtered anecdote (400 characters max, 2-3 sentences). Chart, award,
  tour, release-format and personnel sentences are dropped. If no anecdote is
  found, the story stays empty and a forced refresh clears the old provider
  story.
- Composer prose limits are now 40-220 characters for `summary` and 80-400 for
  `story`. The composer researches Wikipedia and MusicBrainz and writes one
  origin/recording anecdote; when the sources have no real anecdote it writes
  only the summary.
- `python -m app.story_refresh` re-fetches provider prose for unlocked
  Wikipedia-sourced rows without touching charts. It is a separate module, so
  the composer and reviewer agents cannot call it.
- The reviewer's length checks and highlight guidance now match the tighter
  limits.

- Files touched:
  - `backend/app/enrichment/wikipedia.py`
  - `backend/app/enrichment/pipeline.py`
  - `backend/app/composer.py`
  - `backend/app/story_refresh.py`
  - `backend/tests/test_story.py`
  - `backend/tests/test_composer.py`
  - `backend/tests/test_story_refresh.py`
  - `.opencode/agents/track-info-composer.md`
  - `.opencode/agents/track-details-reviewer.md`
  - `docs/superpowers/specs/2026-10-27-short-researched-stories-design.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - backend only:
  `docker compose up -d --build backend` (then `opencode reload` for the agent
  prompt changes). No frontend change, so no frontend rebuild or hard refresh
  is needed.
- Verification:
  - `cd backend && .venv\Scripts\python.exe -m pytest -q` - 454 passed.
  - `cd frontend && npm test -- --run` - 351 passed; `npm run typecheck` and
    `npm run build` clean.
  - `python -m app.story_refresh --dry-run` inside the backend container -
    276 provider-written tracks selected.
  - Live refresh - all 390 summaries are now 220 characters or fewer. Two
    legacy locked stories remain over 400 characters (`Jump` 425, `Free Bird`
    443); their summaries were shortened and their locks were respected. 259
    tracks now have a summary and no story because the article had no usable
    origin anecdote.
  - Composer sample - 10 tracks composed from Wikipedia sources and applied.
    Their summaries are 117-170 characters and their stories 275-367; all 20
    fields are locked with the source URL.

## 2026-10-27 - track info composer and read-only reviewer

Added a `track-info-composer` subagent and a narrow CLI, `app.detail_tools`, so
an agent can research a track and write the details listeners see without
touching the database directly:

```
docker compose exec -T backend python -m app.detail_tools find "Jump"
docker compose exec -T backend python -m app.detail_tools show <video_id>
docker compose exec -T backend python -m app.detail_tools apply <video_id> --source-url <url> [--summary ...] [--story ...] [--album ...] [--release-year ...] [--label ...] [--isrc ...] [--credit "Role=Name"] [--dry-run]
```

`app.composer` applies the payload with evidence rules:

- `summary` and `story` may replace empty or provider-written prose; manually
  entered prose is left alone unless it is unlocked.
- `album`, `release_year`, `label`, `isrc` and `credits` are fill-only. An
  existing value is reported as a conflict, never overwritten.
- Every written field is locked and records its evidence URL in `sources`, so
  the next enrichment pass keeps it and Studio can show where it came from.
- Story highlights are 40-900 characters (ideally 250-450); summaries are
  20-600. ISRCs are normalized and validated as 12 characters.

The reviewer is read-only again. It now uses `detail_tools find/show` instead
of ad-hoc SQLite one-liners, audits composer-written and locked fields against
their `sources` URLs, and proposes a highlight without saving it. The composer
owns all writes. Studio's source list now labels Wikipedia and editor sources.

- Files touched:
  - `.opencode/agents/track-info-composer.md`
  - `.opencode/agents/track-details-reviewer.md`
  - `backend/app/composer.py`
  - `backend/app/detail_tools.py`
  - `backend/tests/test_composer.py`
  - `frontend/src/components/admin/TrackDetailEditor.tsx`
  - `docs/superpowers/specs/2026-10-27-track-info-composer-design.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - both:
  `docker compose up -d --build backend frontend` (then hard-refresh the
  browser).
- Verification:
  - `cd backend && .venv\Scripts\python.exe -m pytest -q` - 443 passed.
  - `cd frontend && npm test -- --run` - 351 passed; `npm run typecheck` and
    `npm run build` clean.
  - Real probe against the live volume: `detail_tools find "Jump"` returned
    `bX9RMdcFQAw`, and an `apply --dry-run` for album/year/label reported all
    three as already set and wrote nothing.
  - Recreated `backend` and `frontend`; both healthy, `/api/health` returns
    `ok`, and the new CLI runs in the live backend container.
  - Both subagents load after an OpenCode config reload and answer a no-tool
    smoke prompt.

## 2026-10-26 - chart templates inside tables

The new reviewer caught a missing Ireland placement for "Torn Between Two
Lovers": the template was written inside a table cell
(`|{{single chart|Ireland2|5|...}}`), and the table branch treated the whole
line as a cell instead of parsing the template. Chart templates are now read
before table rows, so both `{{single chart}}` and `|{{single chart}}` work.
Live-version, remix, cover-version and re-recording headings are excluded for
templates as well as tables, and South African chart rows now carry `ZA`.
Template rows inside a table also inherit the header's `Chart (1984)` year, and
`Billboardrocksongs` maps to its current name, Hot Rock & Alternative Songs.
Three table shapes from "Free Bird" are covered too: a `Chart and sales
performance` heading is a chart section (the old `sales` guard wrongly
excluded it), chart names written as row headers
(`!scope="row"| Canada RPM Top Singles`) are data labels, and a bold
`'''Live version'''` line blocks the table that follows.

- Files touched:
  - `backend/app/enrichment/wikipedia.py`
  - `backend/tests/test_story.py`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - backend only:
  `docker compose up -d --build backend`. Existing chart rows need a re-parse.
- Verification: 428 backend tests passed. Real probe: "Torn Between Two
  Lovers" now returns 15 placements, including Ireland (IRMA) #5 and South
  Africa (Springbok Radio) #6 with country `ZA`; Jump's template rows now
  carry 1984, leaving only the two 2020-2023 placements undated; "Free Bird"
  returns 6 studio placements (Hot 100 #19, Canada RPM #58, Cashbox #25) and
  excludes its live-version table.

## 2026-10-26 - track details reviewer agent

Added a project subagent for auditing liner notes:
`.opencode/agents/track-details-reviewer.md`. It is read-only and checks that
the story, facts and chart rows all describe the same recording: wrong
article/version (cover, live, remix, same-named episode), contradictions
between story and album/year/label, leftover wiki markup, duplicate or
misnamed charts, year-end numbers posing as peaks, and story claims such as
"#1 on the Hot 100" with no matching row. It reports findings with the
article URL or row as evidence and suggests field corrections; it never edits
files or writes to the database.

Ask the main agent to use it, for example: "use the track-details-reviewer
subagent to review Jump by Van Halen". It can find the track by name in the
library, read `/data/radio.db` through `docker compose exec`, call the public
API with `curl -k`, and fetch the Wikipedia article.

- Files touched:
  - `.opencode/agents/track-details-reviewer.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** No - agent configuration is picked up by
  OpenCode without restarting the app containers.
- Verification: the agent is present in the subagent catalog; a live review of
  "Jump" confirmed 25 chart rows, the Hot 100 #1, and no live-version entries.

## 2026-10-26 - shorter stories, even text weight

The Story tab now reads as one voice: the summary is normal weight instead of
semibold, and the story is capped at about 900 characters. It keeps whole
sentences from the top of the background section (up to 600 characters) plus
the composition section (up to 300), so it reads as a short origin story
rather than a full article dump. Section breaks are preserved as paragraphs,
and the text never stops mid-word.

- Files touched:
  - `backend/app/enrichment/wikipedia.py`
  - `backend/tests/test_story.py`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - both:
  `docker compose up -d --build backend frontend`. Existing stories are
  regenerated by clearing them and letting the background worker refetch.
- Verification:
  - `cd backend && .venv\Scripts\python.exe -m pytest -q` - 428 passed.
  - `cd frontend && npm test -- --run` - 351 passed; typecheck and build clean.
  - Real probe: Jump's story is 897 characters (was 2164) and keeps the synth
    line, the 1951 Mercury, and the "jump" lyric origin.

## 2026-10-26 - liner notes read in full

The desktop liner-notes panel was a 250px scroll box, so a long Story cut off
mid-word at the fold (the "Jump" summary stopped at "martial artist..."). The
Story and Details panels now grow with their content. The Charts table keeps
its own bounded 320px scroll area, with a visible thin scrollbar, so a song
with 25 placements does not take over the page.

- Files touched:
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - frontend only:
  `docker compose up -d --build frontend`.
- Verification: `npm test -- --run` - 351 passed; `npm run typecheck` - clean;
  `npm run build` - successful.

## 2026-10-26 - Wikipedia stories and chart history

Tracks now get real liner-note prose and a chart history. A new Wikipedia
provider searches the article for the song, keeps the lead paragraph as the
`summary` and the background / writing / composition sections as the `story`
(capped at a readable length, nested headings stripped), and records the
article URL as a `Wikipedia` link.

Matching is deliberately conservative: album, EP and list pages are rejected,
the artist must appear in the article lead as a whole word (so a band called
"Release" no longer matches the word "released" in an Alicia Keys article),
and fuzzy title matches are still marked `needs_review`. Leading parenthetical
titles survive (`(I Can't Get No) Satisfaction`), `&` matches "and", a credit
like "Joan Jett & The Blackhearts" accepts "Joan Jett" in the lead, and when
the top hit is a same-named TV episode the next plausible page is tried.

Charts are parsed from the article's `{{single chart}}` templates and from
hand-written wikitables (common on 1970s/1980s articles, where the Hot 100
placement is just `|US ''Billboard'' Hot 100 ... | 1`). Only weekly charts
count: year-end, decade-end, all-time, certification and sales sections are
skipped, and a later "Live version" section's chart table is excluded because
those placements belong to a different recording. Duplicate placements keep
the best peak, chart ids are mapped to readable names and countries (Billboard
fallback included), entries link to the article, and a track keeps at most 40.
Missing chart data is a normal empty state, not an error.

A `story_at` marker (plus `story_error`) mirrors `enriched_at`, so the bulk
worker can backfill stories for already-enriched tracks once. It runs after
the details pass at boot, after playlist syncs and from the Studio. A manual
"Fetch details" fetches both facts and the story. Locked summary/story/links
survive; a forced fetch only replaces auto-sourced prose. Auto charts are
replaced only when they were auto-sourced, and saving charts in the Studio
adopts them (the auto marker is dropped), so manual chart edits are never
overwritten.

The Library now shows detail and story progress (`390/390 details ·
276/390 stories`), a `story` badge per track, and the retry button counts both
kinds of failure. The editor's Metadata panel shows when the story was checked
and any story error.

- Files touched:
  - `backend/app/enrichment/wikipedia.py`
  - `backend/app/enrichment/pipeline.py`
  - `backend/app/enrichment/__init__.py`
  - `backend/app/matching.py` (`normalize_key` / `key_ratio` shared helpers)
  - `backend/app/models.py` (`story_at`, `story_error`, lockable `charts`)
  - `backend/app/schemas.py`
  - `backend/app/track_details.py`
  - `backend/app/routers/tracks.py`
  - `backend/alembic/versions/d8e9f0a1b2c3_track_story.py`
  - `backend/tests/test_story.py`
  - `backend/tests/test_enrichment.py`
  - `frontend/src/types.ts`
  - `frontend/src/components/admin/TrackLibraryPanel.tsx`
  - `frontend/src/components/admin/TrackDetailEditor.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `README.md`
  - `docs/changelog.md` (this entry)
  - `docs/studio/changelog.md`
- **Container restart required?** Yes - both:
  `docker compose up -d --build backend frontend`. The backend migration adds
  `trackdetail.story_at` / `story_error` on boot. The worker then starts the
  story backfill in the background (roughly 3-4 s per track).
- Verification:
  - `cd backend && .venv\Scripts\python.exe -m pytest -q` - 427 passed.
  - `cd frontend && npm test -- --run` - 351 passed (34 files).
  - `npm run typecheck` - clean; `npm run build` - successful.
  - `alembic upgrade head` on a throwaway SQLite database - reached
    `d8e9f0a1b2c3` with both new columns.
  - Real Wikipedia probe: Poison "Every Rose Has Its Thorn" 11 charts,
    AC/DC "Thunderstruck" 18 charts, Mary MacGregor "Torn Between Two
    Lovers" 12 charts, The Animals "House of the Rising Sun" 12 charts,
    The Rolling Stones "(I Can't Get No) Satisfaction" 10 charts,
    Joan Jett "I Love Rock 'n' Roll" 25 charts; OPM tracks with no article
    are missed cleanly; the generic-artist false positive is rejected.
  - Jump (Van Halen), the reported case: the article's Hot 100 #1 is a plain
    wikitables row, not a template. The table parser now returns 25 weekly
    placements (Hot 100 #1, Mainstream Rock #1, Dance Club Songs #17, UK #7)
    and excludes the 1993 live-version table.
  - Local backfill of the 390-track library: 390/390 checked, 276 with
    Wikipedia prose (189 with a full story section), 215 tracks with 2516
    chart entries, 0 provider errors, 4 fuzzy matches for review (all four
    are correct articles with a title variant).

## 2026-10-26 - automatic track detail enrichment (Deezer + MusicBrainz)

Track details now fill themselves in. Deezer is the primary source: album,
release date/year, label, genres, credits, BPM (rounded, Deezer returns a
float), ISRC and cover. MusicBrainz fills the gaps Deezer leaves - canonical
release year, label, country and ISRC - using the recording's release groups
so the earliest (original) release wins over later compilations. Both are
keyless; no new API keys are needed.

Merge rules keep manual work safe: locked fields are never touched, empty
fields are filled, and a re-fetch only refreshes values that carry an auto
source entry. Each field records `{provider, url, fetched_at}` in `sources`,
so the Studio can show where it came from. Fuzzy matches set `needs_review`
and show a "review" flag in the Library. MusicBrainz search-only fallbacks
(its detail request failed) are also marked fuzzy.

A single-flight background worker mirrors the loudness backfill: it starts at
boot, after playlist syncs, and from the Studio "Enrich missing" button. The
Library shows `Enriched x/y`, failures and a retry action; the editor gains
"Fetch details" for one track plus a Metadata panel with the sources, last
fetch time and warnings. A definitive miss is remembered so the bulk run does
not retry it forever; a manual fetch can always try again. MusicBrainz
returning 503/429 never loses Deezer data - the track is saved with a warning,
and MusicBrainz is simply skipped when Deezer already filled everything.

The listener Details tab now credits the metadata providers.

- Files touched:
  - `backend/app/matching.py` (matching helpers moved out of `loudness.py`)
  - `backend/app/loudness.py`
  - `backend/app/config.py`
  - `backend/.env.example`
  - `backend/app/enrichment/__init__.py`
  - `backend/app/enrichment/base.py`
  - `backend/app/enrichment/deezer.py`
  - `backend/app/enrichment/musicbrainz.py`
  - `backend/app/enrichment/pipeline.py`
  - `backend/app/track_details.py`
  - `backend/app/schemas.py`
  - `backend/app/routers/tracks.py`
  - `backend/app/routers/admin.py`
  - `backend/app/main.py`
  - `backend/tests/test_enrichment.py`
  - `backend/tests/test_config.py`
  - `backend/tests/conftest.py`
  - `frontend/src/types.ts`
  - `frontend/src/api/client.ts`
  - `frontend/src/components/admin/TrackLibraryPanel.tsx`
  - `frontend/src/components/admin/TrackDetailEditor.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `frontend/src/components/liner/LinerNotes.tsx`
  - `frontend/src/components/liner/LinerNotes.dom.test.tsx`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `frontend/src/hooks/useTrackDetails.dom.test.ts`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
  - `docs/studio/changelog.md`
- **Container restart required?** Yes - both:
  `docker compose up -d --build backend frontend`. No migration: phase 1's
  table already has `sources`, `locked_fields`, `enriched_at`, `enrich_error`
  and `needs_review`. The first boot starts the backfill; watch
  `docker compose logs -f backend` and the Studio Library progress.
- Verification:
  - `cd backend && .venv\Scripts\python.exe -m pytest -q` - 400 passed.
  - `cd frontend && npm test -- --run` - 349 passed (34 files).
  - `npm run typecheck` - clean.
  - `npm run build` - successful.
  - Real Deezer smoke lookup on "Stairway to Heaven" - 12 fields applied,
    exact match, 143.1 BPM rounded to 143. MusicBrainz was 503 from this
    network during the probe; the 503 path is covered by tests and leaves the
    track pending for a later run.

## 2026-10-26 - track details, on-air liner notes and a Studio library

Every cached track can now carry its own record: album, release date/year,
label, catalog number, ISRC, credits, genres, BPM/key, a story, a DJ note, a
key lyric, moods, links, similar tracks and chart history (Billboard, local
charts, any named chart). Details are keyed by YouTube video id in new
`trackdetail` / `trackchartentry` tables, so playlist re-syncs never delete
them and the same video shares one record across playlists.

The radio page shows a "Liner notes" card under the sleeve for the track on
air, with Story / Details / Charts tabs. States are explicit: `Fetching
details…`, `Details not available for this track yet.`, and `Details are not
available at the moment.` with a Retry button. A compact `Album · year · label`
line sits under the artist. The card is display-only; it never blocks playback.

The Studio has a new **Library** tab: searchable/paginated track list with
detail status (`Empty` / `Auto` / `Curated`) and a `n/6` completeness meter,
plus an editor for every field. Saving with "Protect these details" locks the
non-empty fields so later auto-enrichment cannot overwrite manual work; charts
are replaced as a set. `Clear details` removes the record. `GET
/api/tracks/{video_id}` is the public read endpoint (404 = no details yet);
the `/api/studio/tracks` endpoints are session-protected.

This is phase 1 (manual entry). Automatic Deezer/MusicBrainz/Wikipedia
enrichment is phase 2/3; the `sources`, `locked_fields`, `enriched_at`,
`enrich_error` and `needs_review` columns and the public payload's existing
shape are already in place for it.

- Files touched:
  - `backend/app/models.py`
  - `backend/app/schemas.py`
  - `backend/app/track_details.py`
  - `backend/app/routers/tracks.py`
  - `backend/app/main.py`
  - `backend/alembic/versions/c9d8e7f6a5b4_track_details.py`
  - `backend/tests/test_track_details.py`
  - `frontend/src/types.ts`
  - `frontend/src/api/client.ts`
  - `frontend/src/hooks/useTrackDetails.ts`
  - `frontend/src/hooks/useTrackDetails.dom.test.ts`
  - `frontend/src/components/liner/LinerNotes.tsx`
  - `frontend/src/components/liner/TrackFacts.tsx`
  - `frontend/src/components/liner/LinerNotes.dom.test.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.tsx`
  - `frontend/src/components/admin/TrackDetailEditor.tsx`
  - `frontend/src/components/admin/TrackLibraryPanel.dom.test.tsx`
  - `frontend/src/components/admin/Skeleton.tsx`
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/pages/AdminPage.tsx`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
  - `docs/studio/changelog.md`
- **Container restart required?** Yes - both:
  `docker compose up -d --build backend frontend`. The Alembic migration runs
  automatically on backend start. Hard-refresh the browser after the rebuild.
- Verification:
  - `cd backend && .venv\Scripts\python.exe -m pytest -q` - 373 passed.
  - `cd frontend && npm test -- --run` - 342 passed (34 files).
  - `npm run typecheck` - clean.
  - `npm run build` - successful.
  - `alembic upgrade head` / `downgrade a7b8c9d0e1f2` against a temp SQLite DB -
    clean.

## 2026-10-26 - raise the loudness target so full volume stays loud

Loudness normalization now anchors at `-9` dB instead of `-15` dB. At the top
of the fader the average track plays at full output (previously ~66%) and only
the loudest masters are trimmed, by roughly 2 dB (previously up to 8 dB). The
correction still clamps at 100, so normalization remains strongest below the
top of the fader.

- Files touched:
  - `backend/app/config.py`
  - `backend/.env.example`
  - `backend/tests/test_loudness.py`
  - `backend/tests/test_models.py`
  - `backend/tests/test_now.py`
  - `backend/tests/test_config.py`
  - `docs/changelog.md` (this entry)
  - `docs/studio/changelog.md`
- **Container restart required?** Yes - `backend` only:
  `docker compose up -d --build backend`.
  If the server's `backend/.env` sets `LOUDNESS_TARGET_DB=-15`, update it to
  `-9` (or remove the line); the env value overrides the new default.
- Verification: `cd backend && .venv\Scripts\python.exe -m pytest -q` - 356
  passed.

## 2026-10-23 - make the studio Changelog button a plain header link

The Changelog control now matches the **Back to radio** link: plain muted text
without the pill border or background, while keeping the history icon and the
existing dialog behaviour.

- Files touched:
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - `frontend` only:
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `cd frontend && npm test` - 315 passed in 31 files;
  `npm run typecheck` and `npm run build` - clean.

## 2026-10-23 - use the reference VU meter on the homepage and studio

The shared VU meter now renders the twelve reference levels (41% to 97%, then
44% to 58%) on both the homepage mixer and the Studio now-playing deck, with
the same thin six-pixel bars. The bars rest at 6% when playback is stopped.

- Files touched:
  - `frontend/src/components/VUMeter.tsx`
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/styles/vintage.css`
  - `frontend/src/components/VUMeter.dom.test.tsx`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes - `frontend` only:
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `cd frontend && npm test` - 315 passed in 31 files;
  `npm run typecheck` and `npm run build` - clean.

## 2026-10-23 - restyle the studio to the Nakout Admin 2 design

The `/studio` page now follows `dev reference/design/nakoutstudio2/Nakout
Admin 2.html`: a flat dark page shell instead of a rounded admin card, amber
pill tabs, pill buttons, wood-surface cards, mono section labels, the reference
now-playing deck/queue layout, and the new Schedule Week / Day / By genre
views with genre filters, per-week airtime and grouped day agendas.

The header keeps the plain **Nakout Radio** wordmark with a **Studio** label,
and the Changelog button (history icon) is restored on the right of the header.

- `frontend/src/pages/AdminPage.tsx`: plain "Nakout Radio" brand with a
  "Studio" label, and the restored Changelog header button/dialog.
- `frontend/src/components/admin/Tabs.tsx`: studio section label.
- `frontend/src/components/admin/NowPlayingPanel.tsx`: mono section heading,
  generated cover fallback in queue rows and the reference queue/meta layout.
- `frontend/src/components/admin/GenresPanel.tsx`: reference Name / Short code /
  Colour labels.
- `frontend/src/components/admin/PlaylistsPanel.tsx`: visible "Which genre does
  it belong to?" prompt above the genre chips.
- `frontend/src/components/admin/SchedulePanel.tsx`: Week / Day / By genre
  views, genre filter chips, grouped day agenda and weekly airtime summary.
- `frontend/src/components/admin/ScheduleTimeline.tsx`: dims blocks that the
  schedule genre filter has hidden.
- `frontend/src/components/admin/ChangelogDialog.tsx` (merged from the studio
  changelog branch): the Changelog dialog.
- `frontend/src/styles/vintage.css`: studio shell, tabs, buttons, inputs,
  cards, queue rows, toasts, modal, changelog dialog, genre/playlist surfaces
  and schedule-scale components aligned with `Nakout Admin 2.html`.
- `frontend/src/components/admin/SchedulePanel.dom.test.tsx` and
  `frontend/src/pages/AdminPage.dom.test.tsx`: updated for the new default
  Week view and added coverage for the week overview, filters, by-genre list,
  brand and changelog header.
- **Container restart required?** Yes - backend and frontend changed:
  `docker compose up -d --build backend frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: `cd backend && .venv\Scripts\python.exe -m pytest -q` - 355
  passed; `cd frontend && npm test` - 313 passed in 30 files;
  `npm run typecheck` and `npm run build` - clean.
## 2026-10-23 — studio changelog shows the ten newest updates

The studio changelog now defaults to 10 curated entries instead of 8. The
curated feed has two more user-facing notes, and the API and front-end
defaults now match.

- Files touched:
  - `backend/app/changelog.py`
  - `backend/app/routers/admin.py`
  - `backend/tests/test_changelog.py`
  - `frontend/src/api/client.ts`
  - `frontend/src/api/client.test.ts`
  - `docs/studio/changelog.md`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes — `backend` and `frontend`:
  `docker compose up -d --build backend frontend` (hard-refresh the browser
  afterwards).
- Verification: `cd backend && .venv\Scripts\python.exe -m pytest -q` — 355
  passed; `cd frontend && npm test` — 309 passed in 30 files;
  `npm run typecheck` and `npm run build` — clean.

## 2026-10-23 — studio changelog dialog shows the latest changes

The Studio header now has a **Changelog** button. It opens a dialog with the
ten newest entries from a curated `docs/studio/changelog.md` feed, showing
each entry's date, title, and first-paragraph summary. The full
`docs/changelog.md` stays internal and is not exposed through the API. The
button is only available after login, the endpoint requires an admin session,
and the public radio page is unchanged.

- Files touched:
  - `backend/app/changelog.py` (new)
  - `backend/app/config.py`
  - `backend/app/schemas.py`
  - `backend/app/routers/admin.py`
  - `backend/tests/test_changelog.py` (new)
  - `backend/tests/test_config.py`
  - `frontend/src/api/client.ts`
  - `frontend/src/api/client.test.ts`
  - `frontend/src/components/admin/ChangelogDialog.tsx` (new)
  - `frontend/src/components/admin/ChangelogDialog.dom.test.tsx` (new)
  - `frontend/src/pages/AdminPage.tsx`
  - `frontend/src/pages/AdminPage.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `frontend/src/types.ts`
  - `docker-compose.yml`
  - `docs/studio/changelog.md` (new)
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes — `backend` and `frontend`:
  `docker compose up -d --build backend frontend` (hard-refresh the browser
  afterwards). The backend mounts only `docs/studio` read-only and reads the
  curated feed.
- Verification: `cd backend && .venv\Scripts\python.exe -m pytest -q` — 353
  passed; `cd frontend && npm test` — 308 passed in 30 files;
  `npm run typecheck` and `npm run build` — clean. A TestClient smoke test
  against a migrated temporary database returned the newest entries from the
  curated studio feed; `docker compose config` — valid (using temporary local
  env values). A guard test keeps infrastructure terms and file paths out of
  the curated feed.

## 2026-10-23 — stay paused in the background instead of taking another app's audio focus

On a phone, a tuned-in listener who switched to another app and started a
video had that video stop when Nakout took the audio focus back. The 1 s
reconcile tick treated every `PAUSED`/`CUED` iframe as a temporary OS
suspension and called `playVideo()` (throttled to every 3 s) even while the
page was hidden. A track boundary could do the same by promoting and
unmuting the pre-roll in the background.

- `frontend/src/hooks/useYouTubePlayer.ts`:
  - the 1 s tick only auto-resumes while the page is visible;
  - a hidden pause is remembered as an audio-focus interruption, and no
    background path (tick retry, broadcast track change, pre-roll swap or
    gap start) starts audible playback while it is in effect; the muted
    pre-roll is kept intact for recovery;
  - `visibilitychange` → visible clears the interruption and resumes or
    promotes the live position as before.
- `frontend/src/hooks/useYouTubePlayer.dom.test.ts`: seven new tests —
  hidden pause is not resumed, the visible return resumes, a boundary does
  not promote the pre-roll, a gap start is not fired, a new live track is
  not started in the background, and an observed interruption (from the
  tick or the player's pause event) survives the track ending.
- **Container restart required?** Yes — `frontend` only:
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `cd frontend && npm test` — 298 passed in 29 files (+7 new
  tests); `npm run typecheck`; `npm run build` — clean.

## 2026-10-23 — keep the live genre highlighted after midnight

The homepage "Today's schedule" lost its current-slot indicator at midnight
because the server only looked at slots that had already started *today*. The
schedule endpoint now falls back to the latest slot from an earlier weekday, so
an overnight show stays current until the first slot of the new day begins.

When that carried-over slot is not also scheduled today (e.g. a Sunday-only
show that runs into Monday), the response includes it as `carry` and the
homepage prepends it to the list with the correct wrapped range, keeping the
highlight visible instead of silently pointing at a row that is not rendered.

- Files touched:
  - `backend/app/routers/schedule.py`
  - `backend/app/schemas.py`
  - `backend/tests/test_schedule_today.py`
  - `frontend/src/types.ts`
  - `frontend/src/utils/deck.ts`
  - `frontend/src/utils/deck.unit.test.ts`
  - `docs/changelog.md` (this entry)
- **Container restart required?** Yes — both services changed:
  `docker compose up -d --build backend frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: `cd backend && .venv\Scripts\python.exe -m pytest -q` — 341
  passed; `cd frontend && npm run test` — 291 passed;
  `npm run typecheck` and `npm run build` — clean.

## 2026-10-22 — automatic genre runs remember what aired and avoid heavy repeats

Automatic genre runs now keep a per-genre rotation history keyed by YouTube
video id, so playlist re-syncs do not erase it. When a genre starts an
automatic run, it estimates how many songs fit before the next scheduled
genre change and budgets about 10% of that window from the previous automatic
airing. Those repeats are spread through the block; the rest of the window
comes from tracks that have waited longer (never played or older runs). A
short block gets fewer forced repeats, and a long block continues with fresh
tracks, so the repeat percentage only goes down. After a full pass repeats are
unavoidable, and the pass is reshuffled.

Manual controls remain deliberate overrides: Shuffle, drag-reorder, Play now,
Next and Prev do not feed the rotation history, and the next automatic run
returns to the guard. Duplicate YouTube videos in one genre now appear once.
Tiny genres still repeat when there is nothing else to play.

The budget is tunable with `ROTATION_REPEAT_PERCENT` (default `10`); blocks
shorter than `ROTATION_MIN_WINDOW` (default `5`) do not force a repeat, and
`ROTATION_FALLBACK_WINDOW` (default `20`) is used when the schedule has no
upcoming genre change.

- Files touched:
  - `backend/app/models.py`
  - `backend/app/config.py`
  - `backend/app/rotation.py` (new)
  - `backend/app/scheduler.py`
  - `backend/app/broadcast.py`
  - `backend/app/routers/admin.py`
  - `backend/app/routers/genres.py`
  - `backend/alembic/versions/a7b8c9d0e1f2_track_play_rotation.py` (new)
  - `backend/.env.example`
  - `backend/tests/test_rotation.py` (new)
  - `backend/tests/test_live_control.py`
  - `backend/tests/test_scheduler.py`
  - `backend/tests/test_admin.py`
  - `backend/tests/test_genres.py`
  - `docs/changelog.md` (docs)
- **Container restart required?** Yes — `backend` only:
  `docker compose up -d --build backend`
- Verification: `cd backend && python -m pytest -q` — 337 passed. The
  migration chain was checked on a fresh SQLite database with
  `alembic upgrade head`; the `trackplay` table and head revision were
  created.

## 2026-10-22 — studio queue shows and controls the live play order

The Studio Now Playing queue showed the *saved* order while the broadcast
played an ephemeral shuffled copy, so the "On air" row jumped around and the
next song never matched the row below it. The queue now reads the live run
order (`GET /api/studio/genres/{id}/queue`) and labels it "Play order"; a
genre that is not on air shows its "Saved order" instead.

Shuffle and drag-reorder now apply to the live run as well as the saved order:
`set_order` rebuilds the automatic queue in radio too (previously it only did
so for manual playback), keeping the on-air track current at its new index
with its elapsed time intact. Shuffle pins the on-air track first and
randomizes the rest, so the next song is always the row below the current one.
Automatic re-shuffling at the end of each pass is unchanged, as is the
saved-order persistence.

- Files touched:
  - `backend/app/broadcast.py`
  - `backend/app/routers/admin.py`
  - `backend/app/schemas.py`
  - `backend/tests/test_admin.py`
  - `backend/tests/test_live_control.py`
  - `frontend/src/api/client.ts`
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/styles/vintage.css`
  - `frontend/src/types.ts`
  - `frontend/src/api/client.test.ts`
  - `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx`
  - `frontend/src/pages/AdminPage.dom.test.tsx`
  - `docs/changelog.md` (docs)
- **Container restart required?** Yes — `backend` and `frontend`:
  `docker compose up -d --build backend frontend` (hard-refresh the browser
  afterwards).
- Verification: `cd backend && python -m pytest -q` — 305 passed.
  `cd frontend && npm test` — 289 passed; `npm run typecheck`; `npm run build`.

## 2026-10-20 — terminate TLS for `www.nakout.com` and redirect to the apex

`https://www.nakout.com/` failed with `tlsv1 alert internal error`: Caddy only
had a site block for `{$DOMAIN}`, so it had no certificate for the `www`
hostname and rejected the handshake. The `www` name already resolves (CNAME to
the apex) and `Strict-Transport-Security` includes `includeSubDomains`, so
browsers had no HTTP fallback either. Added a `www.{$DOMAIN}` site block that
308-redirects every request to `https://{$DOMAIN}{uri}`; Caddy obtains a
certificate for `www.nakout.com` automatically and preserves the path/query.

- Files touched:
  - `Caddyfile`
  - `docs/changelog.md` (docs)
- **Container restart required?** Yes — `caddy` only:
  `docker compose up -d caddy`.
- Verification: validated with the official Caddy 2 container:
  `docker run --rm -e DOMAIN=nakout.com -v "$PWD:/work:ro" -w /work caddy:2-alpine caddy validate --config Caddyfile --adapter caddyfile`
  — `Valid configuration`. Post-deploy, `curl -sSI https://www.nakout.com/`
  must return `308` with `location: https://nakout.com/`, and
  `curl -sSI https://nakout.com/` must still return `200`.

## 2026-10-19 — vinyl label shows round album art, not the square thumbnail (issue #27)

The record label was clipped to a circle, but the art inside it still read
as a square: `track.thumbnail_url` is YouTube's `hqdefault.jpg` — a 480x360
(4:3) rendition in which YouTube letterboxes the 16:9 frame (45px black
bars top/bottom), and album-art videos often bake their own square cover
into that frame. With `background-size: cover` the bars stayed visible at
the top/bottom of the label and the embedded square cover stayed visible in
the middle. Fixed with one declaration in `.record .label`:
`background-size: 177.78% auto` (= 480/270, the frame's 16/9 content ratio)
with `background-position: center`, which crops to the 16:9 frame's central
square so the round label is filled edge to edge. For full-bleed
thumbnails this is the standard center-square crop; the sleeve cover, the
admin nowcard and the deck markup are unchanged.

- Files touched:
  - `frontend/src/styles/vintage.css`
  - `docs/superpowers/specs/2026-10-19-vinyl-round-label-27-design.md`
    (new)
  - `docs/changelog.md` (docs)
- **Container restart required?** Yes — `frontend` only:
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `cd frontend && npm test` — 286 passed in 29 files;
  `npm run typecheck`; `npm run build`. Live check against the rebuilt
  container (headless Edge zoomed capture of the label: real `hqdefault`
  art now fills the circle, no bars or square edges; desktop 1280x900 and
  phone 390x844 views).

## 2026-10-19 — mobile playback: track transitions survive screen lock / inactive page (issue #25)

Listener playback used to stall when a phone was locked or the page went
inactive: the current song finished but the next one never started until
the phone was unlocked. Root cause is a regression introduced by the
song-gap (#7) and next-song pre-roll (#6) work: the transition moved from
the old event-driven path (the `ENDED` event reloading the same iframe)
to wall-clock timers — `scheduleSwap` / `scheduleGapStart` `setTimeout`s —
and mobile browsers freeze or heavily throttle those timers while the
page is inactive. The swap never fired, the 1 s tick was frozen too, and
nothing caught the missed boundary.

- `frontend/src/hooks/useYouTubePlayer.ts`:
  - extracted `performSwap` (the swap/demotion sequence) out of
    `scheduleSwap` so the boundary timer and the recovery path promote
    the pre-roll through the exact same code;
  - `startPreloaded` now promotes the pre-roll player directly when it
    already holds the next video while the active player is still on the
    previous one (the frozen-boundary case);
  - extracted the broadcast reconcile body into `applyBroadcast`
    (shared by the reactive effect and recovery, with a `forceLive` flag
    that skips the post-swap grace window on wake-up);
  - new `visibilitychange` recovery: on becoming visible it drops stale
    swap/gap timers, refreshes the broadcast immediately (instead of
    waiting for the throttled poll), promotes a healthy pre-roll whose
    boundary passed while hidden, and reconciles the active player;
  - the 1 s tick now reloads at the live position instead of seeking
    when the live target runs past the track's runtime (a seek would
    land in a dead buffer), and advances an `ENDED` player when the
    frame already points at the next track.
- `frontend/src/hooks/useYouTubePlayer.dom.test.ts`: four new tests —
  frozen-swap recovery on wake-up, preload promotion on
  `visibilitychange`, immediate broadcast refresh, and the
  reload-vs-seek guard.
- `docs/superpowers/specs/2026-10-19-mobile-background-transition-25-design.md`
  (new): regression analysis and fix design.
- **Container restart required (frontend):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `cd frontend && npm test` — 286 passed in 29 files (was
  282; +4 new tests); `npm run typecheck`; `npm run build`. Backend
  untouched.

## 2026-10-17 — loudness normalization across tracks (issue #23)

Tracks no longer jump in loudness between songs. Each track carries a loudness
offset derived from Deezer's keyless metadata (`gain` — no audio is downloaded
or analyzed; the browser cannot touch the YouTube iframe's audio) which is
applied to the player volume, so a given fader position sounds roughly the
same for every track. Backend: `trackcache` gains `gain_db`/`gain_checked_at`
(re-syncs preserve them when title/artist are unchanged, reset them otherwise);
a best-effort background backfill fills them after boot and after playlist
syncs (~0.3 s per lookup; ~4 min once for the existing library; disable with
`LOUDNESS_LOOKUP_ENABLED=false`); every track payload exposes
`volume_offset_db = clamp(LOUDNESS_TARGET_DB − gain, −15, +LOUDNESS_MAX_BOOST_DB)`
(defaults `-15` / `+6`, chosen so loud masters come down and quiet ones come
up while the station averages a few dB quieter). Frontend: the listener
applies `round(volume × 10^(offset/20))` (clamped 0–100) at every point the
player volume is set, including preload promotion; tracks without metadata
play exactly as before. Tuning is env-only: edit `LOUDNESS_TARGET_DB` /
`LOUDNESS_MAX_BOOST_DB` in `backend/.env` and restart `backend` — no rebuild.

- Files touched:
  - `backend/app/loudness.py` (new), `backend/app/models.py`,
    `backend/app/config.py`, `backend/app/schemas.py`, `backend/app/sync.py`,
    `backend/app/main.py`, `backend/app/routers/admin.py`
  - `backend/alembic/versions/f3a4b5c6d7e8_track_loudness.py` (new)
  - `backend/.env.example`
  - `backend/tests/test_loudness.py` (new), `backend/tests/test_models.py`,
    `backend/tests/test_sync.py`, `backend/tests/test_now.py`,
    `backend/tests/conftest.py`
  - `frontend/src/utils/loudness.ts` (new),
    `frontend/src/utils/loudness.unit.test.ts` (new),
    `frontend/src/hooks/useYouTubePlayer.ts`, `frontend/src/types.ts`,
    `frontend/src/hooks/useYouTubePlayer.dom.test.ts` (fixtures in
    `RadioPage.dom.test.tsx`, `NowPlayingPanel.dom.test.tsx`,
    `GenresPanel.dom.test.tsx`)
  - `docs/superpowers/specs/2026-10-17-loudness-normalization-design.md` (new),
    `docs/superpowers/plans/2026-10-17-loudness-normalization.md` (new),
    `docs/changelog.md` (docs)
- **Container restart required?** Yes — `backend` and `frontend`:
  `docker compose up -d --build backend frontend` (hard-refresh the browser
  afterwards; the loudness backfill starts in the background on backend boot).
- Verification: `cd backend && python -m pytest -q` — 298 passed.
  `cd frontend && npm run test` — 282 passed; `npm run typecheck`;
  `npm run build`. Live sanity check from the backend container against the
  real Deezer API: 4/4 known titles resolved (e.g. Led Zeppelin −14.3 →
  −0.7 dB, Limp Bizkit −6.8 → −8.2 dB, Bread −16.4 → +1.4 dB) and a nonsense
  title resolved to no correction.

## 2026-10-17 — no immediate repeat when a genre queue wraps (issue #20)

On a loop wrap the queue was reshuffled with no exclusion for the track that
had just finished, so the new pass could open on the very same track — a 50%
coin flip for a two-track genre. The wrap (and genre-switch) rebuild now
passes the just-finished track id into the randomize hook, and
`_auto_randomize` swaps it out of the first slot (with position 1) when the
shuffle lands it there. No extra randomness is drawn — the swap target is
fixed — so the queue stays a pure function of `(genre_id, run start time,
previous track)` and the listener's "up next" preload (`_peek_next`) still
matches the committed run. Manual transport is untouched; a one-track genre
cannot avoid the repeat.

- Files touched:
  - `backend/app/broadcast.py`
  - `backend/tests/test_broadcast.py`
  - `backend/tests/test_live_control.py`
  - `docs/changelog.md` (docs)
- **Container restart required?** Yes — `backend` only:
  `docker compose up -d --build backend`
- Verification: `cd backend && python -m pytest -q` — 266 passed.

## 2026-10-17 — PR bodies must end with a "Container restart" section (AGENTS.md)

Every pull request now ends with a `Container restart` section stating the
required rebuild(s) — e.g. `Yes — backend only: docker compose up -d --build
backend` — or `No restart required` for docs/tests-only changes, mirroring the
changelog entry. Documented in `AGENTS.md` so it applies to every session.

- Files touched:
  - `AGENTS.md` (docs)
  - `docs/changelog.md` (docs)
- **Container restart required?** No — documentation only.
- Verification: docs-only change; no tests affected.

## 2026-10-16 — randomize the genre queue on automatic run start (issue #14)

The broadcast replayed each genre's tracks in the same saved order every time
the scheduler switched to it. Now, whenever an **automatic** genre run starts —
initial start, Auto/resume, a scheduler genre-to-genre switch, a loop wrap, or
the recovery rebuild after a snapshot track disappears — the queue is shuffled
for that run only. The shuffle is seeded from `(genre_id, run start time)`, so
the listener's "up next" preload matches what actually plays. The saved
`genre_order:<id>` and the admin's manual arrangement are untouched: the
shuffled order lives only in the existing `broadcast_state` run record, and
manual transport (Play a track, Next/Prev, Shuffle/drag-reorder) stays
deterministic.

- Files touched:
  - `backend/app/broadcast.py`
  - `backend/tests/test_broadcast.py`
  - `backend/tests/test_live_control.py`
  - `backend/tests/test_now.py`
  - `docs/changelog.md` (docs)
- **Container restart required?** Yes — `backend` only:
  `docker compose up -d --build backend`
- Verification: `cd backend && python -m pytest -q` — 258 passed.

## 2026-10-15 — plain "Nakout Radio" brand, no dot (issue #15)

The listener and admin headers rendered the brand as `Nakout<span>.</span>Radio`
with an amber dot. Changed both to plain `Nakout Radio` text (admin keeps its
`<small>Admin</small>` suffix). No CSS changes; the now-unused `.brand span`
rule in `vintage.css` is left in place.

- Files touched:
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/pages/AdminPage.tsx`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `frontend/src/pages/AdminPage.dom.test.tsx`
  - `docs/changelog.md` (docs)
- **Container restart required?** Yes — `frontend` only:
  `docker compose up -d --build frontend`
- Verification: `npx vitest run` (both page test files pass);
  `grep -r "Nakout<span>" frontend/src` returns nothing; `npx tsc --noEmit`
  clean.

## 2026-10-15 — docs: fix the Caddy ports in AGENTS.md; record review follow-ups

The runtime note in `AGENTS.md` still listed `caddy` on host port `:8010`,
but since 2026-10-08 Caddy publishes `80`/`443` (see the changelog entry
below). Corrected, and clarified that `backend` (`:8011`) and `frontend`
(`:8012`) are loopback-only. Also added `docs/follow-ups.md`, which records
the recommended improvements from the 2026-10-15 project review, in priority
order: a CI workflow running the existing pytest / npm test / typecheck /
build commands, and enabling SQLite WAL + an explicit `busy_timeout` in
`backend/app/db.py`; plus the lower-priority nits (unused genre/queue
endpoints, `formatClock` duplication, a missing page-token loop guard in
`fetch_playlist_items`, `useYouTubePlayer` complexity, and the `advance()`
catch-up cost).

- Files touched:
  - `AGENTS.md`
  - `docs/follow-ups.md` (new)
  - `docs/changelog.md` (docs)
- **Container restart required?** No — documentation only, nothing served
  changes.
- Verification: none (no code changed). The SQLite defaults quoted in
  `docs/follow-ups.md` were checked against SQLAlchemy 2.0.36
  (`journal_mode=delete`, `busy_timeout=5000`).

## 2026-10-14 — preload the next song ahead of the boundary (issue #6)

Listeners on weak connections started every song cold: the only preload was
the 2 s gap. The backend now reports `next_track` + `seconds_until_start`
while a song is playing, and the player keeps a second, hidden YouTube player
that pre-rolls the next track muted for `PRELOAD_LEAD_SECONDS` (default 20,
0 disables); at the boundary the pre-rolled player is promoted with a warm
buffer and the old one is demoted. Failures fall back to the existing gap
preload; skips, admin actions, mid-gap joins, and unmount are handled, and a
post-swap resync keeps the client in step with the server.

- `backend/app/config.py`, `backend/.env.example`: new `PRELOAD_LEAD_SECONDS`
  setting (float, default 20, 0–300; 0 disables).
- `backend/app/broadcast.py`: `_peek_next()` extracted; `get_current()`
  reports the next track and seconds-until-start while playing (and in the
  snapshot-recovery path).
- `backend/app/schemas.py`, `backend/app/routers/now.py`: `NowOut` gains
  `preload_lead_seconds`.
- `frontend/src/types.ts`, `frontend/src/hooks/useBroadcast.ts`: carry
  `preloadLead` from poll + WebSocket frames.
- `frontend/src/hooks/useYouTubePlayer.ts`: lazy preload player, muted
  pre-roll in the lead window, boundary swap with role-aware state/error
  handling, resync after the swap, gap/error fallbacks, cancellation on track
  change, dual-player teardown.
- `frontend/src/pages/RadioPage.tsx`: hidden `#yt-preload` container.
- Design/plan: `docs/superpowers/specs/2026-10-14-preload-next-song-design.md`,
  `docs/superpowers/plans/2026-10-14-preload-next-song.md`.
- **Container restart required (backend + frontend):**
  `docker compose up -d --build backend frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: `python -m pytest -q` — 242 passed; `npm test` — 271 passed in
  28 files; `npm run typecheck` — clean; `npm run build` — succeeds.

## 2026-10-14 — long track/genre text truncates with an ellipsis on the radio and studio pages (issue #5)

Long track titles wrapped without a height cap, and long artist, genre, and
playlist names could overflow or stretch their rows on phones and desktop —
on the public radio page and in the studio. Track titles clamp to two lines;
artist names, queue rows, playlist labels, the genre kicker/deck label,
schedule rows, and timeline subtext truncate to one line, all with a trailing
ellipsis and `title` tooltips wherever they carry track text.

- `frontend/src/styles/vintage.css`: two-line clamp on `.np-title`; single-line
  ellipsis on `.sleeve .np-artist` / `#panel-now .nowcard .np-artist`, the
  `.queue-title`/`.queue-artist` rows (now at every viewport, not just mobile),
  `.kicker`, `.dj strong`, `.sched li span:first-child`, `.srow .sm b`,
  `.gtop b`/`.gtop .mono`, `a.pid`, `.blk .bt`, and
  `#panel-now .nowcard .meta .mono`; `.sleeve > div` gets `min-width: 0`.
- `frontend/src/pages/RadioPage.tsx`,
  `frontend/src/components/admin/NowPlayingPanel.tsx`: `title` attributes on
  the hero title/artist, the studio now-card, and the queue rows.
- Design/plan: `docs/superpowers/specs/2026-10-14-track-text-ellipsis-design.md`,
  `docs/superpowers/plans/2026-10-14-track-text-ellipsis.md`.
- **Container restart required (frontend):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm test` — 251 passed in 28 files; `npm run typecheck` —
  clean; `npm run build` — bundle contains the clamp/ellipsis rules.

## 2026-10-13 — song interval: 2s gap between songs so everyone starts together (issue #7)

Listeners on weak connections missed the first seconds of every song because
the next video started loading only when it was already on air. The backend now
inserts a station-wide silence gap (default 2s, `TRACK_GAP_SECONDS`) after every
automatically-advanced song: the boundary is `started_at + duration + gap`.
`/api/now` reports `phase: "gap"` with the just-finished `track`, the upcoming
`next_track`, and `seconds_until_start`. Listeners preload the next video muted
and paused during the gap and start it with a local timer at the exact boundary;
admin SKIP / PLAY NOW / AUTO still start a track immediately.

- `backend/app/config.py`, `backend/.env.example`: new `TRACK_GAP_SECONDS`
  setting (float, default 2, 0–30; 0 disables the gap).
- `backend/app/broadcast.py`: gap folded into `advance()`/`_advance_manual()`
  boundaries; `get_current()` reports the gap phase and dry-runs the boundary
  to expose the next track.
- `backend/app/schemas.py`, `backend/app/routers/now.py`: `NowOut` gains
  `phase`, `next_track`, `seconds_until_start`.
- `frontend/src/types.ts`, `frontend/src/hooks/useBroadcast.ts`: gap fields
  carried through poll + WebSocket frames.
- `frontend/src/hooks/useYouTubePlayer.ts`: preload (mute + load + pause),
  boundary-timed start, drift/resume gating during the gap, preloaded-video
  reuse, gap-aware retry, mid-gap join.
- `frontend/src/pages/RadioPage.tsx`: previous track stays visible during the
  gap; progress bar and times hidden; header keeps "On air".
- Design/plan: `docs/superpowers/specs/2026-10-13-song-interval-gap-design.md`,
  `docs/superpowers/plans/2026-10-13-song-interval-gap.md`.
- **Container restart required (backend + frontend):**
  `docker compose up -d --build backend frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: `python -m pytest -q` — 235 passed; `npm test` — 249 passed in
  28 files; `npm run typecheck` — clean.

## 2026-10-13 — docs: git/GitHub activity must use the xjojoramirez account

- `AGENTS.md`: new "Git & GitHub accounts" section — all commits and
  `gh` operations in this project run as xjojoramirez (never
  jojoxprimary); documents the repo-local git identity, the `gh auth
  switch` pre-flight, and the `main-protection` ruleset (PRs only).
- **Container restart required?** No — documentation only, nothing
  served changes.
- Verification: none (no code changed).

## 2026-10-13 — listener playback: auto-resume after mobile suspends the player (issue #4)

Mobile listeners could return to a silent radio page while the backend
kept advancing: when the OS/browser suspends the tab mid-song (screen
lock, app switch, network stall — the `wss://…/api/ws/radio` "opening
handshake timed out" console log is part of that same suspension), the
YouTube iframe is left PAUSED/CUED. The sync logic only ever corrected
a PLAYING player (drift seek) or reloaded an ENDED one, so if the
*same* track was still live on return, nothing ever resumed playback —
"sometimes stops playing" until the next track change or reload.

- `frontend/src/hooks/useYouTubePlayer.ts`: the 1 s reconcile tick now
  resumes a PAUSED or CUED player while a live track is current — it
  seeks to the live position and calls `playVideo()`. Throttled to one
  attempt per 3 s while the browser keeps the player stopped, reset as
  soon as PLAYING is observed. BUFFERING is left untouched and ENDED
  keeps its existing reload path.
- Tests: `useYouTubePlayer.dom.test.ts` (resume on pause, throttle,
  throttle reset after resume, buffering untouched) plus PAUSED/CUED in
  the player-state fixtures of `RadioPage.dom.test.tsx`.
- WebSocket reconnect needs no change: close/error already reconnects
  with capped backoff and the 5 s `/api/now` poll covers state while the
  socket is down; Chrome's handshake-timeout message is a symptom of the
  suspension, not the cause of the silence.
- **Container restart required (frontend):**
  `docker compose up -d --build frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: `npx vitest run` 238 passed in 28 files (was 234; +4 new
  tests), `npm run typecheck` + `npm run build` clean.

## 2026-10-12 — playback: never serve non-embeddable tracks; listener auto-retries instead of dead-ending on Retry

Fixes the weekend "Tune in 0:00 / 0:00 + Retry" dead end. Root cause:
the listener "player" is a YouTube IFrame; `onError` (embedding
disabled / removed / age- or region-locked) left the page stuck because
the old Retry button only re-polled `/api/now`, and `setError(false)`
ran only when the video id changed — so Retry was a no-op while the
same track stayed current.

- `backend/app/youtube.py`: replaced `fetch_video_durations` with
  `fetch_video_info` (a `videos.list` call now requesting
  `part=contentDetails,status`, returning a `VideoInfo` with
  `duration_seconds` + `embeddable`), and added `fetch_playlist_tracks`
  which drops any track whose video is `embeddable == false` or omitted
  from `videos.list` (deleted/private). This is the real fix: bad
  videos never enter `TrackCache`.
  - Operational note: filtering happens at sync time, so admins should
    re-run Sync (per-playlist refresh or "sync all") once after deploy
    to purge already-cached non-embeddable tracks.
- `backend/app/routers/admin.py`: `_build_fetch` now delegates to
  `fetch_playlist_tracks`, so create/refresh/sync-all all filter.
- `frontend/src/hooks/useYouTubePlayer.ts`: removed the `error` control
  and added automatic recovery — `onError` schedules
  `loadVideoById` of the current track with capped exponential backoff
  (1s → 15s), reset on `PLAYING` and on track change; the timer is
  cleared on unmount.
- `frontend/src/pages/RadioPage.tsx`: removed the Retry button; the
  track info is no longer hidden behind `player.error`.
- Tests: `backend/tests/test_youtube.py` (video-info parse, batching,
  embeddable-default, playlist filtering), `frontend/src/hooks/
  useYouTubePlayer.dom.test.ts` (auto-reload on error, backoff,
  backoff reset on resume), `frontend/src/pages/RadioPage.dom.test.tsx`
  (no Retry button after error, tune control + track remain).
- **Container restart required?** Yes — both halves changed:
  `docker compose up -d --build backend frontend` (backend filters on
  sync, frontend changes the served bundle). Hard-refresh after.
- Verification: `python -m pytest -q` 223 passed; `npx vitest run`
  234 passed in 28 files; `npm run typecheck` clean.


## 2026-10-10 — tests: de-flake NowPlayingPanel mobile-scroll assertion

- `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx`: the
  "scrolls the current row into view on mobile" test asserted
  synchronously right after the now-state badge appeared, while the
  scroll effect also waits on the genre-tracks fetch — under load the
  row could exist before the effect flushed and the spy stayed empty.
  The positive assertion now retries via `waitFor`, and the desktop
  counterpart waits for the queue row before asserting
  `scrollIntoView` was never called (previously vacuous if tracks were
  still loading). Test-file change verified 5× in a row plus full
  suite; the `act(...)` stderr warnings visible during test runs are
  pre-existing (useBroadcast / useYouTubePlayer / RadioPage hook
  tests), unrelated to this failure.
- **Container restart required?** No — tests only, nothing served
  changes.
- Verification: `npx vitest run src/components/admin/NowPlayingPanel.dom.test.tsx`
  25/25 five consecutive runs; full suite 231/231 in 28 files;
  `npm run typecheck` clean.


## 2026-10-10 — studio layout: constant page width across tabs, schedule panel no longer overflows

- `frontend/src/styles/vintage.css`:
  - `body:has(.admin-page) { justify-items: stretch }` — `body` is a
    `place-items: center` grid, which made `#root` shrink-to-fit the
    active tab's content, so `.admin-page`'s
    `min(1120px, calc(100% - 32px))` resolved against a different parent
    width on every tab (measured 1120 / 696 / 557 / 676 px on
    Now / Playlists / Genres / Schedule). Stretching `#root` gives the
    page column one definite width on all tabs; the login box
    (no `.admin-page`) keeps its old centered fit.
  - `html { scrollbar-gutter: stable }` — stops the ~15 px column jump
    when tabs toggle the vertical scrollbar.
  - `.admin-panel { min-width: 0 }` — the schedule panel (grid item)
    couldn't shrink below the timeline's `min-width: 640px` plus card
    padding, so it poked past the page's rounded edge at narrow widths;
    now the timeline scrolls inside its card instead
    (`.tlscroll` handles it).
- Verified with headless-Edge probes against the running container:
  page width 1120 px on all four tabs at 1440 viewport / 753 px at
  800, zero elements poking past the page edge, no horizontal page
  scroll, login page and public homepage unchanged.
- **Container restart required (frontend):**
  `docker compose up -d --build frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: frontend 231 tests / 28 files, `npm run typecheck` +
  `npm run build` clean (CSS-only change).

## 2026-10-09 — admin-deck-ui branch complete — admin reskinned to the Nakout Admin reference: genre colours, grouped playlists, visual schedule timeline, reference nowcard

- Admin studio (`/studio`) now matches `UI reference/Nakout Admin.html`
  (untracked reference; same vinyl-deck world as the homepage):
  - **Backend**: `Genre.color` (hex accent colour, palette backfill
    migration `a1b2c3d4e5f6`; colour CRUD on studio endpoints; colour
    serialized on public genre/now/schedule responses; radio WS push on
    change) and `Playlist.synced_at` (migration `b2c3d4e5f6a7`, set on
    every sync, backfilled from track cache) plus a new
    `PUT /api/studio/playlists/{id}` genre-move endpoint.
  - **Shell**: brand header ("Nakout.Radio Admin" + back + logout), tab
    pills with live counts (playlists/genres/slots), natural page scroll,
    toast feedback (role="status", 2.2 s, re-arms on repeats) replacing
    success banners; errors stay inline; confirm dialogs unchanged.
  - **Playlists**: summary line, add card with "Paste a link / From your
    channel" segments, colour-chip genre picker, per-genre groups with
    refresh-all, per-row "Synced X ago", YouTube links, move select
    (flash), channel browse as cover-card grid (generative cover
    fallback).
  - **Genres**: colour swatches, cards with colour top edge, stats chips,
    "Add one" / "Schedule it" quick links, "Play now" (starts the genre's
    first track), inline edit with colour, cascade delete confirm.
  - **Schedule**: on-air card (genre since / next slot from
    `GET /api/schedule/now` — newly consumed), Sun-first day pills with
    today dot, visual 24h timeline (coloured blocks, carry-over,
    "Nothing scheduled" gaps, Now marker, click-empty-to-add,
    click-block-to-edit), slot form with presets and live sentence
    preview, 409 conflicts inline, day list rows.
  - **Now Playing**: reference nowcard (cover + title/artist/meta +
    progress bar, a11y preserved), decorative knobs removed, sync-all
    spinner.
- Deliberate cuts vs the reference (no undo on destructive actions —
  confirm dialogs instead; genre-card "N playlists" and "Starts …" chips
  — data not exposed by the API; browser-local schedule hints carry a
  "Times are shown in your local time zone." note).
- **Container restart required (backend + frontend):**
  `docker compose up -d --build backend frontend`, then hard-refresh
  the browser (Ctrl+Shift+R).
- Verification: backend `pytest -q` 221 passed; frontend 231 tests /
  28 files, `npm run typecheck` + `npm run build` clean.

## 2026-10-09 — task 9: now playing panel polish to reference (nowcard, mixer, sync spinner)

- `frontend/src/components/admin/NowPlayingPanel.tsx`: the on-air card is
  rebuilt as the reference `.nowcard` (`UI reference/Nakout Admin.html`
  238-286) — 96px `.cover` (background-image from the live
  `thumbnail_url`, falling back to `cssCover(track.title)`) beside info
  (`h3.np-title`, `.np-artist`, `.meta` row with `Genre: X` `.mono` + the
  unchanged `SOURCE_LABELS` `.badge source-*`); the `.np-bar`
  progressbar spans the card grid below with its exact a11y attributes
  preserved (`role="progressbar"` `aria-label="Playback position"`
  `aria-valuenow`); the offset clock stays in `.np-times` (last grid row).
  The three decorative `.deck-knob` spans were removed from the admin
  mixer (reference mixer is DJ + VU only; `.deck-knob` CSS kept for the
  public page / interactive knob). Sync-all shows a `.chip` with a
  `.spin` icon and is disabled while the request is pending (local
  `syncingAll`); notice/error handling unchanged.
- `frontend/src/styles/vintage.css`: added `#panel-now`-scoped nowcard
  rules (96px cover column, nowcard title sizing, `.meta` flex row,
  `.np-bar`/`.np-times` spanning `grid-column: 1 / -1`); removed the dead
  `#panel-now .admin-sleeve` rule. Public `.np-*`, `.sleeve`, `.np-cover`
  and `.deck-knob` shared rules untouched.
- `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx`: added
  nowcard layout + no-decorative-knob + progressbar-a11y test, sync-all
  spinner pending/resolved test, cover fallback test (empty thumbnail →
  `cssCover` style) and thumbnail-URL cover test; `cssCover` is mocked
  (jsdom rejects the real SVG data URI's unencoded parens — same pattern
  as `PlaylistsPanel.dom.test.tsx`).
- Frontend source only; rebuild `frontend` to ship:
  `docker compose up -d --build frontend` (hard-refresh after).
- Verification: `npm run test` 231 passed (28 files), `npm run typecheck`
  clean, `npm run build` ok.

## 2026-10-09 — schedule panel fixes: tz note, strip-click guard, form a11y, stale error clearing

- `frontend/src/components/admin/SchedulePanel.tsx`: browser-timezone note
  in the `.sub` intro line wrapped in `.mono`; form day toggles wrapped in
  `role="group"` `aria-label="Repeat on"` (visual label kept); sentence
  falls back to "Pick a genre and a start time." when no days are
  selected; inline conflict error now also clears on genre-chip and
  day-pill/preset changes (was only time-change/reopen/submit).
- `frontend/src/components/admin/ScheduleTimeline.tsx`: strip clicks are
  ignored when the strip rect width is 0 (guards Infinity minute math).
- Frontend source only; no Docker restart required (rebuild `frontend`
  to ship: `docker compose up -d --build frontend`).
- Verification: `npm run test` 227 passed (28 files), `npm run typecheck`
  clean, `npm run build` ok.

## 2026-10-09 — task 8: admin schedule timeline, on-air card, day pills, sentence form

- `frontend/src/components/admin/ScheduleTimeline.tsx` (new): the 24h
  timeline strip — segments mirror the reference `buildSegs`: a carry-over
  block into `[0, firstStart)` labelled "continues" with the previous
  day's (Mon=0 indexing, previous six days only) last slot and its
  `--gc`, a `.blk.none` "Nothing scheduled" head gap when no previous
  slot exists, and one absolutely-positioned slot `<button>` per slot
  (left/width in % of 1440 min, `--gc` from the genre colour, 12h start
  label). Clicking a slot opens it for edit; clicking the strip (bubbling
  from the carry div, passing through the `pointer-events: none` gap
  divs) opens the add form at the clicked minute (30-min grid, clamped
  0..1410). `.nowl` "Now" marker only when the selected day is today and
  `nowMinutes` is provided. Ticks every 3 h labelled "12 AM … 12 PM …
  12 AM" (no "Midnight"); `.tl` carries
  `aria-label="Timeline for <full weekday>"`; `tlscroll/tlinner` keep the
  640 px min-width horizontal scroll.
- `frontend/src/components/admin/SchedulePanel.tsx`: rebuilt to the
  reference column — `h2.sec` "Schedule" + `.sub` line with the local
  timezone; `.card.onair` fed by `api.scheduleNow()` (fetched on mount,
  on slots change, and polled every 60 s via a cleared-on-unmount
  interval): live state shows `.led.live`, the genre dot + "On air:" +
  `since <time>[ <weekday>]` and `Next: <genre> at <time>
  today|tomorrow|<weekday>` computed from the slots and the local clock,
  null-genre shows "Nothing scheduled yet / Add a slot to start the
  automatic schedule."; `.head` pairs the Sun-first `.dayseg` day pills
  (`aria-pressed`, `.pill`, red `.tdot` "Today" dot inside today's pill,
  selecting a pill re-scopes an open ADD form's days to that day) with a
  "+ Add slot" button that toggles to "Close" while the fresh-add form is
  open; the sentence form `.card.sform` (amber border) has genre chips
  (`GenreChipRadio`), "Weekdays/Weekends/Every day" `.presets` plus
  individual `.pill` day toggles, a ≤220 px "Start time" time input, the
  `data-testid="sentence"` preview ("<Genre> will start at <12h time> on
  <day label> and play until the next slot begins."), inline `.hint.err`
  for API conflicts (409s no longer go to the global error toast), and
  Cancel + "Add slot"/"Save slot" actions (save gated on genre + days +
  time); fresh adds prefill the start at the first free 30-min boundary
  from 06:00 (`freeStart`) or the clicked minute; day list rows `.srow`
  (+ `.dim`) per segment with the "6:00 AM to 9:30 AM"-style range,
  genre, `fmtMin` duration chip, `formatDays` repeat label, Edit/Delete
  (delete keeps the ConfirmDialog), "… continues from <weekday>" carry
  rows, "Nothing scheduled" gap rows whose "Add slot" opens the form at
  that minute, and an "Add the first slot" empty state opening at 06:00;
  `initialGenre` is consumed once on mount behind a ref guard (preselects
  the chip for fresh adds, fires `onIntentConsumed` once); the
  `onCountChange` tab-badge contract is kept.
- `frontend/src/components/admin/ScheduleTimeline.dom.test.tsx` (new,
  8 tests) and `frontend/src/components/admin/SchedulePanel.dom.test.tsx`
  (new, 19 tests): colours/labels/positioning, carry + gap segments,
  strip-click rounding with a mocked `getBoundingClientRect`, now-marker
  presence, tick labels, Sun-first pills + today dot, pill swapping,
  prefilled edit form, presets/sentence/save gating, create/update
  payloads, inline 409, confirm-dialog delete, day-list rows, intent
  consumption, count + on-air refresh.
- `frontend/src/pages/AdminPage.dom.test.tsx`: the four schedule-slot
  tests updated to the new markup (chip radiogroup, "+ Add slot", inline
  `.hint.err` conflict assertion, day-list rows instead of the old
  `<li>` list) and `scheduleNow` added to the mocked API.
- `frontend/src/styles/vintage.css`: added the schedule reference
  families (`.admin .onair` scoped so the public deck header keeps its
  mono `.onair`, `.led.live`, `.lab`, `.tlscroll/.tlinner/.tl/.blk`
  (`.bn/.bt/.carry/.none`)/`.nowl/.ticks` (`.f/.l`), `.sform`, `.dayrow`,
  `.pill` (+ `aria-pressed`, `.tdot`), `.presets`, `.sentence`, `.fa`,
  `.sform .two`, `.daylist`, `.srow` (+ `.dim/.sm/.tr/.sa`)); removed the
  now-unreferenced old schedule-list rules (`.days`, `.time-pair`,
  `.slot-form-actions`, `.genre-admin-list` + `.slot-editing`,
  `.slot-edit-head`, `.edit-badge`, `.st-name/.st-slug`, `.row-actions`,
  `.count-pill`) and their mobile/reduced-motion references, with `.pill`
  inheriting the 44 px touch target.
- `frontend/src/types.ts`: `CurrentGenre` now carries `offset_seconds`
  and `server_time` (matches `CurrentGenreOut`).
- `frontend/src/components/admin/GenreSelect.tsx`: deleted — its only
  consumer (the old schedule form) was replaced by the chip radio.
- Frontend-only; restart required: `docker compose up -d --build frontend`.
- Verified: `npm run test` 222 pass (28 files), `npm run typecheck` clean,
  `npm run build` ok.

## 2026-10-09 — fix: playlist thumb fit, dead media query, move-error test

- `frontend/src/styles/vintage.css`: `.pcard .pc img` now uses
  `object-fit: cover` (was `fill`) so 4:3 YouTube thumbs aren't stretched
  in the 16:9 card; removed the dead `@media (max-width: 920px) .browse`
  duplicate (the later ≤920px `repeat(2, 1fr)` block wins).
- `frontend/src/components/admin/PlaylistsPanel.dom.test.tsx`: added a
  move-error test — rejected `updatePlaylist` calls `onError` and still
  refetches via `listPlaylists`.
- Frontend-only; restart required: `docker compose up -d --build frontend`.
- Verified: `npm run test` 195 pass, `npm run typecheck` clean,
  `npm run build` ok.

## 2026-10-09 — task 7: playlists panel reskin — genre groups, chips, refresh-all, channel grid, move endpoint

- `frontend/src/components/admin/PlaylistsPanel.tsx`: rebuilt from the
  two-column layout to a single reference column — `h2.sec` "Playlists" +
  `.sub` summary (`N playlist(s) · M tracks across G genres.` with the
  computed totals); the add form became `form.card`/`.addlink` with a
  `.seg` two-toggle ("Paste a link" / "From your channel",
  `aria-pressed`), the link input is labelled "YouTube playlist link"
  (`inputmode=url`) with a live `.hint` (`.ok` "Playlist ID found: …" /
  `.err` for an invalid link *and* for duplicates — the duplicate hint
  reads "This playlist is already added under <genre>." and shows
  regardless of the selected genre); genre choice now uses
  `<GenreChipRadio>` (radiogroup "Genre") and Add playlist stays
  disabled until genre + a valid, non-duplicate link are in play;
  channel mode keeps the existing setup/save/browse logic but re-styles
  the saved list as a `.browse` grid of `.pcard`s (`.pc` 16:9 thumb with
  the real `<img>` when present, `cssCover(title)` background fallback
  when `thumbnail_url` is empty; header shows channel name + Change /
  "Refresh list", `already_added` cards render the `.added-badge`
  "Added to <genre>"); "Your playlists" `.head` pairs the `.ttl` with a
  `.filter-input` search (`input[type=search]`, `aria-label "Search
  playlists"`, kept contract) that filters rows across genre groups;
  groups are `section.group[style=--gc]` (dot, name, `.mono` count
  "N playlist(s) · M tracks", per-group "Refresh all" when N>0 firing
  all of the group's `refreshPlaylist` calls via `Promise.allSettled`
  then one combined notice — "Refreshing <genre>..." while pending;
  rows get a `.chip`/"Syncing" spinner while their refresh is in
  flight (`syncingIds`), and per-group busy state disables the
  buttons); rows are `.prow` (labelled `.pid` link or raw-id `.pid
  .idonly`, chips "N tracks" + mono "Synced <timeAgo>", Refresh /
  Remove) with a NEW genre move `<select aria-label="Genre for
  <playlist>">` that calls the new `api.updatePlaylist` and flashes the
  row (`.prow .flash` 1.4 s, same ref-guarded timer as the genre panel);
  flash also lands on newly added rows; empty states: a genre group
  with nothing shows `.gempty` "No playlists yet. Add one" (the link
  preselects that genre and flips back to link mode), a search with no
  matches shows `.empty` `No playlists match "<q>".`, and no genres at
  all shows `.empty` "Create a genre first, then add playlists to it."
  with a "Go to Genres" button via the new optional `onJump` prop
  (same `(tab, intent?)` signature as GenresPanel); `initialGenre` from
  the Genres quick link is now consumed once on mount via a `useRef`
  guard (StrictMode-safe): sets link mode + preselects the chip, then
  calls `onIntentConsumed` exactly once; the `onCountChange` contract
  (tab badge) is kept after loads/mutations.
- `frontend/src/api/client.ts`: added `updatePlaylist(id, { genre_id })`
  (`PUT /studio/playlists/{id}`).
- `backend/app/routers/admin.py`: added the `PlaylistUpdate` model and
  `PUT /studio/playlists/{playlist_id}` (requires admin; 404 for unknown
  playlist or genre; reassigns `genre_id`, commits, then pushes the
  refreshed `now` payload to the radio with the same build/commit order
  as `update_genre`).
- `backend/tests/test_admin.py`: move tests — happy-path genre update
  (200/`updated` + listed payload), unknown-genre/unknown-playlist 404,
  and an unauthenticated 401 (`3` new tests; `notify_radio` uses the
  monkeypatch-faked `_build_fetch` here only to keep the created
  playlist's sync offline).
- `frontend/src/styles/vintage.css`: added the playlists reference
  families (`.head`/`.sp`, `.filter-input`, `.addlink`, `.seg` with
  `aria-pressed` highlight + `font-family` inherit per the gchip fix
  pattern, `.addchannel`, `.browse`, `.pcard`/`.pc img` full-bleed
  16:9, `.groups`/`.group`/`.ghead`/`.prow`/`.prow .act select` pill,
  `a.pid`(+`.idonly`)/`.gempty`, `.empty` upgraded to the dashed-border
  grid style); removed the dead layout families it replaces —
  `.playlists-layout`/`.playlists-main`/`.playlists-side`/
  `.side-block`, the old `.added-playlists` row list (and its
  responsive rules), and the old channel chrome (`.channel-block`,
  `.channel-head`/`.channel-name`, `.channel-scroll`, `.channel-grid`,
  `.channel-card*`) — `.channel-setup`, `.count-pill` (Schedule),
  `.row-actions`, `.added-badge`, `.panel-head` (Now Playing) kept
  because they are still referenced; responsive tweaks for `.browse`
  at ≤920px and ≤380px and for `.prow` rows at ≤920px. Grep across
  `frontend/src` confirms no stale class references either way.
- `frontend/src/pages/AdminPage.tsx`: passes `onJump={jump}` to
  PlaylistsPanel so the "Go to Genres" button works.
- `frontend/src/pages/AdminPage.dom.test.tsx`: quick-link assertion now
  targets the new "Your playlists" heading; the add-by-URL test uses
  the chip radiogroup + "YouTube playlist link" label; the two channel
  tests click the "From your channel" segment first, "(5 tracks)" chip
  text, `synced_at` fixture completeness. No other flows changed.
- `frontend/src/components/admin/PlaylistsPanel.dom.test.tsx` (new):
  21 contract tests covering the summary line, genre groups + per-group
  empty/Refresh-all, row anatomy (links, chips, `timeAgo`, move select
  → `updatePlaylist` + flash, "Syncing" spinner), search filtering +
  no-match empty, segmented control, add-form hints (valid/invalid/
  duplicate), chip-driven add + notice, create/refresh error paths,
  channel save/browse/reload/add-from-browse + `cssCover` fallback,
  `initialGenre` intent consumption (once), refresh-all fan-out,
  ConfirmDialog removal, count callback and the no-genres empty state.
- Restart: backend + frontend —
  `docker compose up -d --build backend frontend` (then hard refresh).
- Verification: backend `python -m pytest -q` (221 passed), frontend
  `npm run test` (194 tests / 26 files), `npm run typecheck`,
  `npm run build` — all green.

## 2026-10-09 — task 6 follow-up: genre panel polish — flash timing, quick-link labels, default swatch

- `frontend/src/components/admin/GenresPanel.tsx`: `flash(created.id)`
  in `addGenre` now runs after `await onGenresChanged()` resolves (a
  slow refresh can no longer strand the flash before the new card
  exists); the flash timer lives in a `useRef` (mirroring `Toast.tsx`)
  that is cleared before re-arming and on unmount via an empty-deps
  `useEffect` cleanup, keeping the identity-guarded functional update;
  empty-genre quick links got descriptive accessible names
  (`aria-label="Add playlist to X"` / `aria-label="Schedule X"`); the
  add-form colour now defaults to `GENRE_PALETTE[0]` (#f2a33a brand
  amber) instead of palette[7].
- `frontend/src/components/admin/GenresPanel.dom.test.tsx`: quick-link
  clicks updated to the new role names; added a rejection-path test —
  `updateGenre` rejecting (409) toasts the error and keeps the inline
  editor open.
- `frontend/src/pages/AdminPage.dom.test.tsx`: create-genre fixture +
  assertion use the new `#f2a33a` default colour.
- Restart: frontend only — `docker compose up -d --build frontend`
  (then hard refresh).
- Verification: `npm run test` (173 tests / 25 files),
  `npm run typecheck`, `npm run build` — all green.

## 2026-10-09 — task 6: genres panel reskin — colour cards, play now, cross-tab quick links

- `frontend/src/components/admin/GenresPanel.tsx`: rebuilt from the list
  layout to the reference card grid — `.ggrid` of `article.gcard` with a
  `--gc` colour accent (inset top edge), `.gtop` (colour dot + name +
  `/.mono` slug), `.gstats` chips ("N tracks", "default" when
  `is_default`), and a `.gwarn` row on `track_count === 0`
  ("No playlists" `chip.warn` + "Add one"/"Schedule it" `.btn-link`
  quick links that call the new `onJump`). "Play now" fetches
  `api.genreTracks(id)` and posts `api.play(id, first video id)`, toasts
  "Now playing X." and jumps to the Now Playing tab; an empty queue
  errors "\"X\" has no tracks yet. Add a playlist." instead. The add
  form became `form.card.gform` ("New genre" `.ttl`, `.gf-grid`
  name/slug with a `.pre` "/" prefix, `PaletteSwatches` "Genre colour";
  slug auto-fills from the name until manually edited, submit sends the
  swatch colour as the third `createGenre` argument, button disabled
  until name+slug). Inline edit stays in the card (`.gedit`) with the
  same "Edit genre name"/"Edit genre slug"/"Default genre" labels plus
  swatches; Save sends `{ name, slug, is_default, color }`; Save is
  disabled while name/slug is blank. Added a `flashId` "gcard flash"
  animation on the just-added/just-edited genre (cleared after 1.5 s).
  Section header is `h2.sec` "Genres" + `.sub` reference copy; empty
  state is `.empty` "No genres yet. Create your first one above."
  Delete keeps the ConfirmDialog message and flow. Heading semantics:
  `h2` → `h2.sec`, add-form title is `h3.ttl`.
- `frontend/src/pages/AdminPage.tsx`: cross-tab jump plumbing —
  `playlistIntent`/`scheduleIntent` state plus a `useCallback` `jump`
  that records an optional `{ playlistsGenre?, scheduleGenre? }` intent
  and switches tabs; GenresPanel gets `onJump={jump}`;
  PlaylistsPanel/SchedulePanel receive `initialGenre={…Intent}` and
  `onIntentConsumed` (typed props only — consumed in tasks 7/8);
  logout resets both intents.
- `frontend/src/components/admin/PlaylistsPanel.tsx`,
  `frontend/src/components/admin/SchedulePanel.tsx`: typing-only
  optional props `initialGenre?: number | null` and
  `onIntentConsumed?: () => void` with doc comments; no behaviour yet.
- `frontend/src/styles/vintage.css`: added the missing admin
  primitives (`.chip`/`.chip.warn`/`.chip.ok`, `.mono`, `h2.sec`,
  `.sub`, `.ttl`, `.empty`) and the reference gcard family (`.gform`,
  `.gf-grid` 1.4fr/1fr collapsing at ≤640px, `.pre` slash prefix,
  `.ggrid` minmax(300px,1fr) collapsing at ≤400px, `.gcard` with the
  `--gc` inset top edge — background tokenised to `--cream-soft` to
  match existing cards, `.gtop`, `.gstats`, `.gwarn`, `.gact`,
  `.gedit` + its `.field-inline` checkbox row since the old
  `.genre-admin-list`-scoped rule no longer applies, `.btn-link`).
  `.genre-admin-list`/`.st-name`/`.st-slug`/`.row-actions` kept for the
  Schedule rows.
- `frontend/src/components/admin/GenresPanel.dom.test.tsx` (new):
  11 cases — card colour/slug/chips/default pill, empty-genre warning +
  quick-link intents, slug auto-fill until touched, add button
  disabled state, add with swatch colour + notice, Play now happy path
  (genreTracks → play(v1) → notice + jump) and empty-queue error path
  (no play call), edit colour change + flash class, Save disabled on
  blank name/slug with no api call, delete confirm message + cancel +
  confirm, empty state.
- `frontend/src/pages/AdminPage.dom.test.tsx`: updated the genre
  create/edit fixtures to carry `color` and the assertions to the
  new `createGenre(name, slug, color)` / `updateGenre(id, {…, color})`
  payloads; added a jump test ("Add one" switches to the Playlists
  tab).
- Restart: frontend only —
  `docker compose up -d --build frontend` (then hard refresh).
- Verification: `npm run test` (172 tests / 25 files),
  `npm run typecheck`, `npm run build` — all green.

## 2026-10-09 — task 5 follow-up: toast re-arm on repeat notices, mobile page paddings, dead rule removal

- `frontend/src/pages/AdminPage.tsx`: `notice` is now
  `{ text: string; id: number } | null` with a monotonic
  `noticeEpoch` ref; `onNotice` bumps the epoch and `<Toast>` is
  rendered with `key={notice?.id ?? 0}`, so a repeated identical
  message remounts the toast and restarts its 2.2 s auto-hide instead
  of being swallowed by the still-running timer. `onDone`/`onError`/
  logout clear to `null`. No test was added for the double-notice
  flow (fake timers vs `findByRole`-style async utils in this suite
  are flake-prone; the re-arm is a plain `key` remount verified by
  the existing 160-test suite).
- `frontend/src/styles/vintage.css`: inside the ≤600px media block the
  page wrapper keeps its own paddings via
  `.admin-page { padding: 8px 4px 40px; }` (declared after the
  `.admin` shorthands, generous bottom clears the fixed toast), and
  the ≤380px block gets `.admin-page { padding: 16px 10px 40px; }`.
- Removed the dead `.admin .notice` rule (no JSX consumer — notices
  render through `Toast` since the task 5 shell change).
- Restart: frontend only —
  `docker compose up -d --build frontend` (then hard refresh).
- Verification: `npm run test` (160 tests / 24 files),
  `npm run typecheck`, `npm run build` — all green.

## 2026-10-09 — task 5 admin shell: brand header, counted tabs, toast, scrolling page

- `frontend/src/pages/AdminPage.tsx`: ready header replaced with the
  reference brand row (`header.admin-top` › `div.brand` "Nakout.Radio
  Admin" + `.top-r` with `a.back` and the Log out button); notice banner
  swapped for `Toast`; wrappers now `.admin.admin-page` in all phases
  (checking/login/ready); dropped the `admin-fixed` body-class effect and
  the `admin-stable` class; moved `tabsDef` inside the component with
  live counts (`Playlists`/`Schedule` start `null`, `Genres` =
  `genres.length`); logout resets the counts; passes
  `onCountChange={setPlaylistCount}` / `{setSlotCount}` to the panels.
- `frontend/src/components/admin/Tabs.tsx`: `TabDef` gains
  `count?: number | null`; renders `span.count` after the label when a
  count is present.
- `frontend/src/components/admin/PlaylistsPanel.tsx` +
  `SchedulePanel.tsx`: optional `onCountChange?: (count: number) => void`
  prop; called with the resolved list length in `loadAdded` /
  `loadSlots` (destructured `loaded` value), so tab counts update on
  add/remove/delete and tab mount.
- `frontend/src/styles/vintage.css`: REMOVED `body.admin-fixed`,
  `.admin-shell`, the shell-fit `#panel-playlists`/`#panel-now`
  flex/overflow/scroll blocks, mobile neutralizers for the same,
  `.admin-stable`, `.admin-header`/`.admin-header-actions`, and kept
  only deck proportions (`#panel-now .admin-deck` trimmed to
  grid columns + padding, `#panel-now .admin-sleeve` intact).
  `.admin-tabpanel` is now `display: grid; gap: 18px; min-width: 0`.
  ADDED `.admin-page` (1120px shell, 22px grid gap, natural page
  scroll), margin resets for `.admin-tabs`/`.banner`/`.admin-panel`
  inside it, `.admin-top`, `.admin .brand small`, `.top-r`, `a.back`
  (+ hover), `.count` pill + `.admin-tabs .active .count`, flex
  alignment on `.admin-tabs button`; mobile block updated
  (`.admin-top .brand`, `.top-r` rules; login `h1` sizing kept).
  Reuses the existing public `.brand`/`.brand span` rules — no admin
  additions leak onto the public page.
- Tests: `AdminPage.dom.test.tsx` — tab-name queries moved to
  `/^Label/` regexes (counts append), playlist-sync notices asserted
  via `findByRole("status")` toast instead of the banner, added
  "renders the brand header" test and a Playlists-tab count
  assertion (21 tests). `Tabs.dom.test.tsx` — added count-pill
  test (2 tests).
- Restart: frontend only —
  `docker compose up -d --build frontend` (then hard refresh).
- Verification: `npm run test` (160 tests / 24 files, was 158),
  `npm run typecheck`, `npm run build` — all green.

## 2026-10-09 — task 4 primitives polish: gchip font inheritance, hint variants, toast cosmetics + unmount test

- `frontend/src/styles/vintage.css` (admin primitives block):
  `.gchip` now declares `font-family: var(--font-body)` +
  `font-size: 0.9rem` (buttons don't inherit fonts from this file);
  added `.hint.err` / `.hint.ok` variants after the bare `.hint` rule;
  `.toast` set to `opacity: 1` and `transform: translateX(-50%)`
  (dropped the dead 8px offset). No visual change to anything currently
  rendered — the touched selectors are not used on-screen yet.
- Added a timer-unmount test to
  `frontend/src/components/admin/Toast.dom.test.tsx`
  (`onDone` never fires after unmount; suite now 158 tests in 24 files).
- Restart: frontend only (`frontend/src/styles/**` is a served change,
  per AGENTS.md rule) — `docker compose up -d --build frontend`.
- Verification: `npm run test` (158 tests) + `npm run typecheck` +
  `npm run build` green.

## 2026-10-09 — shared admin UI primitives: Toast, PaletteSwatches, GenreChipRadio + CSS (admin reskin task 4)

- New `frontend/src/components/admin/`: `Toast.tsx` (capsule
  `role="status"` toast, 2.2 s auto-hide via `setTimeout`, renders null
  when the message is empty, timer keyed on the message only),
  `PaletteSwatches.tsx` (radiogroup of 8 `role="radio"` swatch buttons
  from `GENRE_PALETTE`, colour exposed as `--gc`), `GenreChipRadio.tsx`
  (radiogroup of genre chips with colour dot, `--gc` falling back to
  `var(--amber)` when `color` is empty; empty-genre list renders a
  `.hint` paragraph instead of the group). TDD: tests first, verified
  they failed, then implemented.
- `frontend/src/styles/vintage.css`: appended additive admin-primitive
  families (`.toast`, `.chips`/`.gchip`/`.dot`, `.swatches`/`.sw`,
  `.hint`, `.flash`, `.spin` + `@keyframes flash`/`spin`) anchored at the
  end of the admin section (after the schedule-slot rules, immediately
  before the `/* ---------- Vinyl deck ---------- */` comment) so all
  admin styles stay contiguous. Overlap audit before insertion: no
  pre-existing `.toast`, `.chips`, `.gchip`, `.swatches`, `.dot`,
  `.flash`, `.spin`, or `@keyframes spin` (keyframes in file were only
  `vu-flicker`, `skeleton-shimmer`, `modal-fade-in`, `modal-pop-in`).
  `.hint` existed only as the scoped `.admin-login .hint` (line ~554)
  with compatible colours, so the new bare `.hint` was safe to add
  unchanged (it only adds `min-height: 1.2em` where the scoped rule
  wins on colour/size/margin).
- New tests `Toast.dom.test.tsx` / `PaletteSwatches.dom.test.tsx` /
  `GenreChipRadio.dom.test.tsx` (10 tests total; task spec estimated
  ~12, spec-provided tests total 10). Deviation: `Toast` dep array is
  `[message]` with an eslint-disable comment instead of `[message,
  onDone]`, per task note (repo has no eslint setup; inline-arrow
  `onDone` at call sites would otherwise restart the timer per render).
- Files: `frontend/src/components/admin/Toast.tsx`,
  `PaletteSwatches.tsx`, `GenreChipRadio.tsx`,
  `Toast.dom.test.tsx`, `PaletteSwatches.dom.test.tsx`,
  `GenreChipRadio.dom.test.tsx`, `frontend/src/styles/vintage.css`,
  `docs/changelog.md`.
- Restart: frontend only (components unused elsewhere yet, no UI
  churn) — `docker compose up -d --build frontend`.
- Verification: `npm run test` → 24 files / 157 tests passed (147
  existing + 10 new); `npm run typecheck` → clean; `npm run build` →
  success.


## 2026-10-09 — follow-up: timeAgo offset parsing fixed + client colour-path payload tests

- `timeAgo` (`frontend/src/utils/format.ts`) appended `Z` to every
  string, so explicit-offset timestamps became `…+00:00Z` (unparseable →
  "NaNd ago"). It now parses strings ending in a `±HH:MM` offset or `Z`
  as-is and appends `Z` only to naive strings. Deviation from the
  suggested patch: the naive check also excludes `Z`-suffixed strings,
  otherwise `"…31Z"` became `"…31ZZ"` → NaN (caught by the existing
  unit test).
- Extended `frontend/src/utils/format.unit.test.ts`: `+00:00` →
  "5 min ago", `+02:00` → "2h ago" (offset honoured).
- Added payload coverage for the colour paths
  (`frontend/src/api/client.test.ts`, 15 → 18 tests): createGenre omits
  colour when unsupplied, sends `{name, slug, color}` when supplied,
  updateGenre forwards colour-only updates.
- Files: `frontend/src/utils/format.ts`,
  `frontend/src/utils/format.unit.test.ts`,
  `frontend/src/api/client.test.ts`, `docs/changelog.md`.
- Restart: frontend only (code changed) — `docker compose up -d --build
  frontend`.
- Verification: `npm run test` → 21 files / 147 tests passed (144 + 3
  client payload tests); `npm run typecheck` → clean; `npm run build` →
  success.

## 2026-10-09 — frontend data layer: colour/synced_at shapes, schedule time helpers, generated covers (admin reskin task 3)

- `Genre` gained `color: string`; `AddedPlaylist` gained
  `synced_at: string | null` (`frontend/src/types.ts`) — typed against the
  task-1/2 backend API (backend serializes `color` as `genre.color or ""`,
  `synced_at` as ISO-8601-with-`Z` or null).
- `api.createGenre` takes an optional `color` (omitted from the body when
  absent) and `api.updateGenre` accepts `color` in its updates
  (`frontend/src/api/client.ts`).
- New pure helpers in `frontend/src/utils/format.ts`:
  `minutesOf` ("06:05" → 365), `twelveHour` (minutes → "6:30 AM"/"Midnight"),
  `fmtMin` (90 → "1h 30m"), `timeAgo` (ISO string/null → "5 min ago"/"never",
  tolerant of a missing `Z`).
- New `frontend/src/utils/profile.ts`: `cssCover(seed)` renders a deterministic
  generative SVG (hash-picked palette/geometry) as a `url("data:image/svg+xml…")`
  CSS background value.
- New `frontend/src/palette.ts`: `GENRE_PALETTE` — 8 hex colours mirroring
  `backend/app/models.py` (parity re-checked in review; the frontend test is a
  sanity check, length + first colour).
- Test fixtures in `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx`
  gained the now-required `Genre.color` field.
- Files: `frontend/src/types.ts`, `frontend/src/api/client.ts`,
  `frontend/src/utils/format.ts`, `frontend/src/utils/profile.ts`,
  `frontend/src/palette.ts`, `frontend/src/utils/format.unit.test.ts`,
  `frontend/src/utils/profile.unit.test.ts`,
  `frontend/src/palette.unit.test.ts`,
  `frontend/src/api/client.test.ts`,
  `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx`,
  `docs/changelog.md`.
- Restart: frontend only (bundle-baked) — `docker compose up -d --build
  frontend`; note the colour/synced_at API shapes are typed but not yet
  visually consumed (that's a later reskin task).
- Verification (TDD: new tests written first, confirmed red, then green):
  `npm run test` → 21 files / 144 tests passed (previous 138 + 6 new);
  `npm run typecheck` → clean; `npm run build` → success. (File list and
  totals reflect the follow-up entry above; at this commit's time the
  suite was 144 in 21 files, with `client.test.ts` extended to 18 by the
  follow-up.)

## 2026-10-09 — backend tests: strengthened synced_at coverage (test-only)

- `backend/tests/test_admin.py` only: refresh test now nulls `synced_at`
  after create before refreshing (was un-failable); backfill migration
  fixture gained the `a1b2c3d4e5f6`-era `genre.color` column and a
  trackless playlist whose `synced_at` stays NULL after upgrade.
- Tests only — no container restart required.
- Verification: `python -m pytest tests/test_admin.py -k "synced" -q` →
  3 passed; full `python -m pytest -q` → 218 passed.

## 2026-10-09 — backend: playlist synced_at (set on sync, backfilled)

- `Playlist` gained a nullable `synced_at` datetime column
  (`backend/app/models.py`).
- `sync_playlist` (`backend/app/sync.py`) now stamps `playlist.synced_at` with
  naive UTC now just before its commit, so create, refresh, and sync-all all
  update the timestamp (all three call `sync_playlist` after the playlist row
  is committed).
- New migration
  `backend/alembic/versions/b2c3d4e5f6a7_playlist_synced_at.py`
  (revision `b2c3d4e5f6a7`, down_revision `a1b2c3d4e5f6`): batch-adds the
  nullable `synced_at` column and backfills it from `MAX(trackcache.fetched_at)`
  per playlist; playlists with no cached tracks stay NULL.
- `PlaylistOut` gained `synced_at: str | None = None`
  (`backend/app/schemas.py`); `list_added_playlists` serializes it as
  ISO-8601 with a `Z` suffix (`backend/app/routers/admin.py`).
- Files: `backend/app/models.py`, `backend/app/sync.py`,
  `backend/app/schemas.py`, `backend/app/routers/admin.py`,
  `backend/alembic/versions/b2c3d4e5f6a7_playlist_synced_at.py`,
  `backend/tests/test_admin.py`, `docs/changelog.md`.
- Restart required: backend only (model + migration + serialization changed) —
  `docker compose up -d --build backend`.
- Verification: `python -m pytest tests/test_admin.py -k synced_at -q` →
  3 passed (create-listing non-null, refresh non-null, migration backfill
  == `2026-10-01 10:00:00`); full `python -m pytest -q` → 218 passed
  (215 prior + 3 new). `python -m alembic heads` → single head
  `b2c3d4e5f6a7`; `alembic upgrade head` on a scratch sqlite db upgraded the
  full chain with `playlist.synced_at` present.

## 2026-10-09 — backend colour review fixes: honest palette wraparound, newline-safe colour validation

- Palette wraparound made honest in both places: exhausted-palette fallback
  now cycles by genre count (`backend/app/routers/admin.py`,
  `_first_unused_color`) instead of holding one colour forever, and the
  migration backfill (`backend/alembic/versions/a1b2c3d4e5f6_genre_color.py`)
  uses its `ORDER BY id` loop index to rotate. First-unused assignment for
  the ≤8-genre case is unchanged.
- Colour validation switched to `_COLOR_RE.fullmatch`
  (`backend/app/routers/admin.py`) so `"#123abc\n"` is rejected (422);
  normalize-then-store unchanged (`#FF00FF` → `#ff00ff`).
- Also includes the test-only commit `63478d9` (backfill migration test now
  asserts A = palette[0], B = palette[1] exactly); tests only, no behaviour
  change.
- Files: `backend/app/routers/admin.py`,
  `backend/alembic/versions/a1b2c3d4e5f6_genre_color.py`,
  `backend/tests/test_admin.py`, `docs/changelog.md`.
- Restart required: backend only (router logic + migration changed) —
  `docker compose up -d --build backend`.
- Verification: `python -m pytest -q` (whole backend suite) → 215 passed
  (colour tests: 6 passed, incl. new newline-reject + uppercase-normalize
  assertions).

## 2026-10-09 — backend: genre accent colour (model, migration, CRUD, serialization)

- Added `GENRE_PALETTE` (8 hex colours) and nullable `Genre.color` column
  (`backend/app/models.py`).
- New migration `backend/alembic/versions/a1b2c3d4e5f6_genre_color.py`
  (revision `a1b2c3d4e5f6`, down_revision `e5f6a7b8c9d0`): batch-adds the
  nullable `color` column and backfills each existing genre with the first
  unused palette colour (palette inlined in the migration, not imported).
  Note: the implementation plan claimed `d4e5f6a7b8c9` was the repo's latest
  revision; `e5f6a7b8c9d0` (add revoked session) was added later by the
  security-hardening commit, so the chain was corrected to that.
- `GenreOut` gained `color: str = ""` (`backend/app/schemas.py`); all
  serialization sites pass it through (`backend/app/routers/genres.py`
  list + detail, `backend/app/routers/now.py`, `backend/app/routers/schedule.py`).
- `backend/app/routers/admin.py`: `GenreIn`/`GenreUpdate` accept `color`
  (`#rrggbb` validated, lowercased, empty string rejected on update);
  create assigns the first unused palette colour when omitted; update
  validates before applying and now pushes `notify_radio(build_now(...))`
  so the public page stays in sync (refresh moved after the notify because
  the broadcast-state commit expires the returned ORM row).
- Tests added to `backend/tests/test_admin.py`: explicit colour on create,
  palette auto-assignment (first unused), update colour, invalid colour
  rejected (422), public genre list includes colour, and a hand-built
  pre-migration db backfill test via alembic subprocess (mirrors the
  repo's existing migration-test pattern).
- Restart required: backend only — `docker compose up -d --build backend`.
- Verification: `python -m pytest tests/test_admin.py -q` → 84 passed;
  `python -m pytest -q` (whole backend suite) → 215 passed.

## 2026-10-09 — volume fader follow-ups: Home/End key test added; fader spec drag-gain wording corrected

- Added a Home/End bounds test to
  `frontend/src/components/deck/VolumeFader.dom.test.tsx` (suite now
  138 tests in 18 files).
- Corrected the drag-gain wording in
  `docs/superpowers/specs/2026-10-09-volume-fader-design.md` (1:1, not
  the knob's delta/2 — code was already correct).
- Tests/docs only — no container restart required.
- Verification: `npm run test` (138 tests in 18 files) +
  `npm run typecheck` + `npm run build` green.

## 2026-10-09 — homepage mixer: added vertical volume fader beside master knob; removed decorative mini-knobs

- Added `VolumeFader` (`frontend/src/components/deck/VolumeFader.tsx`,
  `frontend/src/components/deck/VolumeFader.dom.test.tsx`): vertical
  `role="slider"` rail with drag (1:1 vertical gain, pointer
  capture/cancel), keyboard steps (arrows ±2 or ±10 with shift,
  PageUp/PageDown ±10, Home/End), clamped 0–100, `disabled` support.
- Wired into the RadioPage mixer below the master `VolumeKnob`
  (`frontend/src/pages/RadioPage.tsx`), bound to `player.volume` /
  `player.setVolume`, disabled when off air; the three decorative
  `.deck-knob` spans were removed (master knob unchanged).
- Fader rail/thumb styles added after the deck-knob rules
  (`frontend/src/styles/vintage.css`); `.deck-knob` styles kept for the
  admin Now Playing panel.
- Page DOM test extended: knob + fader share the same `aria-valuenow`,
  decorative knobs asserted gone (`frontend/src/pages/
  RadioPage.dom.test.tsx`).
- **Container restart required (frontend only):**
  `docker compose up -d --build frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: `npm run test` (137 tests in 18 files) +
  `npm run typecheck` + `npm run build` green.

## 2026-10-09 — vinyl-deck-ui branch complete — dark deck homepage (no listener skip/stop), dark admin studio with deck Now Playing (full transport), public GET /api/schedule/today

- Umbrella entry for the whole branch (details in the entries below), plus
  the final verification pass and two polish fixes: the admin sleeve
  progress bar gained `aria-label="Playback position"`
  (`frontend/src/components/admin/NowPlayingPanel.tsx`), and the RadioPage
  DOM suite gained a test covering the player-error Retry path (the
  `onError` wiring fires → "Retry" renders → clicking it re-fetches
  `/api/now`) (`frontend/src/pages/RadioPage.dom.test.tsx`, now 8 tests).
- Files touched: see entries below (branch-wide), plus the two polish files
  above and `docs/changelog.md` (this entry).
- **Container restart required (cumulative for the branch — both
  containers):** `docker compose up -d --build backend frontend`, then
  hard-refresh the browser (Ctrl+Shift+R).
- Verification: `npm run test` (130 tests in 17 files) + `npm run typecheck`
  + `npm run build` green; `python -m pytest -q` 209 passed.

## 2026-10-09 — admin studio Now Playing rebuilt as vinyl deck (full transport/queue intact); dead GenreDial + btn-danger hover contrast fixed

- Rebuilt the admin Now Playing panel JSX
  (`frontend/src/components/admin/NowPlayingPanel.tsx`) as a two-column
  vinyl studio: wooden `TurntableDeck` + mixer (VU meter, stationary deck
  knobs, "On the decks" genre strip) on the left; genre select, sleeve
  (cover art, genre kicker, track title/artist), progress bar with
  `formatClock(state.offset)` elapsed time and source badge, full transport
  (Prev/Next/Stop/Auto), draggable queue with Shuffle and per-row Play, and
  the interrupt-playback ConfirmDialog on the right. All logic, handlers,
  disabled conditions and state are unchanged — only markup/classes moved
  (old `.now-playing`/`.meta`/`.source` block is gone; "On air" appears only
  as the queue-badge, the sleeve uses `SOURCE_LABELS` like "Schedule").
- New `formatClock(totalSeconds)` helper appended to
  `frontend/src/utils/format.ts` (elapsed clock; `formatDuration` kept for
  queue rows).
- Admin deck CSS appended to `frontend/src/styles/vintage.css` right after
  the `#panel-now .queue-list` shell rules (`#panel-now .admin-deck` flex
  fill + `.np-col` column-flex override, 0.9fr/1.1fr grid, capped 460px
  deck, 84px admin sleeve, tightened gaps/title clamp), plus mobile
  (≤600px) additions inside the existing block (`.admin-deck` → `display:
  block`, uncapped `.deck`); queue overflow guards untouched.
- Fixed the `.btn-danger-solid:hover:not(:disabled)` affordance (previously
  a darkened hover that read as lower contrast; now `filter:
  brightness(1.08)` so the label stays readable on hover).
- Removed dead code `frontend/src/components/GenreDial.tsx` (own commit;
  referenced nowhere else — verified before deletion).
- Review follow-ups: scoped `.admin-deck`/`.admin-sleeve` grid columns with
  `#panel-now` (they were being beaten by later base rules in the deck
  section), replaced the hover rule with `filter: brightness(1.08)` and
  deleted the dead `.source .badge` rule, added a margin guard
  (`.admin-deck .np-title { margin: 6px 0 4px; }` against the global
  `.admin h2` margin), and gave the np-bar fill `role="progressbar"` +
  aria value attributes driven by a shared `livePct` const.
- Files touched: `frontend/src/components/admin/NowPlayingPanel.tsx`,
  `frontend/src/utils/format.ts`, `frontend/src/styles/vintage.css`,
  `frontend/src/components/GenreDial.tsx` (removed).
- **Container restart required (container `frontend` only):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm run test` (129 tests in 17 files, incl. unchanged
  `NowPlayingPanel.dom.test.tsx`) + `npm run typecheck` + `npm run build`
  green; `rg "now-playing|radio-cabinet"` (non-test files) reports no
  remaining matches.

## 2026-10-09 — vinyl deck homepage rebuild (Tune in / Tune out, no skip/stop)

- Rebuilt the listener homepage (`frontend/src/pages/RadioPage.tsx`) around
  the vinyl deck: turntable + mixer with VU meter and draggable volume knob
  (knob stays interactive even when offline), brand header with on-air LED
  and live listener count, now-playing sleeve with cover art + progress bar,
  and "Today's schedule" list highlighting the current slot (wraparound
  ranges, e.g. "5 pm – 5 am").
- Listener controls are now a single Tune in / Tune out mute button
  (playback stays muted until tuned in); no Next record / Stop on the
  homepage. A Retry button appears when the player errors.
- New schedule formatting helpers (`frontend/src/utils/deck.ts`):
  `formatClock`, `hourLabel`, `slotRange`, `todayScheduleRows` — unit tested
  in `frontend/src/utils/deck.unit.test.ts` (5 tests, red → green).
- RadioPage DOM tests rewritten (7 tests, verified failing against the old
  page first): genre kicker, tune in/out toggle, volume knob slider, absence
  of skip/stop controls, schedule rendering + current-slot highlight, graceful
  fallback when the schedule request fails, offline notice with disabled tune
  control.
- Removed the obsolete `frontend/src/components/NowPlaying.tsx` (only
  RadioPage imported it) and pruned the now-unused homepage CSS from
  `frontend/src/styles/vintage.css` (`.radio-cabinet`, `.radio-header`,
  `.listeners`, `.now-playing`, `.genre-row`, `.tuned-label`, `.genre-list`,
  `.auto`, `.controls`, `.genre-error`, `.volume`) plus the matching mobile
  (≤600px / ≤380px) rules; mobile homepage rules now target `.radio-page`,
  `.brand`, `.tune-btn`, `.sleeve`, `.np-cover`, `.np-title`. Admin still
  references `.now-playing` until its rebuild lands next.
- Files touched: `frontend/src/pages/RadioPage.tsx` (+ rewritten
  `RadioPage.dom.test.tsx`), `frontend/src/utils/deck.ts` (+ new
  `deck.unit.test.ts`), `frontend/src/styles/vintage.css`,
  `frontend/src/components/NowPlaying.tsx` (removed).
- **Container restart required (container `frontend` only):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm run test` (129 tests in 17 files) + `npm run typecheck`
  + `npm run build` green.

## 2026-10-09 — vinyl deck turntable + volume knob components (deck CSS, TDD)

- Added the reusable vinyl-deck components for the upcoming homepage and
  admin Now Playing panels:
  - `TurntableDeck({ playing, artUrl })`: wooden deck shell with spinning
    record (rAF spin loop, 33⅓ RPM target with spin-up/down inertia, honors
    `prefers-reduced-motion`), cover art on the record label, tonearm that
    swings when playing, 33/45 RPM markers
    (`frontend/src/components/deck/TurntableDeck.tsx`).
  - `VolumeKnob({ value, onChange, label, disabled })`: accessible
    `role="slider"` knob — arrow keys (±2), shift (±10), PageUp/PageDown,
    Home/End, vertical pointer drag with pointer capture, 0-100 clamping,
    `--r` rotation CSS variable
    (`frontend/src/components/deck/VolumeKnob.tsx`).
- Strict TDD: 6 `VolumeKnob` + 2 `TurntableDeck` DOM tests, verified red
  (module missing / drag coordinates lost) before green
  (`frontend/src/components/deck/*.dom.test.tsx`).
- Added the "Vinyl deck" CSS section (deck/platter/record/tonearm, RPM
  badges, mixer row, knob, now-playing sleeve/bar/times/tune button,
  schedule list, responsive + reduced-motion blocks) ahead of the
  mobile-width blocks in `frontend/src/styles/vintage.css`; the
  pre-existing `.vu-meter` rules are only overridden via
  `.mixer .vu-meter { height: 44px; }`. Review follow-up: the section was
  moved from EOF to sit just before the Mobile ≤600px block
  (`style: move vinyl deck section ahead of the mobile blocks`), and the
  knob gained a `pointerCancel` handler + 7th test clearing drag state
  mid-drag (`fix: clear knob drag state on pointer cancel`).
- Test-env fix (deviation note): jsdom 25 lacks a `PointerEvent`
  constructor, so RTL `fireEvent.pointer*` dropped `clientY`/`pointerId`
  and the knob drag test got `NaN`. Added a minimal `PointerEvent`
  polyfill (MouseEvent-based) to `frontend/src/test/setup.ts`, following
  the existing `matchMedia`/`scrollIntoView` polyfill style there; the
  existing `jest` shim and other shims are untouched.
- Files touched: `frontend/src/styles/vintage.css`,
  `frontend/src/components/deck/TurntableDeck.tsx`,
  `frontend/src/components/deck/TurntableDeck.dom.test.tsx`,
  `frontend/src/components/deck/VolumeKnob.tsx`,
  `frontend/src/components/deck/VolumeKnob.dom.test.tsx`,
  `frontend/src/test/setup.ts`.
- **Container restart required (container `frontend` only):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm run test` (121 tests in 16 files, incl. the 9 new
  deck tests) + `npm run build` + `npm run typecheck` green.

## 2026-10-09 — vinyl deck dark theme takeover (tokens + fonts) across site incl. admin

- Replaced the Google Fonts load (Bebas Neue + Inter) with Bricolage
  Grotesque (variable display/body face) + DM Mono (`frontend/index.html`;
  preconnect links unchanged).
- Took over the token palette in `:root` with the vinyl-deck dark theme
  (dark wood/cream/amber tokens, new `--font-mono`, `--vinyl`, `--led`,
  `color-scheme: dark`), and retuned headings + selection to the new
  display face.
- Dark-surface sweep across shared controls and admin surfaces: buttons
  (primary text, secondary, danger hover), inputs, admin card, banners
  untouched surfaces via tokens, progress track, skeletons, admin tabs,
  confirmation modal, lists, badges, queue rows, back link, channel
  cards, slot editor, scrollbars
  (`frontend/src/styles/vintage.css`).
- Files touched: `frontend/index.html`,
  `frontend/src/styles/vintage.css`. Review follow-up: the same takeover
  also fixed dark-theme contrast on `.admin .days button.active` and
  `.btn-danger-solid` (dark `#1c110a` text on amber/danger fills).
- **Container restart required (container `frontend` only):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm run test` + `npm run build` green (112 tests passed
  in 14 files; vite build succeeded).

## 2026-10-09 — frontend schedule/today types + useTodaySchedule hook (5-min refresh)

- Added the frontend fetch layer for the listener-homepage schedule deck
  (rendering lands in a later task):
  - `SlotToday` / `ScheduleToday` types appended after `ScheduleSlot`
    (`frontend/src/types.ts`).
  - `api.scheduleToday()` calling `GET /api/schedule/today`
    (`frontend/src/api/client.ts`).
  - `useTodaySchedule()` hook: fetch on mount, then a 5-minute
    `REFRESH_MS` interval; keeps the last good schedule when a refresh
    fails, cancelled flag on unmount (same pattern as `useBroadcast`)
    (`frontend/src/hooks/useTodaySchedule.ts`).
- Test infra: aliased `globalThis.jest = vi` in the Vitest setup so
  @testing-library's `waitFor` can advance Vitest's fake timers (`waitFor`
  otherwise hangs forever with fake timers, since RTL gates its timer
  advance on a global `jest`) (`frontend/src/test/setup.ts`).
- Files touched: `frontend/src/types.ts`, `frontend/src/api/client.ts`,
  `frontend/src/hooks/useTodaySchedule.ts`,
  `frontend/src/hooks/useTodaySchedule.dom.test.ts`,
  `frontend/src/test/setup.ts`, `docs/changelog.md` (this entry).
- **Container restart required (frontend changed):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm run test` green — 112 passed, including 3 new
  `useTodaySchedule` hook tests; `npm run typecheck` clean.

## 2026-10-09 — Public `GET /api/schedule/today` endpoint

- Added a public, read-only schedule listing for the listener homepage deck:
  today's slots (weekday filter from `GENRE_TZ`, Asia/Manila) sorted by start
  time, plus `current_id` — the latest slot that already started today, or
  `null` before the first start (unchanged behavior: an overnight slot from
  yesterday still governs `/api/schedule/now` but is not part of today's
  list).
  - New response models `SlotTodayOut` / `ScheduleTodayOut`
    (`backend/app/schemas.py`).
  - New route `schedule_today` appended after `/now`
    (`backend/app/routers/schedule.py`).
  - Tests: fixture client override pattern from `test_admin.py`; endpoint
    time is monkeypatched to a frozen Monday 09:30 / 04:59 Manila so the
    suite is deterministic any day it runs
    (`backend/tests/test_schedule_today.py`, 4 tests).
- Files touched:
  - `backend/app/schemas.py`, `backend/app/routers/schedule.py`,
    `backend/tests/test_schedule_today.py` (commit `d4f50f7`)
  - `docs/changelog.md` (this entry)
- **Container restart required (backend changed):**
  `docker compose up -d --build backend`
- Verification: `python -m pytest tests/test_schedule_today.py -q` 4 passed;
  full suite `python -m pytest -q` 209 passed.

## 2026-10-09 — Renamed admin routes to `/studio`

- Renamed the admin surface away from the common `/admin` path to reduce
  scanner/brute-force noise (obscurity only; auth still does the real work).
  - UI route: `/admin` → `/studio` (`frontend/src/App.tsx`).
  - API prefix: `/api/admin/*` → `/api/studio/*`
    (`backend/app/routers/admin.py`). Router module, `require_admin`
    dependency, auth subject and config field names are unchanged.
  - `robots.txt` `Disallow` updated to `/studio` (`frontend/vite.config.ts`).
- Files touched:
  - `frontend/src/App.tsx`, `frontend/src/api/client.ts`,
    `frontend/src/api/client.test.ts`, `frontend/vite.config.ts`
  - `backend/app/routers/admin.py`, `backend/tests/test_admin.py`,
    `backend/tests/test_ws.py`
  - `README.md` (docs), `docs/changelog.md` (docs)
- **Container restart required (frontend + backend changed):**
  `docker compose up -d --build backend frontend`, then hard-refresh the
  browser (Ctrl+Shift+R).
- Verification: `pytest` 205 passed; `npm test` 109 passed;
  `npm run typecheck` clean.

## 2026-10-08 — Favicon and logo set

- Added a hand-authored vintage-radio logo in the site palette, at two detail
  levels: a simplified `favicon.svg` (plus 16/32/48px PNG fallbacks and a
  180px apple-touch icon) and a detailed `logo.svg`/`logo-512.png` for
  standalone reuse. PNGs are generated from the SVG sources by
  `npm run render:icons` (`frontend/scripts/render-icons.mjs`,
  `@resvg/resvg-js` devDependency).
- `index.html` now links the SVG + PNG favicons and apple-touch icon; the
  `seo` build plugin injects absolute `og:image`/`twitter:image` tags and a
  JSON-LD `logo` property pointing at `<VITE_SITE_URL>/logo-512.png`.
- Files touched:
  - `frontend/public/favicon.svg`, `frontend/public/logo.svg` (new)
  - `frontend/public/favicon-16.png`, `-32.png`, `-48.png`,
    `apple-touch-icon.png`, `logo-512.png` (new, generated)
  - `frontend/scripts/render-icons.mjs` (new)
  - `frontend/package.json`, `frontend/package-lock.json`
  - `frontend/index.html`
  - `frontend/vite.config.ts`
  - `docs/superpowers/specs/2026-10-08-favicon-logo-design.md` (docs)
  - `docs/changelog.md` (docs)
- **Container restart required (frontend changed):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm run typecheck` and `npm run build` clean; rendered PNG
  dimensions confirmed (16/32/48, 180, 512); icon links and og:image tags
  present in `dist/index.html`.

## 2026-10-08 — Icon-only mute/unmute button

- Replaced the text mute control (`UNMUTE`/`MUTE`) with a compact 44x44px
  circular icon button so it no longer overlaps the volume slider on mobile.
  The inline SVG icon reflects state (slashed speaker while muted, waves
  while audible); `aria-label`/`title` reflect the action ("Unmute"/"Mute").
  New `.mute-btn` styles in `vintage.css`; `min-width: 44px` overrides the
  mobile `min-width: 88px` on `.controls button`.
- Files touched:
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/pages/RadioPage.dom.test.tsx`
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (docs)
- **Container restart required (frontend source changed):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification: `npm run test` all passed; `npm run typecheck` clean.

## 2026-10-08 — Basic SEO: meta/Open Graph, robots.txt, sitemap.xml, JSON-LD

- Added discoverability metadata to the frontend. `index.html` now carries a
  descriptive `<title>`, `<meta name="description">`, `<meta name="robots">`,
  and Open Graph / Twitter card tags (title, description, type, site name).
- Added `frontend/vite.config.ts` `seo` plugin: at build time it injects
  `<link rel="canonical">`, `<meta property="og:url">`, and a `RadioStation`
  JSON-LD block into `dist/index.html`, and emits `robots.txt` (allows `/`,
  disallows `/admin`, points at the sitemap) and `sitemap.xml` (single homepage
  URL). All URLs derive from `VITE_SITE_URL`, defaulting to `http://localhost`.
- Wired the site URL through the build: `frontend/Dockerfile` takes
  `ARG VITE_SITE_URL` (default `http://localhost`) and `docker-compose.yml`
  passes `VITE_SITE_URL: https://${DOMAIN}` for the `frontend` build, so
  production canonical/sitemap URLs use the real domain.
- Files touched:
  - `frontend/index.html`
  - `frontend/vite.config.ts`
  - `frontend/Dockerfile`
  - `docker-compose.yml`
  - `docs/changelog.md` (docs)
- **Container restart required (frontend source + build args changed):**
  `docker compose up -d --build frontend`, then hard-refresh the browser
  (Ctrl+Shift+R).
- Verification:
  - `npm run typecheck` clean; `npm test` 109 passed.
  - `VITE_SITE_URL=https://radio.example.com npm run build` emits
    `dist/robots.txt` and `dist/sitemap.xml` and injects
    `<link rel="canonical" href="https://radio.example.com/">`,
    `og:url`, and the `RadioStation` JSON-LD.
  - Build without the env var falls back to `http://localhost` (no literal
    placeholder left in the output).

## 2026-10-08 — Harden containers and cap request size

- Added a shared `x-hardening` anchor applied to every service:
  `security_opt: [no-new-privileges:true]` and `pids_limit: 256`. This prevents
  privilege escalation via setuid binaries and bounds the process count per
  container.
- Added per-service resource limits so a runaway process or connection flood
  cannot exhaust the host: `caddy` 256m / 0.5 CPU, `backend` 512m / 1.0 CPU,
  `frontend` 256m / 0.5 CPU.
- Added a `request_body { max_size 10MB }` directive to the `Caddyfile` to bound
  request bodies at the edge.
- Files touched:
  - `docker-compose.yml`
  - `Caddyfile`
  - `docs/changelog.md` (docs)
- **Container restart required (compose + proxy config changed):**
  `docker compose up -d --build` (recreates all services with the new options).
- Verification:
  - `docker compose config` parses without error.
  - After `up -d`, `docker compose ps` shows all services healthy and
    `docker inspect` reports the new `HostConfig` limits
    (`Memory`, `NanoCpus`, `PidsLimit`, `SecurityOpt`).
  - `curl -sS https://<domain>/api/health` still returns `{"status":"ok"}`.

## 2026-10-08 — Publish Caddy on standard ports 80/443 for a public domain

- Changed the `caddy` service port mapping from `8010:443` to `80:80` and
  `443:443` so automatic HTTPS (Let's Encrypt HTTP-01 / TLS-ALPN challenges)
  works for a real domain. Previously only container `443` was exposed on host
  `8010`, which no public ACME challenge could reach.
- Files touched:
  - `docker-compose.yml`
  - `docs/changelog.md` (docs)
- **Container restart required (caddy + proxy ports changed):**
  `docker compose up -d --build caddy` (recreates the container with the new
  port bindings; DNS must point at the host and ports 80/443 must be open).
- Verification:
  - No code/tests changed; config-only. Confirm with `docker compose ps` that
    `caddy` publishes `0.0.0.0:80->80/tcp` and `0.0.0.0:443->443/tcp`, then load
    `https://<domain>` and check the certificate is publicly trusted.

## 2026-10-08 — Admin Stop control takes the station off air

- Added a **Stop** button to the admin Now Playing transport. Pressing it takes
  the station off air for everyone: `/api/now` reports `source: "none"` and the
  public homepage shows the offline screen, until an admin resumes.
- Backend: new `broadcast.stop()` stores an empty *manual* `BroadcastState`
  (`genre_id=None, track_ids=[], manual=True`). Because `advance()` routes
  manual states to `_advance_manual()`, which returns immediately with no
  tracks, the schedule/default is not re-resolved while stopped — so it stays
  off air across requests and restarts. `POST /api/admin/playback/stop`
  (admin-only) calls it and pushes the new state to radio WebSocket clients.
  Play / Next / Prev build a manual state with tracks and Auto re-inits from the
  schedule, so all existing resume paths still work.
- Frontend: `api.playbackStop()`; Stop button enabled only while a track is on
  air; Auto is now enabled when the source is `manual` **or** `none`, so it
  resumes the schedule after a stop (still disabled while `schedule`/`default`).
- No DB migration (state is stored in the existing `broadcast_state` Setting).
- Files touched:
  - `backend/app/broadcast.py`, `backend/app/routers/admin.py`
  - `backend/tests/test_live_control.py`, `backend/tests/test_admin.py` (tests)
  - `frontend/src/api/client.ts`
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx` (tests)
  - `docs/changelog.md` (docs)
- **Container restart required (both changed):**
  `docker compose up -d --build backend frontend`, then hard-refresh the browser.
- Verification:
  - `python -m pytest` 205 passed (new: stop goes off air and stays, stop then
    auto resumes, stop then play resumes, stop endpoint off-air/auto, stop
    requires auth).
  - `npm test` 109 passed (new: Stop calls the API and notifies; Stop disabled
    when off air; Auto enabled after a stop).
  - `npm run typecheck` clean; `npm run build` succeeds.

## 2026-10-08 — Homepage offline screen when nobody is broadcasting

- When the backend reports `source: "none"` (nobody playing / no scheduled
  track), the homepage now shows a dedicated "Radio offline" screen with an
  unlit power LED and a dimmed cabinet, instead of the empty now-playing panel
  plus MUTE/volume controls.
- `RadioPage.tsx` derives `offline = state != null && (state.source === "none"
  || !state.track)`; while offline it renders the new `OfflineNotice` and hides
  the now-playing block, VU meter, genre row, and controls. The header and the
  hidden player stay mounted, so playback resumes automatically when a track
  becomes available. Initial load (`state == null`) is unchanged.
- Files touched:
  - `frontend/src/pages/RadioPage.tsx`
  - `frontend/src/components/OfflineNotice.tsx` (new)
  - `frontend/src/styles/vintage.css`
  - `frontend/src/pages/RadioPage.dom.test.tsx` (test)
  - `docs/changelog.md` (docs)
- **Container restart required:** `docker compose up -d --build frontend`, then
  hard-refresh the browser (Ctrl+Shift+R).
- Verification:
  - `npm test` 106 passed (off-air RadioPage test now asserts the offline
    screen renders and MUTE/volume controls are absent).
  - `npm run typecheck` clean.
  - `npm run build` succeeds.

## 2026-10-08 — Fix blank homepage: guard YT player calls until ready

- Fixed `TypeError: player.getCurrentTime/getPlayerState is not a function`
  thrown while the YouTube player was still initializing. The IFrame API does
  not attach `getCurrentTime`/`getPlayerState` in the constructor — they appear
  only once the player is ready. The drift-sync effect and the 1s progress
  interval called them unconditionally; the throw inside a React passive effect
  unmounted the tree, leaving the homepage blank (and spamming the interval).
- Added an `isPlayerReady` runtime guard and applied it before every player
  method call (`useYouTubePlayer.ts`): the broadcast-sync effect, the volume
  effect, and the interval now no-op until the API methods exist. The interval
  also only reads progress when a track is present.
- Hardened cleanup: `playerRef.current` is cleared before `player.destroy()`,
  which is wrapped in try/catch, so a throwing destroy can no longer leave a
  dangling ref or escape a React effect.
- Files touched:
  - `frontend/src/hooks/useYouTubePlayer.ts`
  - `frontend/src/hooks/useYouTubePlayer.dom.test.ts` (new regression test)
  - `docs/changelog.md` (docs)
- **Container restart required:** `docker compose up -d --build frontend`, then
  hard-refresh the browser (Ctrl+Shift+R).
- Verification:
  - `npm test` 106 passed (1 new: "does not call player methods before the
    player is ready", which reproduces `getPlayerState is not a function`
    before the fix).
  - `npm run typecheck` clean.

## 2026-10-07 — Security hardening: revocable sessions, real client IP, WS caps, CSP

- Follow-up to the earlier high-severity fixes, covering the medium findings.
- **Revocable sessions:** session JWTs now carry `iat` and a unique `jti`
  (`app/auth.py`). `POST /api/admin/logout` records the token's `jti` in a new
  `revoked_session` table, and `require_admin` rejects any token whose `jti` is
  revoked — so a leaked token can no longer be replayed after logout even
  though it has not expired. Expired revocation rows are pruned on each logout.
  Added model `RevokedSession` and Alembic migration `e5f6a7b8c9d0`.
- **Real client IP for rate limiting:** uvicorn is started with
  `--proxy-headers --forwarded-allow-ips="10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"`
  (`backend/entrypoint.sh`). Trusting the Docker private ranges (not `"*"`)
  makes uvicorn pick the *last untrusted* `X-Forwarded-For` entry, so a
  spoofed client header cannot evade the login lockout and cannot lock the real
  admin out.
- **WebSocket caps:** `/api/ws/listeners` and `/api/ws/radio` now close new
  connections with code 1013 once `MAX_LISTENERS` (200) or `MAX_RADIO_CLIENTS`
  (500) is reached, preventing unbounded-connection memory DoS.
- **Security headers:** `Caddyfile` now adds `Content-Security-Policy` (scoped
  to self plus the YouTube IFrame API, Google Fonts and thumbnail hosts),
  `Permissions-Policy`, and extends HSTS with `includeSubDomains`; the `Server`
  header is stripped. `X-Forwarded-For` is left to Caddy's default, which was
  verified to pass only the real client IP.
- Files touched:
  - `backend/app/auth.py`, `backend/app/models.py`,
    `backend/app/routers/admin.py`, `backend/app/routers/ws.py`,
    `backend/entrypoint.sh`
  - `backend/alembic/versions/e5f6a7b8c9d0_add_revoked_session.py` (new)
  - `backend/tests/test_auth.py`, `test_admin.py`, `test_ws.py` (tests)
  - `Caddyfile`
  - `docs/changelog.md` (docs)
- **Container restart required:**
  `docker compose up -d --build backend` and
  `docker compose up -d --force-recreate caddy` (Caddyfile is bind-mounted, so
  it needs a recreate to reload). Frontend untouched.
- Verification:
  - `python -m pytest` 201 passed (5 new: unique `jti`, wrong-key decode,
    server-side logout revocation, listener/radio connection caps).
  - `alembic upgrade head` applied cleanly to a fresh SQLite DB (creates
    `revokedsession` + index).
  - `caddy validate` → "Valid configuration".
  - Live smoke test via Caddy: `login` 200, `session` 200, `logout` 200;
    response carries CSP/Permissions-Policy/HSTS headers; a spoofed
    `X-Forwarded-For: 9.9.9.9` is ignored (backend logs the real client IP).

## 2026-10-07 — Security hardening: loopback ports, login lockout, rotated secrets

- Fixed three high-severity security findings:
  1. The `backend` (`8011:8000`) and `frontend` (`8012:80`) host port mappings
     were bound to all interfaces, exposing the API over plain HTTP and
     bypassing Caddy's TLS and security headers. Both are now bound to
     loopback (`127.0.0.1:8011:8000`, `127.0.0.1:8012:80`); only Caddy
     (`8010:443`) remains publicly reachable.
  2. `POST /api/admin/login` had no brute-force protection. Added an in-memory
     per-client lockout (`app/ratelimit.py`): 5 failed attempts within 15
     minutes locks that client out (HTTP 429) until the window expires; a
     successful login clears the counter. The check runs before password
     verification, so a locked-out client cannot retry with the correct
     password.
  3. The `SECRET_KEY` (JWT/HMAC signing) and `ADMIN_PASSWORD` in
     `backend/.env` were weak, human-readable passphrases. Both were replaced
     with 32-byte and 18-byte cryptographically random values. The
     `YT_API_KEY` still needs to be rotated manually in the Google Cloud
     Console.
- Files touched:
  - `docker-compose.yml`
  - `backend/app/ratelimit.py` (new), `backend/app/routers/admin.py`
  - `backend/tests/conftest.py`, `backend/tests/test_admin.py` (tests)
  - `backend/.env` (untracked; secrets rotated)
  - `docs/changelog.md` (docs)
- **Container restart required:**
  `docker compose up -d --build backend frontend` (backend rebuild for the
  lockout code, frontend recreate for the new port binding).
- Verification: `python -m pytest` 196 passed (up from 194; two new login
  lockout tests). Frontend untouched.

## 2026-10-07 — Reorder admin schedule panel

- The admin Schedule panel now shows the "Add schedule slot" form above the
  list of existing schedule slots, matching the order requested.
- Files touched: `frontend/src/components/admin/SchedulePanel.tsx`.
- Docker: frontend-only change, rebuild `frontend`:
  `docker compose up -d --build frontend`.
- Verification: `npm run typecheck` and `npm run test` (105 tests) pass.

## 2026-10-07 — Start-only schedule slots

- Schedule slots are now a genre plus a start time (and days of the week); the
  per-slot end time is gone. At any moment the active genre is the one whose
  most recent scheduled start has passed, so a genre plays until the next
  scheduled start, wrapping across midnight and across the week. The default
  genre is used only when the schedule is empty or a scheduled genre has no
  cached tracks.
- Backend: rewrote `app/scheduler.py` to the stateless "most recent start wins"
  resolver (removing the old `matches()` overnight logic), wired
  `app/broadcast.py` to it, and dropped `end_time` from `ScheduleSlot` (model,
  Alembic migration `d4e5f6a7b8c9`, and the admin `SlotIn`/`SlotOut`/
  `SlotUpdate` schemas). Creating or editing a slot whose start collides with
  another slot on a shared day now returns HTTP 409; `start_time` is normalized
  to `HH:MM`, `days_of_week` must be non-empty, and update ignores explicit
  nulls.
- Frontend: removed the End field from the admin Schedule form, updated the
  `ScheduleSlot` type and API client, and the slot list now reads `from 16:07`.
- Files touched:
  - `backend/app/scheduler.py`, `backend/app/broadcast.py`,
    `backend/app/models.py`, `backend/app/schemas.py`,
    `backend/app/routers/admin.py`
  - `backend/alembic/versions/d4e5f6a7b8c9_drop_schedule_end_time.py`
  - `backend/tests/test_scheduler.py`, `test_admin.py`, `test_models.py`,
    `test_now.py`, `test_genres.py`, `test_migration_station_to_genre.py`,
    `conftest.py` (tests)
  - `frontend/src/types.ts`, `frontend/src/api/client.ts`,
    `frontend/src/components/admin/SchedulePanel.tsx`,
    `frontend/src/styles/vintage.css`
  - `frontend/src/pages/AdminPage.dom.test.tsx` (tests)
  - `docs/superpowers/specs/2026-10-07-schedule-start-time-only-design.md`,
    `docs/superpowers/plans/2026-10-07-schedule-start-time-only.md` (docs)
  - `docs/changelog.md` (docs)
- **Container restart required:
  `docker compose up -d --build backend frontend`**
- Verification: `python -m pytest` 194 passed; `npm test` 105 passed;
  `npm run typecheck` pass.

## 2026-10-07 — Schedule slot editor UI overhaul

- The inline "edit slot" form used to render inside a list row styled as a
  single horizontal flex line, cramming the genre select, day pills, time
  inputs, and Save/Cancel buttons into one squished row; the Add form's button
  stretched awkwardly as a grid column, and times used plain text inputs.
- The editor is now a distinct stacked card (`li.slot-editing`): "Editing"
  badge with the slot's genre name on top, then genre select, day pills, a
  side-by-side Start/End pair, and a right-aligned Save/Cancel actions row,
  with an amber border highlight while editing. The Add form mirrors the same
  layout and shares the actions row. Start/End use `type="time"` inputs,
  matching the backend's `HH:MM` format and giving native time pickers on
  mobile. Day summaries now collapse to "Every day" / "Weekdays" /
  "Weekends". Mobile: actions become full-width buttons (extended the ≤600px
  media query to the new class).
- Files touched:
  - `frontend/src/components/admin/SchedulePanel.tsx`
  - `frontend/src/styles/vintage.css`
  - `docs/superpowers/specs/2026-10-07-schedule-slot-editor-ui-design.md` (docs)
  - `docs/changelog.md` (docs)
- **Container restart required: `docker compose up -d --build frontend`**
- Verification: `npm test` 104/104 pass; `npm run typecheck` pass (no lint
  script configured).

## 2026-10-07 — Schedule slot list + full CRUD in admin

- The admin Schedule tab previously only offered an "Add slot" form with no way
  to see, edit, or delete existing slots. It now lists all schedule slots
  (genre, days, time range) and supports inline editing and confirmed deletion.
- Backend: added `GET /api/admin/slots` (ordered by id, denormalized
  `genre_name`), `PUT /api/admin/slots/{id}` (partial update, validates genre
  and times), and `DELETE /api/admin/slots/{id}`; `POST /api/admin/slots` now
  returns a `SlotOut`. New `SlotOut`/`SlotUpdate` schemas. No migration needed
  (the `scheduleslot` table already exists).
- Frontend: added `ScheduleSlot` type, `listSlots`/`updateSlot`/`deleteSlot`
  client methods, and rewrote `SchedulePanel.tsx` to load and render the list
  with Edit/Delete (`ConfirmDialog`), reusing the genre/playlist CRUD patterns.
- Files touched:
  - `backend/app/schemas.py`, `backend/app/routers/admin.py`
  - `backend/tests/test_admin.py` (tests)
  - `frontend/src/types.ts`, `frontend/src/api/client.ts`,
    `frontend/src/components/admin/SchedulePanel.tsx`
  - `frontend/src/pages/AdminPage.dom.test.tsx` (tests)
  - `docs/changelog.md` (docs)
- **Container restart required: `docker compose up -d --build backend frontend`**
- Verification: `python -m pytest -q` 185/185 pass; `npm run typecheck` pass;
  `npm test` 104/104 pass.

## 2026-10-07 — Instant manual playback on the radio page

- Starting a track from the admin Now Playing panel (Play / Next / Prev / Auto /
  queue reorder) now reaches already-connected listeners over a new
  `/api/ws/radio` WebSocket, so the radio switches immediately instead of
  waiting up to 5s for the next poll. A manually started track begins at 0:00
  for connected listeners. The 5s poll remains as a fallback, and a pushed
  frame can no longer be overwritten by a stale in-flight poll. New visitors
  still join at the live offset.
- Backend: extracted `build_now(session, ts)` from `/api/now` (`now.py`), added
  the `/api/ws/radio` endpoint plus a best-effort `notify_radio(payload)` push
  helper (`ws.py`), and wired every playback mutation (`play`, `next`, `prev`,
  `auto`, `PUT /genres/{id}/order`) to push the new snapshot (`admin.py`).
- Frontend: `useBroadcast` subscribes to `/api/ws/radio` (reconnect/backoff) and
  applies pushed frames instantly while keeping the 5s poll.
- Files touched:
  - `backend/app/routers/now.py`, `backend/app/routers/ws.py`,
    `backend/app/routers/admin.py`
  - `backend/tests/test_now.py`, `backend/tests/test_ws.py` (tests)
  - `frontend/src/hooks/useBroadcast.ts`, `frontend/src/test/setup.ts`
  - `frontend/src/hooks/useBroadcast.dom.test.ts` (tests)
  - `docs/changelog.md`,
    `docs/superpowers/specs/2026-10-07-instant-manual-play-design.md` (docs)
- **Container restart required: `docker compose up -d --build backend frontend`**
- Verification: `python -m pytest -q` 172/172 pass; `npm run typecheck` pass;
  `npm test` 101/101 pass.

## 2026-10-07 — Strip YouTube " - Topic" suffix from artist names

- Auto-generated YouTube music channels are named `<Artist> - Topic`, so the
  cached `artist` displayed "Chiqui Pineda - Topic" for every track from such a
  channel. `fetch_playlist_items` now strips a trailing ` - Topic` suffix
  (case-insensitive, with optional surrounding whitespace) from the video
  owner channel title via a new `_clean_artist` helper.
- Existing cached tracks were fixed by re-syncing all playlists in-container:
  `docker compose exec -T backend python -c '... sync_playlist ...'`
  (112/120/184 tracks). Verified 0 remaining `- Topic` artists.
- Files touched:
  - `backend/app/youtube.py`
  - `backend/tests/test_youtube.py` (tests)
  - `docs/changelog.md` (docs)
- **Container restart required: `docker compose up -d --build backend`**
- Verification: `python -m pytest tests/test_youtube.py -q` 34/34 pass.

## 2026-10-07 — Mobile queue scrolls the current row into view on load

- The admin Now Playing queue auto-scrolls the currently playing row to the
  top when the panel loads ("On air" row). On mobile (≤600px) this previously
  did nothing because the queue list is not the scroll container there (the
  whole page scrolls). The panel now calls `scrollIntoView` on the current row
  on mobile, once per page load; desktop behavior is unchanged.
- Files touched:
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/test/setup.ts` (jsdom `scrollIntoView` polyfill)
  - `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx` (tests)
  - `docs/changelog.md` (docs)
- **Container restart required: `docker compose up -d --build frontend`**
  (performed; new bundle `index-rCD1SwfZ.js` served via nginx :8012 and
  Caddy :8010).
- Verification: `npm run typecheck` (pass), `npm test` 94/94 pass.

## 2026-10-07 — Mobile queue rows swap "On air" text badge for a red dot

- In the admin Now Playing queue, mobile view (≤600px) now renders only a red
  glowing dot (no text) on the current row; the "On air" text badge no longer
  exists in the DOM on mobile. Desktop keeps the text badge. Implemented with
  a new `useMediaQuery` hook instead of CSS-only hiding.
- Files touched:
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/hooks/useMediaQuery.ts` (new)
  - `frontend/src/hooks/useMediaQuery.dom.test.ts` (tests)
  - `frontend/src/test/setup.ts` (jsdom `matchMedia` stub)
  - `frontend/src/styles/vintage.css`
  - `docs/changelog.md` (docs)
- **Container restart required: `docker compose up -d --build frontend`**
  (performed; new bundles `index-CYCP75vN.js` / `index-D-kck6VN.css` served
  via nginx :8012 and Caddy :8010).
- Verification: `npm run typecheck` (pass), `npm test` 92/92 pass.

## 2026-10-07 — Now Playing genre select follows the live genre on refresh

- The genre `<select>` in the admin Now Playing panel now defaults to the
  currently playing genre instead of the first genre by sort order. It keeps
  tracking the live genre until the operator explicitly picks one.
- Files touched:
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx` (tests)
  - `docs/changelog.md` (docs)
- **Container restart required: `docker compose up -d --build frontend`**
  (performed; new bundle `index-9uDmNxEK.js` served via nginx :8012).
- Verification: `npx vitest run src/components/admin/NowPlayingPanel.dom.test.tsx`
  16/16 pass, `npx tsc --noEmit` pass.

## 2026-10-07 — Replace `window.confirm` prompts with styled confirmation modal

- Confirmation dialogs (delete genre, remove playlist, interrupt playback)
  are now an in-app themed modal instead of native browser `alert()`-style
  prompts.
- Files touched:
  - `frontend/src/components/ConfirmDialog.tsx` (new)
  - `frontend/src/components/admin/GenresPanel.tsx`
  - `frontend/src/components/admin/PlaylistsPanel.tsx`
  - `frontend/src/components/admin/NowPlayingPanel.tsx`
  - `frontend/src/styles/vintage.css`
  - `frontend/src/components/admin/NowPlayingPanel.dom.test.tsx` (tests)
  - `frontend/src/pages/AdminPage.dom.test.tsx` (tests)
  - `AGENTS.md`, `docs/changelog.md` (docs)
- **Container restart required: `docker compose up -d --build frontend`**
  (performed; new bundle `index-Wi_pVHHS.js` served via Caddy :8010 and
  nginx :8012).
- Verification: `npm run typecheck` (pass), `npm test` 89/89 pass,
  `npm run build` pass.

