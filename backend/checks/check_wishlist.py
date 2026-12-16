import asyncio, os
from cryptography.fernet import Fernet

os.environ.update(
    ACCOUNT_DB=":memory:",
    ACCOUNT_KEY=Fernet.generate_key().decode(),
    ENCRYPTION_KEY=Fernet.generate_key().decode(),
)
from fastapi import FastAPI
from app import wishlist as w
import httpx
from types import SimpleNamespace as NS

app = FastAPI()
assert w.accounts._db.execute("pragma database_list").fetchone()[2] == ""
w.install(app)


async def test():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        path = "/api/account/wishlist"
        assert (await c.get(path)).status_code == 401
        ids = ["aaaaaaaa-1111-1111-1111-111111111111", "bbbbbbbb-1111-1111-1111-111111111111"]
        sample = {"displayName": "Example", "displayIcon": ""}
        w.assets._skins[ids[0]] = sample
        w.assets._buddies[ids[1]] = sample
        public = await c.get("/api/store/catalog/accessories")
        assert public.status_code == 200
        assert public.json() == [[ids[1], "Buddy", "Example", ""]]
        for sub in ["a", "b"]:
            w.accounts.upsert(sub, sub + "@example.org", "")
            c.headers["Authorization"] = "Bearer " + w.accounts.new_device(sub)
            assert (await c.get(path)).json()["ids"] == []
            assert (await c.put(path, json=dict(ids=ids, enabled=True))).json()["ids"] == ids
        w.accounts.delete_account("b")
        assert w.read("b")["ids"] == [] and w.read("a")["ids"] == ids
        w.assets._buddy_levels_to_buddy["level"] = {"uuid": ids[1]}
        shops = [
            (NS(seconds_remaining=500, offers=[NS(uuid=x, name=x, cost=100)]), unit)
            for x, unit in zip([ids[0], "level"], ["VP", "KC"])
        ]
        hits = w.matches(shops, ids, {}, 1000)
        assert set(hits) == set(ids)
        sent = {k: v[0] for k, v in hits.items()}
        assert not w.matches(shops, ids, sent, 1002)
        assert len(w.matches(shops, ids, sent, 1000000)) == 2
        print("PASS")


asyncio.run(test())
from unittest.mock import AsyncMock, patch


async def delivery():
    ids = w.read("a")["ids"]
    os.environ.update(
        WISHLIST_MAIL_PROVIDER="resend", WISHLIST_MAIL_ENABLED="1", RESEND_API_KEY="mock"
    )
    w.accounts.set_riot("a", {"puuid": "test"})
    s = NS(puuid="test", access_token="", entitlements_token="", shard="")
    w.account_session.session_for = AsyncMock(return_value=s)
    w.storefront.fetch_storefront = AsyncMock(return_value={})

    def shop(uid):
        return AsyncMock(
            return_value=NS(seconds_remaining=600, offers=[NS(uuid=uid, name=uid, cost=100)])
        )

    w.storefront.get_daily_store = shop(ids[0])
    w.storefront.get_accessory_store = shop("level")
    assert not w.mail.ready()


asyncio.run(delivery())


async def smtp_test():
    import smtplib, ssl

    os.environ.update(
        WISHLIST_MAIL_PROVIDER="oci",
        WISHLIST_MAIL_ENABLED="0",
        OCI_SMTP_HOST="smtp.invalid",
        OCI_SMTP_PORT="587",
        OCI_SMTP_FROM="noreply@caiyi.gay",
        OCI_SMTP_USERNAME="mock",
        OCI_SMTP_PASSWORD="",
    )
    with patch.object(smtplib, "SMTP") as factory:
        assert not w.read("a")["ready"]
        os.environ["WISHLIST_MAIL_ENABLED"] = "1"
        assert not w.mail.ready()
        os.environ.update(OCI_SMTP_PASSWORD="mock", WISHLIST_MAIL_ENABLED="0")
        try:
            await w.mail.deliver({}, "test")
        except RuntimeError:
            pass
        factory.assert_not_called()
        os.environ["WISHLIST_MAIL_ENABLED"] = "1"
        assert w.read("a")["ready"]
        smtp = factory.return_value.__enter__.return_value
        smtp.send_message.return_value = {}
        smtp.starttls.side_effect = [smtplib.SMTPNotSupportedError("no TLS"), None]
        w.accounts._db.execute("DELETE FROM wishlist_sent")
        try:
            await w.check("a")
        except smtplib.SMTPNotSupportedError:
            pass
        smtp.login.assert_not_called()
        smtp.send_message.assert_not_called()
        await w.check("a")
        await w.check("a")
        smtp.send_message.assert_called_once()
        ctx = smtp.starttls.call_args.kwargs["context"]
        assert ctx.check_hostname and ctx.verify_mode == ssl.CERT_REQUIRED
        msg = smtp.send_message.call_args.args[0]
        assert (
            msg.get_content_type() == "multipart/alternative"
            and "/accessories" in msg.get_body(("html",)).get_content()
        )
        assert "noreply@caiyi.gay" in msg["From"] and msg["To"] == "a@example.org"
        assert (
            "100 VP" in msg.get_body(("plain",)).get_content()
            and "100 KC" in msg.get_body(("plain",)).get_content()
        )
        print("OCI mock: disabled, incomplete, TLS failure, retry, content and dedup PASS")


import tempfile
from app import mail_quota as q
from pathlib import Path

with tempfile.TemporaryDirectory() as tmp:
    q.DB = Path(tmp) / "test.db"
    q.bootstrap()
    asyncio.run(smtp_test())
