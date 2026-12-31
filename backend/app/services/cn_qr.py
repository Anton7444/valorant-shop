"""QQ and WeChat QR code login flow for China (Tencent / 掌上无畏契约).

Supports both official Tencent login providers:

- **QQ (`provider="qq"`)**:
  1. Fetch `xui.ptlogin2.qq.com/cgi-bin/xlogin` to initialize ptlogin cookies.
  2. Fetch `xui.ptlogin2.qq.com/ssl/ptqrshow` for the PNG QR code and `qrsig`.
  3. Poll `xui.ptlogin2.qq.com/ssl/ptqrlogin` until confirmed (`code == "0"`).
  4. Follow `check_sig` redirects to obtain `openid` and `access_token`.
  5. Exchange them via `POST https://app.mval.qq.com/go/auth/login_by_qq`.

- **WeChat (`provider="wechat"`)**:
  1. Fetch `sdk_ticket` via `POST https://app.mval.qq.com/go/auth/get_sdk_ticket`.
  2. Sign `appid=...&noncestr=...&sdk_ticket=...&timestamp=...` with SHA-1.
  3. Call `GET https://open.weixin.qq.com/connect/sdk/qrconnect?f=json` for
     `uuid` and the base64 QR code image.
  4. Long-poll `GET https://long.open.weixin.qq.com/connect/l/qrconnect?f=json&uuid=...`
     until `wx_errcode` is `0`/`405` with `wx_code`.
  5. Exchange `wx_code` via `POST https://app.mval.qq.com/go/auth/login_by_wechat`.
"""

import asyncio
import base64
import hashlib
import io
import json
import logging
import random
import re
import string
import time
import urllib.parse
import uuid
from dataclasses import dataclass, field
from typing import Literal

import httpx

from app.services import cn_store

logger = logging.getLogger(__name__)

Provider = Literal["qq", "wechat"]

# QQ QR constants (openqq_appid matches AndroidManifest.xml: tencent102061775)
PTQR_SHOW_URL = "https://xui.ptlogin2.qq.com/ssl/ptqrshow"
PTQR_LOGIN_URL = "https://xui.ptlogin2.qq.com/ssl/ptqrlogin"
PTQR_AID = "716027609"
PTQR_DAID = "381"
PTQR_THIRD_AID = "102061775"
U1_URL = "http://connect.qq.com"

LOGIN_URL_TEMPLATE = (
    "https://xui.ptlogin2.qq.com/cgi-bin/xlogin?"
    "pt_enable_pwd=1&appid=716027609&pt_3rd_aid=102061775&daid=381"
    "&pt_skey_valid=0&style=35&force_qr=1&autorefresh=1"
    "&s_url=http%3A%2F%2Fconnect.qq.com&refer_cgi=m_authorize"
    "&ucheck=1&fall_to_wv=1&status_os=12"
    "&redirect_uri=auth%3A%2F%2Ftauth.qq.com%2F"
    "&client_id=102061775&pf=openmobile_android&response_type=token"
    "&scope=all&sdkp=a&sdkv=3.5.17.lite"
    "&sign=a6479455d3e49b597350f13f776a6288"
    "&status_machine=MjMxMTdSSzY2Qw%3D%3D&switch=1"
    "&time=1763280194&show_download_ui=true"
    "&h5sig=trobryxo8IPM0GaSQH12mowKG-CY65brFzkK7_-9EW4"
    "&loginty=6"
)

# WeChat QR constants (wx_appid matches AndroidManifest.xml: wxcbb49f1f39656c2a)
WX_APP_ID = "wxcbb49f1f39656c2a"
WX_SDK_TICKET_URL = "https://app.mval.qq.com/go/auth/get_sdk_ticket"
WX_QRCONNECT_URL = "https://open.weixin.qq.com/connect/sdk/qrconnect"
WX_LONG_POLL_URL = "https://long.open.weixin.qq.com/connect/l/qrconnect"
WX_MCODE = "69028af6dca2c107f4f58290100011b1a303"

