"""One persistent ledger per app. Bootstrap once, never recreate on send."""

import sqlite3
from contextlib import closing
from datetime import datetime, timezone, timedelta
from pathlib import Path

DB = Path("/var/lib/valorant-wishlist/oci.sqlite3")
LIMIT = 2900


class StopDelivery(RuntimeError):
    pass


def clock():
    return datetime.now(timezone.utc)


def month(now):
    return now.year * 100 + now.month


def bootstrap():
    DB.touch(mode=0o600, exist_ok=False)
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute(
            "CREATE TABLE ledger (id INTEGER PRIMARY KEY CHECK(id=1), period INTEGER NOT NULL, used INTEGER NOT NULL CHECK(used BETWEEN 0 AND 2900)) STRICT"
        )
        db.execute("INSERT INTO ledger VALUES (1,?,0)", (month(clock()),))


def reserve(count):
    if type(count) is not int or not 1 <= count <= LIMIT:
        raise StopDelivery("Invalid recipient count")
    with closing(sqlite3.connect(DB.as_uri() + "?mode=rw", uri=True, timeout=5)) as db, db:
        db.execute("PRAGMA synchronous=FULL")
        db.execute("BEGIN IMMEDIATE")
        now = clock()
        period = month(now)
        # Avoid starting an SMTP handoff while the billing month changes.
        if month(now + timedelta(minutes=2)) != period:
            raise StopDelivery("Retry after month boundary")
        row = db.execute("SELECT period,used FROM ledger WHERE id=1").fetchone()
        if not row or row[0] > period or row[0] < 202601 or not 1 <= row[0] % 100 <= 12:
            raise StopDelivery("Ledger unavailable or clock rollback")
        used = row[1] if row[0] == period else 0
        if used + count > LIMIT:
            raise StopDelivery("OCI monthly quota exhausted")
        if (
            db.execute(
                "UPDATE ledger SET period=?,used=? WHERE id=1", (period, used + count)
            ).rowcount
            != 1
        ):
            raise StopDelivery("Reservation failed")
    if month(clock()) != period:
        raise StopDelivery("Month changed during reservation")
