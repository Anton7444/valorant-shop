import asyncio
import hashlib
import logging
from pathlib import Path
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse

from app.config import settings

logger = logging.getLogger(__name__)

router = APIRouter()

ALLOWED_HOSTS = {"media.valorant-api.com", "valorant.dyn.riotcdn.net"}
FORWARD_REQUEST_HEADERS = ("range", "if-range")
FORWARD_RESPONSE_HEADERS = ("content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified")


@router.get("/video")
async def proxy_video(u: str, request: Request):
    """Stream a skin demo video through this server (supports Range, so seeking works)."""
    parsed = urlparse(u)
    if parsed.scheme != "https" or parsed.hostname not in ALLOWED_HOSTS:
        raise HTTPException(status_code=400, detail="Unsupported media URL")

    headers = {k: v for k, v in request.headers.items() if k.lower() in FORWARD_REQUEST_HEADERS}
    client = httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=60.0))
    try:
        upstream = await client.send(client.build_request("GET", u, headers=headers), stream=True)
    except httpx.HTTPError:
        await client.aclose()
        raise HTTPException(status_code=502, detail="Could not fetch the video")

    if upstream.status_code >= 400:
        await upstream.aclose()
        await client.aclose()
        raise HTTPException(status_code=502, detail="Video not available")

    async def body():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    response_headers = {k: v for k, v in upstream.headers.items() if k.lower() in FORWARD_RESPONSE_HEADERS}
    response_headers["Cache-Control"] = "public, max-age=86400"
    response_headers["X-Content-Type-Options"] = "nosniff"
    return StreamingResponse(body(), status_code=upstream.status_code, headers=response_headers)


# --- Resized pictures: valorant-api's bundle art is 1-13 MB per picture, far too much for a grid of cards ---

THUMB_DIR = Path(settings.ACCOUNT_DB).resolve().parent / "thumbs"
_thumb_gate = asyncio.Semaphore(3)
MAX_SOURCE_BYTES = 40 * 1024 * 1024


def _thumb_path(u: str, w: int) -> Path:
    return THUMB_DIR / f"{hashlib.sha256(f'{u}|{w}'.encode()).hexdigest()[:40]}.webp"


def _resize(data: bytes, w: int, out: Path) -> None:
    from PIL import Image  # imported late: without Pillow the endpoint just redirects to the original

    with Image.open(__import__("io").BytesIO(data)) as im:
        im.thumbnail((w, w * 3), Image.Resampling.LANCZOS)
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGBA")
        tmp = out.with_suffix(".tmp")
        im.save(tmp, "WEBP", quality=80, method=4)
        tmp.replace(out)


async def make_thumb(u: str, w: int) -> Path | None:
    """The resized copy of a valorant-api picture (made once, then kept on disk)."""
    path = _thumb_path(u, w)
    if path.exists():
        return path
    async with _thumb_gate:
        if path.exists():
            return path
        try:
            THUMB_DIR.mkdir(parents=True, exist_ok=True)
            async with httpx.AsyncClient(timeout=httpx.Timeout(20.0, read=60.0), follow_redirects=True) as client:
                resp = await client.get(u)
            if resp.status_code != 200 or len(resp.content) > MAX_SOURCE_BYTES:
                return None
            await asyncio.to_thread(_resize, resp.content, w, path)
            return path
        except Exception as exc:  # noqa: BLE001 - Pillow missing, bad image, network: fall back to the original
            logger.warning("thumbnail failed (%s): %s", type(exc).__name__, exc)
            return None


@router.get("/thumb")
async def thumbnail(u: str, w: int = 480):
    """A resized WebP of a valorant-api picture; falls back to the original if it cannot be made."""
    parsed = urlparse(u)
    if parsed.scheme != "https" or parsed.hostname != "media.valorant-api.com":
        raise HTTPException(status_code=400, detail="Unsupported media URL")
    # only the sizes the site uses, so the number of copies kept on disk stays bounded
    w = min((160, 480, 1280), key=lambda size: abs(size - w))
    path = await make_thumb(u, w)
    if path is None:
        return RedirectResponse(u, status_code=302, headers={"Cache-Control": "public, max-age=300"})
    return FileResponse(path, media_type="image/webp", headers={"Cache-Control": "public, max-age=31536000, immutable"})