MVAL_QQ_LOGIN_URL = "https://app.mval.qq.com/go/auth/login_by_qq"
MVAL_WX_LOGIN_URL = "https://app.mval.qq.com/go/auth/login_by_wechat"
MVAL_QQ_MCODE = "132f0a77d34402abc8463d60100011d19b0e"

WEBVIEW_UA = (
    "Mozilla/5.0 (Linux; Android 12; 23117RK66C Build/V417IR; wv) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 "
    "Chrome/101.0.4951.61 Mobile Safari/537.36"
)
WX_TICKET_UA = (
    "mval/2.10062 Channel/3 Manufacturer/Redmi "
    "Mozilla/5.0 (Linux; Android 12; 22041216C Build/V417IR; wv) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 "
    "Chrome/110.0.5481.154 Mobile Safari/537.36"
)

QR_TTL_SECONDS = 120
MAX_PENDING_QR = 128


class CNQrError(Exception):
    """Raised when starting or exchanging a QR login session fails."""


@dataclass
class _QrSession:
    provider: Provider
    client: httpx.AsyncClient
    expires_at: float
    # QQ-specific fields
    ptqrtoken: int = 0
    jsver: str = ""
    pt_openlogin_data: str = ""
    login_sig: str = ""
    aegis_uid: str = ""
    # WeChat-specific fields
    wx_uuid: str = ""
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


_sessions: dict[str, _QrSession] = {}


def calc_ptqrtoken(qrsig: str) -> int:
    t = 0
    for ch in qrsig:
        t += (t << 5) + ord(ch)
    return t & 2147483647


def parse_ptui_callback(text: str) -> dict[str, str] | None:
    m = re.search(r"ptuiCB\('([^']*)','([^']*)','([^']*)','([^']*)','([^']*)'", text)
    if not m:
        return None
    return {
        "code": m.group(1),
        "redirect_url": m.group(3).replace("\\/", "/").replace("\\x26", "&"),
        "message": m.group(5),
    }


def parse_wx_poll(text: str) -> dict[str, str | int]:
    """Parse WeChat long-poll response (JSON or `window.wx_errcode=...;` JS)."""
    raw = (text or "").strip()
    if not raw:
        return {"wx_errcode": 408, "wx_code": ""}
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return {
                "wx_errcode": int(data.get("wx_errcode", 408)),
                "wx_code": str(data.get("wx_code") or ""),
            }
    except ValueError:
        pass
    err_match = re.search(r"wx_errcode\s*=\s*(\d+)", raw)
    code_match = re.search(r"wx_code\s*=\s*'([^']*)'", raw)
    return {
        "wx_errcode": int(err_match.group(1)) if err_match else 408,
        "wx_code": code_match.group(1) if code_match else "",
    }


def extract_login_data(url: str) -> dict[str, str]:
    def norm(u: str) -> str:
        return (u or "").replace("\\/", "/").replace("\\x26", "&")

    def parse(raw: str) -> dict[str, str]:
        d: dict[str, str] = {}
        if not raw:
            return d
        for k, v in urllib.parse.parse_qs(
            raw.replace("#&", "&").lstrip("&"), keep_blank_values=True
        ).items():
            if v:
                d[k] = v[0]
        return d

    merged: dict[str, str] = {}
    visited: set[str] = set()
    queue = [norm(url)]
    while queue:
        candidate = queue.pop(0)
        if not candidate or candidate in visited:
            continue
        visited.add(candidate)
        decoded = candidate
        for _ in range(3):
            nd = urllib.parse.unquote(decoded)
            if nd == decoded:
                break
            decoded = nd
        pu = urllib.parse.urlparse(decoded)
        params: dict[str, str] = {}
        for part in (pu.query, pu.fragment):
            params.update(parse(part))
        if not params and ("openid=" in decoded or "access_token=" in decoded):
            params.update(parse(decoded))
        for k, v in params.items():
            if k not in merged:
                merged[k] = v
        for nk in ("u1", "url", "redirect_uri", "s_url", "jump_url"):
            nv = params.get(nk, "")
            if nv and nv not in visited:
                queue.append(norm(nv))
    return {
        "openid": merged.get("openid", ""),
        "access_token": merged.get("access_token", ""),
        "appid": merged.get("appid", ""),
    }


