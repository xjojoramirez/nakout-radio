"""track lyrics lookup markers

Revision ID: a0b1c2d3e4f5
Revises: f9a0b1c2d3e4
Create Date: 2026-12-16 00:00:01.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
import sqlmodel

from alembic import op

revision: str = "a0b1c2d3e4f5"
down_revision: Union[str, None] = "f9a0b1c2d3e4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "trackdetail",
        sa.Column("lyrics_at", sa.DateTime(), nullable=True),
    )
    op.add_column(
        "trackdetail",
        sa.Column(
            "lyrics_error", sqlmodel.sql.sqltypes.AutoString(), nullable=True
        ),
    )


def downgrade() -> None:
    with op.batch_alter_table("trackdetail") as batch_op:
        batch_op.drop_column("lyrics_error")
        batch_op.drop_column("lyrics_at")
