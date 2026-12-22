import asyncio
import os

from cryptography.fernet import Fernet

os.environ.update(ACCOUNT_DB=":memory:", ACCOUNT_KEY=Fernet.generate_key().decode(), ADMIN_EMAILS="owner@example.com")

import httpx
from fastapi import FastAPI
from app.accounts import accounts
from app.routers.account import router

app = FastAPI()
app.include_router(router, prefix="/api")


async def check():
    accounts.upsert("owner", "owner@example.com", "")
    accounts.upsert("other", "other@example.com", "")
    owner = {"Authorization": "Bearer " + accounts.new_device("owner")}
    other = {"Authorization": "Bearer " + accounts.new_device("other")}
    path = "/api/account/admin/redirect-domains"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/redirect-domain")).json() == {"domain": None}
        assert (await client.put(path, json={"domains": ["example.com"]})).status_code == 401
        assert (await client.put(path, headers=other, json={"domains": ["example.com"]})).status_code == 403
        assert (await client.get(path, headers=other)).status_code == 403
        response = await client.put(path, headers=owner, json={"domains": ["Example.com", "example.com", "test.org"]})
        assert response.json() == {"domains": ["example.com", "test.org"]}
        assert (await client.get(path, headers=owner)).json() == response.json()
        assert (await client.get("/api/redirect-domain")).json()["domain"] in response.json()["domains"]
        links = ["https://RB.gy/e28M8", "rb.gy/abc?x=1", "http://example.com:8080/a"]
        saved = await client.put(path, headers=owner, json={"domains": links})
        assert saved.json() == {"domains": ["https://rb.gy/e28M8", "https://rb.gy/abc?x=1", "http://example.com:8080/a"]}
        response = await client.put(path, headers=owner, json={"domains": ["example.com", "test.org"]})
        for bad in ["javascript:alert(1)", "ftp://example.com", "https://a.com@evil.com/", "example.com@evil.com", "https://", "localhost", "https://exa mple.com", "https://evil.com\\@a.com", "example.com:99999"]:
            assert (await client.put(path, headers=owner, json={"domains": [bad]})).status_code == 422
        assert (await client.get(path, headers=owner)).json() == response.json()
        assert (await client.put(path, headers=owner, json={"domains": []})).json() == {"domains": []}
    print("PASS")


asyncio.run(check())