def _extract_jsver(html: str) -> str:
    for pat in (
        r"/monorepo/([0-9A-Za-z]+)/ptlogin/js/login_10\.js",
        r"/monorepo/([0-9A-Za-z]+)/ptlogin/js/",
        r"https://qq-web\.cdn-go\.cn/monorepo/([0-9A-Za-z]+)",
    ):
        m = re.search(pat, html)
        if m:
            return m.group(1)
    return "28d22679"


def _build_pt_openlogin_data(login_url: str, idt: str) -> str:
    parsed = urllib.parse.urlparse(login_url)
    q = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

    def gp(name: str, default: str = "") -> str:
        return (q.get(name, []) or [default])[0]

    items = [
        ("which", ""),
        ("refer_cgi", gp("refer_cgi", "m_authorize")),
        ("response_type", gp("response_type", "token")),
        ("client_id", gp("client_id", PTQR_THIRD_AID)),
        ("state", ""),
        ("display", ""),
        ("openapi", "1011"),
        ("switch", gp("switch", "1")),
        ("src", "1"),
        ("sdkv", gp("sdkv", "3.5.17.lite")),
        ("sdkp", gp("sdkp", "a")),
        ("tid", idt),
        ("pf", gp("pf", "openmobile_android")),
        ("need_pay", "0"),
        ("browser", "0"),
        ("browser_error", ""),
        ("serial", ""),
        ("token_key", ""),
        ("redirect_uri", gp("redirect_uri", "auth://tauth.qq.com/")),
        ("sign", gp("sign", "")),
        ("time", gp("time", "")),
        ("status_version", ""),
        ("status_os", gp("status_os", "12")),
        ("status_machine", gp("status_machine", "")),
        ("page_type", "1"),
        ("has_auth", "1"),
        ("update_auth", "1"),
        ("auth_time", str(int(time.time() * 1000))),
        ("loginfrom", ""),
        ("h5sig", gp("h5sig", "")),
        ("loginty", gp("loginty", "6")),
    ]
    return urllib.parse.urlencode(items)


def _get_cookie(client: httpx.AsyncClient, name: str) -> str:
    for cookie in client.cookies.jar:
        if cookie.name == name and cookie.value:
            return cookie.value
    return ""


def _build_aegis_uid(client: httpx.AsyncClient) -> str:
    uid = _get_cookie(client, "__aegis_uid")
    if uid:
        return uid
    sip = _get_cookie(client, "pt_serverip")
    cip = _get_cookie(client, "pt_clientip")
    return f"{sip}-{cip}-4458" if sip and cip else ""


def _extract_auth_url_from_body(body: str) -> str:
    text = (body or "").replace("\\/", "/").replace("\\x26", "&")
    cb_match = re.search(r"_Callback\s*\(\s*(\{.*?\})\s*\)\s*;?\s*$", text, re.DOTALL)
    if cb_match:
        try:
            url = json.loads(cb_match.group(1)).get("url", "")
            if isinstance(url, str) and url.startswith("auth://"):
                return url
        except ValueError:
            pass
    m = re.search(r"(auth://tauth\.qq\.com/[^\s\"'<>]+)", text)
    return m.group(1) if m else ""


def _extract_url_from_body(body: str) -> str:
    text = (body or "").replace("\\/", "/").replace("\\x26", "&")
    for pat in (
        r"ptuiCB\('[^']*','[^']*','([^']+)'",
        r"location\.href\s*=\s*['\"]([^'\"]+)['\"]",
        r"(auth://tauth\.qq\.com/[^\s\"'<>]+)",
        r"(https?://[^\s\"'<>]*check_sig[^\s\"'<>]*)",
    ):
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            return m.group(1).strip()
    return ""


async def _drop_session(qr_id: str) -> None:
    session = _sessions.pop(qr_id, None)
    if session is not None:
        await session.client.aclose()


