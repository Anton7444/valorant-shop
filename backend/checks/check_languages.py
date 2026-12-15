from check_wishlist import w, app, NS, asyncio, httpx, patch, AsyncMock
from app import wishlist_render as r
import time

skin = "b9ee2457-481c-6776-3f5b-0ca8e8f90c89"
buddy = "f2f07eae-4518-15eb-546b-018961e0dd60"


async def run():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        url = "/api/account/language"
        assert (await c.put(url, json=dict(language="en-US"))).status_code == 401
        for user, lang in [("one", "zh-TW"), ("two", "zh-CN"), ("three", None)]:
            w.accounts.upsert(user, user + "@example.org", "")
            c.headers["Authorization"] = "Bearer " + w.accounts.new_device(user)
            assert (await c.put(url, json=dict(language="fr"))).status_code == 422
            if lang:
                assert (await c.put(url, json=dict(language=lang))).json()["language"] == lang
                c.headers["Authorization"] = "Bearer " + w.accounts.new_device(user)
                assert (await c.put(url, json=dict(language="en-US", initialize=True))).json()[
                    "language"
                ] == lang
            await c.put("/api/account/wishlist", json=dict(ids=[skin, buddy], enabled=True))
            w.accounts.set_riot(user, {"puuid": user})

        def offer(uid, cat, kind, name, price):
            return AsyncMock(
                return_value=NS(
                    seconds_remaining=4600,
                    offers=[
                        NS(
                            uuid=uid,
                            name=name,
                            item_type=kind,
                            cost=price,
                            display_icon=f"https://media.valorant-api.com/{cat}/{uid}/displayicon.png",
                        )
                    ],
                )
            )

        w.storefront.get_daily_store = offer(skin, "weaponskins", "skin", "Prime Vandal", 1775)
        w.storefront.get_accessory_store = offer(buddy, "buddies", "buddy", "Task Force 809", 4500)
        for user, lang in [("one", "zh-TW"), ("two", "zh-CN"), ("three", "en-US")]:
            w.account_session.session_for = AsyncMock(
                return_value=NS(puuid=user, access_token="", entitlements_token="", shard="")
            )
            with patch.object(w.mail, "deliver", new_callable=AsyncMock) as send:
                await w.check(user)
                body = send.call_args.args[0]
                assert body["to"] == [user + "@example.org"] and body["subject"] == r.COPY[lang][0]
                for part in ["html", "text"]:
                    for value in [
                        *r.COPY[lang][1:],
                        "1,775 VP",
                        "4,500 KC",
                        "/shop",
                        "/accessories",
                    ]:
                        assert value in body[part], value
                assert body["html"].count("<img ") == 2 and body["html"].count('alt="') == 2
                print(lang, body["text"].splitlines()[3])
        w.accounts.delete_account("one")
        assert w.language_for("google:one") == "en-US"
        assert w.language_for("google:two") == "zh-CN"
        for image in ["", "https://media.valorant-api.com.fake/a.png"]:
            body = await r.render(
                "test@example.org",
                None,
                {skin: (time.time(), "VP", "skin", NS(display_icon=image, name="<Test>", cost=10))},
            )
            assert (
                "<img " not in body["html"]
                and "&lt;Test&gt;" in body["html"]
                and "10 VP" in body["text"]
            )
        print("PASS language isolation, device restore, fallback, escaping, image allowlist")


asyncio.run(run())
