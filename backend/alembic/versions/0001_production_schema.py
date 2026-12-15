"""Production schema baseline and vault/guardrail/sync_jobs columns."""
from alembic import op
import sqlalchemy as sa

revision = "0001_production_schema"
down_revision = None
branch_labels = None
depends_on = None


def _column_exists(table_name: str, col_name: str) -> bool:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if table_name not in insp.get_table_names():
        return False
    return any(col["name"] == col_name for col in insp.get_columns(table_name))


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "routers" in tables:
        if not _column_exists("routers", "auth_method"):
            op.add_column("routers", sa.Column("auth_method", sa.String(16), nullable=False, server_default="env"))
        if not _column_exists("routers", "encrypted_secret"):
            op.add_column("routers", sa.Column("encrypted_secret", sa.Text(), nullable=True))
        if not _column_exists("routers", "encrypted_ssh_key"):
            op.add_column("routers", sa.Column("encrypted_ssh_key", sa.Text(), nullable=True))
        if not _column_exists("routers", "secret_updated_at"):
            op.add_column("routers", sa.Column("secret_updated_at", sa.DateTime(timezone=True), nullable=True))

    if "ospf_cost_changes" in tables:
        for col_name, col_type in [
            ("pre_util_in_pct", sa.Float()),
            ("pre_util_out_pct", sa.Float()),
            ("post_util_in_pct", sa.Float()),
            ("post_util_out_pct", sa.Float()),
            ("post_util_captured_at", sa.DateTime(timezone=True)),
            ("pre_check_summary", sa.Text()),
            ("guardrail_warnings", sa.Text()),
        ]:
            if not _column_exists("ospf_cost_changes", col_name):
                op.add_column("ospf_cost_changes", sa.Column(col_name, col_type, nullable=True))

    if "sync_jobs" not in tables:
        op.create_table(
            "sync_jobs",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("job_type", sa.String(32), nullable=False, server_default="manual_sync"),
            sa.Column("status", sa.String(24), nullable=False, server_default="queued"),
            sa.Column("total_routers", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("completed_routers", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("current_router", sa.String(128), nullable=True),
            sa.Column("error_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("summary_json", sa.Text(), nullable=True),
            sa.Column("triggered_by", sa.String(64), nullable=False, server_default="operator"),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        )


def downgrade() -> None:
    op.drop_table("sync_jobs")