async def _sweep_expired() -> None:
    now = time.monotonic()
    expired = [k for k, v in _sessions.items() if now >= v.expires_at]
    for key in expired:
        await _drop_session(key)
    while len(_sessions) >= MAX_PENDING_QR:
        oldest = next(iter(_sessions))
        await _drop_session(oldest)


def qq_app_link(png: bytes) -> str | None:
    """A link that opens this login QR inside the QQ app, for players whose only screen is the phone.

    The QR holds a txz.qq.com address. It goes to QQ's one-tap login scheme: opening the address as an
    ordinary page in QQ only lands on the QQ download site, because it must arrive as a sign-in request.
    None if the picture can't be read, so the QR alone still works.
    """
    try:
        import zxingcpp
        from PIL import Image

        found = zxingcpp.read_barcodes(Image.open(io.BytesIO(png)))
    except Exception:  # an optional extra must never break the QR login
        logger.warning("Could not read the QQ QR code", exc_info=True)
        return None
    url = found[0].text if found else ""
    if urllib.parse.urlsplit(url).hostname != "txz.qq.com":
        return None
    return f"wtloginmqq://ptlogin/qlogin?qrcode={urllib.parse.quote(url, safe='')}"


async def _start_qq_qr() -> dict:
    client = httpx.AsyncClient(timeout=20.0)
    base_headers = {
        "User-Agent": WEBVIEW_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Referer": "https://openmobile.qq.com/",
        "X-Requested-With": "com.tencent.apps.valorant",
        "Cookie": "accountType=5; clientType=9",
    }
    try:
        login_resp = await client.get(LOGIN_URL_TEMPLATE, headers=base_headers)
        login_resp.raise_for_status()

        login_sig = _get_cookie(client, "pt_login_sig")
        idt = _get_cookie(client, "idt") or str(int(time.time()))
        jsver = _extract_jsver(login_resp.text)
        pt_openlogin_data = _build_pt_openlogin_data(LOGIN_URL_TEMPLATE, idt)
        aegis_uid = _build_aegis_uid(client)

        qr_resp = await client.get(
            PTQR_SHOW_URL,
            params={
                "s": "8",
                "e": "0",
                "appid": PTQR_AID,
                "type": "0",
                "t": str(random.random()),
                "u1": U1_URL,
                "daid": PTQR_DAID,
                "pt_3rd_aid": PTQR_THIRD_AID,
            },
            headers={**base_headers, "Referer": LOGIN_URL_TEMPLATE, "Accept": "image/*"},
        )
        qr_resp.raise_for_status()

        qrsig = _get_cookie(client, "qrsig")
        if not qrsig or not qr_resp.content:
            raise CNQrError("QQ did not return a valid QR code image.")

        qr_id = str(uuid.uuid4())
        _sessions[qr_id] = _QrSession(
            provider="qq",
            client=client,
            ptqrtoken=calc_ptqrtoken(qrsig),
            jsver=jsver,
            pt_openlogin_data=pt_openlogin_data,
            login_sig=login_sig,
            aegis_uid=aegis_uid,
            expires_at=time.monotonic() + QR_TTL_SECONDS,
        )
        qr_b64 = base64.b64encode(qr_resp.content).decode("ascii")
        return {
            "qr_id": qr_id,
            "provider": "qq",
            "qr_image": f"data:image/png;base64,{qr_b64}",
            "expires_in": QR_TTL_SECONDS,
            "app_link": qq_app_link(qr_resp.content),
        }
    except CNQrError:
        await client.aclose()
        raise
    except Exception as exc:
        await client.aclose()
        raise CNQrError(f"Failed to start QQ QR login: {exc}") from exc


