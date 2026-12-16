import os
import sqlite3
import subprocess
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _alembic(db_url: str, *args: str) -> None:
    env = dict(os.environ)
    env["DATABASE_URL"] = db_url
    subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=str(BACKEND_DIR),
        env=env,
        check=True,
        capture_output=True,
    )


def test_track_lyrics_migration_adds_nullable_column(tmp_path):
    db_path = tmp_path / "track-lyrics.db"
    db_url = f"sqlite:///{db_path}"
    _alembic(db_url, "upgrade", "e8f9a0b1c2d3")

    con = sqlite3.connect(db_path)
    con.execute(
        "INSERT INTO trackdetail (youtube_video_id) VALUES ('vid1')"
    )
    con.commit()
    con.close()

    _alembic(db_url, "upgrade", "head")

    con = sqlite3.connect(db_path)
    columns = {
        row[1]: row for row in con.execute("PRAGMA table_info(trackdetail)")
    }
    assert "lyrics" in columns
    assert columns["lyrics"][3] == 0  # nullable
    assert "lyrics_at" in columns
    assert columns["lyrics_at"][3] == 0
    assert "lyrics_error" in columns
    assert columns["lyrics_error"][3] == 0
    assert con.execute(
        "SELECT lyrics, lyrics_at, lyrics_error FROM trackdetail "
        "WHERE youtube_video_id = 'vid1'"
    ).fetchone() == (None, None, None)
    con.close()
