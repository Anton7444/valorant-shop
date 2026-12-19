# Backend — Valorant Shop Checker API

FastAPI backend that authenticates with Riot's OAuth flow and fetches store data.

## Running Locally

```bash
python -m venv .venv
source .venv/bin/activate    # Linux/macOS
# .venv\Scripts\activate     # Windows

pip install -e .
cp .env.example .env         # fill in ENCRYPTION_KEY
uvicorn app.main:app --reload
```

The server starts at `http://localhost:8000`.

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `ENCRYPTION_KEY` | Yes | Fernet key for session encryption. Generate: `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"` |
| `ALLOWED_ORIGINS` | No | Comma-separated CORS origins. Default: `http://localhost:5173,http://localhost:3000,http://localhost` |
| `ENVIRONMENT` | No | `development` or `production`. Default: `development` |

## API Endpoints

### Auth

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/auth/url` | Returns the Riot OAuth URL for the user to open |
| `POST` | `/api/auth/token` | Accepts the pasted redirect URL, extracts tokens, creates a session |
| `GET` | `/api/auth/session` | Check if the current session is valid |
| `POST` | `/api/auth/logout` | Invalidate the current session |

### Store

All store endpoints require `Authorization: Bearer <session_token>` header.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/store/daily` | Daily rotating skin offers (4 skins) |
| `GET` | `/api/store/bundle` | Currently featured bundles |
| `GET` | `/api/store/nightmarket` | Night Market offers when available |
| `GET` | `/api/store/accessories` | Weekly accessory offers |
| `GET` | `/api/store/wallet` | VP and Radianite Point balance |

Each shop request validates the session. Within a worker, the daily store, Night Market,
accessories and featured bundles share one Riot request per shard and player. The result
expires at the earliest rotation or after five minutes, whichever comes first. Countdown
values decrease on cache hits. Ownership markers can lag purchases by 30 seconds and the
shop wallet by 10 seconds. Inventory and profile requests still fetch fresh balances or
ownership. Each cache holds at most 256 players in memory.

For linked Google accounts, an authorized daily read or an existing opt-in wishlist
check also prepares the current daily offers in server memory. The browser can request
`GET /api/store/daily?preview=true`. After session validation, a response with
`preview: true` can paint the offers before ownership is known. The client then
requests the normal daily endpoint to update the cards in place. Offers expire at
rotation and are scoped to the linked account, player and shard. This adds no
background sign-ins or extra polling and does not extend Riot authorization.

For live measurements, check the `Server-Timing` response header in the browser's
Network panel. The `app` duration is in milliseconds and includes time spent waiting
for Riot. It excludes network time between your browser and the backend.

Run `python checks/check_store_cache.py` and `python checks/check_shop_preload.py`
from `backend/` to check these paths offline.

### Health

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Health check (`{"status": "ok"}`) |

## Docker

```bash
docker build -t valshop-backend .
docker run -d \
  --name valshop-backend \
  -p 8000:8000 \
  --env-file .env \
  --restart unless-stopped \
  valshop-backend
```

## Project Structure

```
app/
├── main.py              # FastAPI app, middleware, lifespan
├── config.py            # Settings via pydantic-settings
├── session_store.py     # Thread-safe in-memory session store (TTL-based)
├── routers/
│   ├── auth.py          # Auth endpoints + rate limiting
│   └── store.py         # Store endpoints + Riot API error handling
├── services/
│   ├── riot_auth.py     # OAuth URL, token extraction, downstream Riot API calls
│   ├── storefront.py    # Storefront/wallet fetching + UUID resolution
│   └── asset_cache.py   # Startup cache from valorant-api.com (skins, tiers, bundles)
└── models/
    ├── auth.py          # SessionData dataclass
    └── store.py         # Pydantic response models
```

## Wishlist and email alerts

The FastAPI application installs the wishlist routes and monitor once. The account database stores favorites, alert preferences, delivery history and language. A signed-in browser initializes an unset language from its local choice, defaulting to English. Later explicit choices sync across devices. Public catalog images and translations come from valorant-api.com.

Mail is disabled by default. Use one monitor process and a private service environment file outside the repository. Set WISHLIST_MAIL_PROVIDER=oci, OCI_SMTP_HOST, OCI_SMTP_PORT=587, OCI_SMTP_FROM, OCI_SMTP_USERNAME and OCI_SMTP_PASSWORD. Use an approved sender and OCI SMTP credentials. Enable WISHLIST_MAIL_ENABLED=1 only after provisioning the ledger.

On a **new** installation only, create /var/lib/valorant-wishlist owned by the service user with mode 0700. From backend, run `python -c 'from app import mail_quota; mail_quota.bootstrap()'` as that user. Keep the SQLite ledger across upgrades. Never bootstrap to replace a missing live ledger. Restore it and reconcile usage before enabling delivery.

The app reserves up to 2,900 recipients per UTC calendar month across attempts, including retries. This does not cover other tenancy usage. The monitor checks linked, opted-in accounts roughly every 15 minutes. The mailer requires STARTTLS and never falls back to another provider.

Run `PYTHONPATH=. python checks/check_languages.py` and `PYTHONPATH=. python checks/check_mail_quota.py` from backend in a development environment. These standalone checks use isolated databases and mock email delivery. The language check may fetch public translations.