async def _start_wechat_qr() -> dict:
    client = httpx.AsyncClient(timeout=30.0)
    try:
        ticket_resp = await client.post(
            WX_SDK_TICKET_URL,
            headers={"user-agent": WX_TICKET_UA, "content-type": "application/json"},
            json={
                "clienttype": 9,
                "config_params": {"client_dev_name": "22041216C", "lang_type": 0},
                "mappid": 10200,
                "mcode": WX_MCODE,
                "sdk_appid": WX_APP_ID,
                **cn_store.CN_COMMON_PARAMS,
            },
        )
        ticket_resp.raise_for_status()
        ticket_data = cn_store._decode_json(ticket_resp.text)
        sdk_ticket = str((ticket_data.get("data") or {}).get("ticket") or "").strip()
        if not sdk_ticket:
            raise CNQrError("获取微信登录 sdk_ticket 失败，请稍后重试")

        noncestr = "".join(random.choices(string.ascii_letters + string.digits, k=16))
        timestamp = str(int(time.time()))
        raw = f"appid={WX_APP_ID}&noncestr={noncestr}&sdk_ticket={sdk_ticket}&timestamp={timestamp}"
        signature = hashlib.sha1(raw.encode("utf-8")).hexdigest()

        qr_resp = await client.get(
            f"{WX_QRCONNECT_URL}?f=json",
            params={
                "appid": WX_APP_ID,
                "noncestr": noncestr,
                "timestamp": timestamp,
                "scope": "snsapi_userinfo",
                "signature": signature,
            },
            headers={
                "User-Agent": f"mval/2.10053 Channel/10068 Manufacturer/Redmi {WEBVIEW_UA}",
                "Accept": "*/*",
            },
        )
        qr_resp.raise_for_status()
        result = cn_store._decode_json(qr_resp.text)
        if result.get("errcode") != 0:
            raise CNQrError(f"获取微信二维码失败: {result.get('errmsg', '未知错误')}")

        wx_uuid = str(result.get("uuid") or "").strip()
        qrcode_b64 = str((result.get("qrcode") or {}).get("qrcodebase64") or "").strip()
        if not wx_uuid or not qrcode_b64:
            raise CNQrError("微信二维码数据不完整")
        if "," in qrcode_b64:
            qrcode_b64 = qrcode_b64.split(",", 1)[1]

        qr_id = str(uuid.uuid4())
        _sessions[qr_id] = _QrSession(
            provider="wechat",
            client=client,
            wx_uuid=wx_uuid,
            expires_at=time.monotonic() + QR_TTL_SECONDS,
        )
        return {
            "qr_id": qr_id,
            "provider": "wechat",
            "qr_image": f"data:image/jpeg;base64,{qrcode_b64}",
            "expires_in": QR_TTL_SECONDS,
        }
    except CNQrError:
        await client.aclose()
        raise
    except Exception as exc:
        await client.aclose()
        raise CNQrError(f"Failed to start WeChat QR login: {exc}") from exc


async def start_qr_login(provider: Provider = "qq") -> dict:
    """Create a pending QQ or WeChat QR login session and return a data-URL QR image."""
    await _sweep_expired()
    if provider == "wechat":
        return await _start_wechat_qr()
    return await _start_qq_qr()


async def _resolve_check_sig(client: httpx.AsyncClient, success_url: str) -> dict[str, str] | None:
    current_url = success_url.strip()
    visited: set[str] = set()
    for _ in range(5):
        if not current_url or current_url in visited:
            break
        visited.add(current_url)
        if current_url.startswith("auth://"):
            return extract_login_data(current_url)
        direct = extract_login_data(current_url)
        if direct.get("openid") and direct.get("access_token"):
            return direct
        resp = await client.get(
            current_url,
            headers={
                "User-Agent": cn_store.CN_USER_AGENT,
                "Accept": "*/*",
                "Referer": LOGIN_URL_TEMPLATE,
            },
            follow_redirects=False,
        )
        location = (resp.headers.get("Location") or "").strip()
        if location:
            if not location.startswith("http") and not location.startswith("auth://"):
                location = urllib.parse.urljoin(str(resp.url), location)
            current_url = location
            continue
        auth_url = _extract_auth_url_from_body(resp.text)
        if auth_url:
            return extract_login_data(auth_url)
        body_url = _extract_url_from_body(resp.text)
        if body_url and body_url != current_url:
            current_url = body_url
            continue
        return extract_login_data(resp.text)
    return None


