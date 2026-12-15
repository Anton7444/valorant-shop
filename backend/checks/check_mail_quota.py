from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from unittest.mock import patch
from pathlib import Path
import os, sqlite3, subprocess, sys, tempfile
from app import mail_quota as q
from app import wishlist_mail as mail


def attempt(i):
    try:
        q.reserve(1)
        return 1
    except q.StopDelivery:
        return 0


def blocked(fn, error=q.StopDelivery):
    try:
        fn()
    except error:
        return
    raise AssertionError("Expected rejection")


def read():
    with sqlite3.connect(q.DB) as db:
        return db.execute("SELECT period,used FROM ledger").fetchone()


with tempfile.TemporaryDirectory() as tmp:
    q.DB = Path(tmp) / "test.db"
    q.bootstrap()
    os.environ.update(
        OCI_SMTP_HOST="mock.invalid",
        OCI_SMTP_FROM="noreply@example.org",
        OCI_SMTP_PORT="587",
        OCI_SMTP_USERNAME="mock",
        OCI_SMTP_PASSWORD="mock",
    )
    with patch("smtplib.SMTP") as factory:
        smtp = factory.return_value.__enter__.return_value
        smtp.send_message.return_value = {}

        def send(n):
            mail._smtp(dict(to=["test@example.org"] * n, subject="mock", text="mock"), "test")

        q.reserve(2899)
        blocked(lambda: send(2))
        smtp.send_message.assert_not_called()
        send(1)
        blocked(lambda: send(1))
        assert read()[1] == 2900 and smtp.send_message.call_count == 1
        print("2899 + 2 blocked, +1 accepted, 2901 blocked")
        code = """import sys; from app import mail_quota as q
q.DB=q.Path(sys.argv[1])
try: q.reserve(1)
except q.StopDelivery: sys.exit(0)
sys.exit(1)"""
        subprocess.run([sys.executable, "-c", code, str(q.DB)], check=True)
        print("fresh process blocked")
        year = q.clock().year
        q.clock = lambda: datetime(year, 12, 31, 23, 59, 59, tzinfo=timezone.utc)
        blocked(lambda: send(1))
        q.clock = lambda: datetime(year + 1, 1, 1, tzinfo=timezone.utc)
        smtp.send_message.side_effect = [TimeoutError(), {}]
        blocked(lambda: send(2), TimeoutError)
        send(2)
        assert read() == ((year + 1) * 100 + 1, 4)
        print("UTC year rollover + ambiguous retry counted twice")
        q.reserve(2895)
        with ProcessPoolExecutor(max_workers=12) as pool:
            assert sum(pool.map(attempt, range(60))) == 1
        assert read()[1] == 2900
        print("60 concurrent attempts at 2899: exactly 1 success")
        q.DB.unlink()
        blocked(lambda: send(1), sqlite3.Error)
        assert not q.DB.exists()
        q.DB.write_bytes(b"broken database")
        blocked(lambda: send(1), sqlite3.Error)
        assert smtp.send_message.call_count == 3
        print("missing and corrupt ledger fail closed")