async def _exchange_qq_credentials(login_data: dict[str, str]) -> dict[str, str]:
    openid = login_data.get("openid", "")
    access_token = login_data.get("access_token", "")
    if not openid or not access_token:
        raise CNQrError("QQ login succeeded but did not return openid/access_token.")

    headers = {
        "Cookie": "clientType=9; openid=null; access_token=null;",
        "User-Agent": cn_store.CN_USER_AGENT,
        "Content-Type": "application/json",
    }
    body = {
        "clienttype": 9,
        "config_params": {"client_dev_name": "23117RK66C", "lang_type": 0},
        "login_info": {
            "appid": int(PTQR_THIRD_AID),
            "openid": openid,
            "qq_info_type": 5,
            "sig": access_token,
            "uin": 0,
        },
        "mappid": 10200,
        "mcode": MVAL_QQ_MCODE,
        **cn_store.CN_COMMON_PARAMS,
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            MVAL_QQ_LOGIN_URL,
            params=cn_store.CN_COMMON_PARAMS,
            headers=headers,
            json=body,
        )
        resp.raise_for_status()
        data = cn_store._decode_json(resp.text)

    if data.get("result") != 0:
        msg = str(data.get("msg") or data.get("err_msg") or "mval exchange failed")
        raise CNQrError(f"换取掌瓦凭证失败: {msg}")

    info = (data.get("data") or {}).get("login_info") or {}
    uin = str(info.get("uin") or "0")
    return {
        "clientType": "9",
        "accountType": "5",
        "appid": PTQR_THIRD_AID,
        "acctype": "qc",
        "uin": f"o{uin}" if uin and not uin.startswith("o") else uin,
        "openid": openid,
        "access_token": access_token,
        "userId": str(info.get("user_id") or ""),
        "tid": str(info.get("wt") or ""),
        "ct": str(info.get("ct") or ""),
        "ctt": str(info.get("ctt") or ""),
        "sk": str(info.get("sk") or ""),
    }


async def _exchange_wechat_credentials(wx_code: str) -> dict[str, str]:
    headers = {
        "user-agent": WX_TICKET_UA,
        "content-type": "application/json",
        "cookie": "clientType=9; openid=null; access_token=null;",
    }
    body = {
        "clienttype": 9,
        "config_params": {"client_dev_name": "22041216C", "lang_type": 0},
        "login_info": {
            "appid": WX_APP_ID,
            "check_third_type": 1,
            "code": wx_code,
            "wx_info_type": 1,
        },
        "mappid": 10200,
        "mcode": WX_MCODE,
        **cn_store.CN_COMMON_PARAMS,
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            MVAL_WX_LOGIN_URL,
            params=cn_store.CN_COMMON_PARAMS,
            headers=headers,
            json=body,
        )
        resp.raise_for_status()
        data = cn_store._decode_json(resp.text)

    info = (data.get("data") or {}).get("login_info") or {}
    if data.get("result") != 0 or (info.get("result") not in (None, 0)):
        msg = str(
            info.get("errmsg")
            or data.get("msg")
            or data.get("err_msg")
            or "login_by_wechat failed"
        )
        raise CNQrError(f"微信登录验证失败: {msg}")

    return {
        "clientType": "9",
        "accountType": "5",
        "appid": WX_APP_ID,
        "acctype": "wx",
        "openid": str(info.get("openid") or ""),
        "access_token": str(info.get("access_token") or ""),
        "userId": str(info.get("user_id") or ""),
        "tid": str(info.get("wt") or ""),
        "ct": str(info.get("ct") or ""),
        "ctt": str(info.get("ctt") or ""),
        "sk": str(info.get("sk") or ""),
    }


async def _finalize_login(cookies: dict[str, str]) -> dict:
    async with cn_store._build_client(cookies) as mval_client:
        nickname = await cn_store._fetch_bind_nickname(mval_client)

    puuid_seed = cookies.get("userId") or cookies.get("openid") or nickname or "player"
    return {
        "status": "success",
        "puuid": f"cn:{puuid_seed}",
        "nickname": nickname,
        "cookies": cookies,
        "access_token": cookies.get("access_token") or cookies.get("ct", ""),
    }


async def _poll_qq(qr_id: str, session: _QrSession) -> dict:
    params = {
        "u1": U1_URL,
        "from_ui": "1",
        "type": "1",
        "ptlang": "2052",
        "ptqrtoken": str(session.ptqrtoken),
        "daid": PTQR_DAID,
        "aid": PTQR_AID,
        "pt_3rd_aid": PTQR_THIRD_AID,
        "pt_openlogin_data": session.pt_openlogin_data,
        "device": "2",
        "ptopt": "1",
        "pt_uistyle": "35",
        "jsver": session.jsver,
        "r": str(random.random()),
    }
    if session.login_sig:
        params["login_sig"] = session.login_sig
    if session.aegis_uid:
        params["aegis_uid"] = session.aegis_uid

    resp = await session.client.get(
        PTQR_LOGIN_URL,
        params=params,
        headers={
            "User-Agent": f"{cn_store.CN_USER_AGENT} tencent_game_emulator",
            "Referer": LOGIN_URL_TEMPLATE,
            "Accept": "*/*",
            "X-Requested-With": "com.tencent.apps.valorant",
        },
    )
    cb = parse_ptui_callback(resp.text)
    if not cb:
        return {"status": "waiting", "message": "等待 QQ 扫码"}

    code = cb["code"]
    if code == "66":
        return {"status": "waiting", "message": "等待 QQ 扫码"}
    if code == "67":
        return {"status": "scanned", "message": "已扫码，请在手机 QQ 上确认"}
    if code == "65":
        await _drop_session(qr_id)
        return {"status": "expired", "message": "二维码已失效，请重新获取"}
    if code != "0":
        await _drop_session(qr_id)
        return {"status": "error", "message": cb["message"] or "QQ 登录失败"}

    login_data = await _resolve_check_sig(session.client, cb["redirect_url"])
    await _drop_session(qr_id)
    if not login_data or not login_data.get("openid") or not login_data.get("access_token"):
        return {"status": "error", "message": "未能从 QQ 回跳中获取登录凭证"}

    cookies = await _exchange_qq_credentials(login_data)
    return await _finalize_login(cookies)


async def _poll_wechat(qr_id: str, session: _QrSession) -> dict:
    try:
        resp = await session.client.get(
            f"{WX_LONG_POLL_URL}?f=json&uuid={urllib.parse.quote(session.wx_uuid)}",
            timeout=25.0,
        )
    except httpx.ReadTimeout:
        return {"status": "waiting", "message": "等待微信扫码"}

    result = parse_wx_poll(resp.text)
    errcode = int(result["wx_errcode"])
    wx_code = str(result["wx_code"])

    if errcode == 408:
        return {"status": "waiting", "message": "等待微信扫码"}
    if errcode == 404:
        return {"status": "scanned", "message": "已扫码，请在手机微信上确认"}
    if errcode in (0, 405) and wx_code:
        await _drop_session(qr_id)
        cookies = await _exchange_wechat_credentials(wx_code)
        return await _finalize_login(cookies)
    if errcode in (402, 500):
        await _drop_session(qr_id)
        return {"status": "expired", "message": "二维码已失效，请重新获取"}
    if errcode == 403:
        await _drop_session(qr_id)
        return {"status": "error", "message": "已取消授权，请重试"}
    return {"status": "waiting", "message": "等待微信扫码"}


async def poll_qr_login(qr_id: str) -> dict:
    """Poll a pending QQ or WeChat QR login session."""
    session = _sessions.get(qr_id)
    if session is None or time.monotonic() >= session.expires_at:
        await _drop_session(qr_id)
        return {"status": "expired", "message": "二维码已失效，请重新获取"}

    async with session.lock:
        if qr_id not in _sessions:
            return {"status": "expired", "message": "二维码已失效，请重新获取"}
        try:
            if session.provider == "wechat":
                return await _poll_wechat(qr_id, session)
            return await _poll_qq(qr_id, session)
        except CNQrError as exc:
            await _drop_session(qr_id)
            return {"status": "error", "message": str(exc)}
        except httpx.HTTPError as exc:
            logger.warning("CN QR poll HTTP error: %s", exc)
            return {"status": "waiting", "message": "网络波动，正在重试…"}
