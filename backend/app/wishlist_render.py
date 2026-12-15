import asyncio
import re
import time
from datetime import datetime, timezone
from html import escape
import httpx

COPY = {
    "en-US": (
        "Your VALORANT favorites are in store",
        "Your favorites are here",
        "Daily skins",
        "Weekly accessories",
        "Available until",
        "View daily store",
        "View accessories",
        "Manage alerts",
        "You enabled wishlist alerts on caiyi.gay.",
    ),
    "zh-TW": (
        "VALORANT 商店有你的收藏物品",
        "你的收藏已上架",
        "每日造型",
        "每週配件",
        "販售至",
        "查看每日商店",
        "查看配件商店",
        "管理提醒",
        "你已在 caiyi.gay 開啟收藏提醒。",
    ),
    "zh-CN": (
        "VALORANT 商店有你的收藏物品",
        "你的收藏已上架",
        "每日皮肤",
        "每周配件",
        "售卖至",
        "查看每日商店",
        "查看配件商店",
        "管理提醒",
        "你已在 caiyi.gay 开启收藏提醒。",
    ),
}
CAT = {
    "skin": "weapons/skins",
    "buddy": "buddies",
    "spray": "sprays",
    "card": "playercards",
    "title": "playertitles",
}
ICON = re.compile(
    r"https://media[.]valorant-api[.]com/(?:weaponskins|weaponskinlevels|weaponskinchromas|buddies|sprays|playercards)/[a-fA-F0-9-]{36}/[a-zA-Z0-9_-]+[.]png"
)
_cache = {}


async def names(lang, kind):
    if lang == "en-US" or kind not in CAT:
        return {}
    key = (lang, kind)
    expires, previous = _cache.get(key, (0, {}))
    if expires > time.monotonic():
        return previous
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            response = await client.get(
                "https://valorant-api.com/v1/" + CAT[kind], params={"language": lang}
            )
            response.raise_for_status()
            result = {
                x["uuid"].lower(): x.get("displayName") or x.get("titleText")
                for x in response.json()["data"]
            }
    except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError):
        _cache[key] = time.monotonic() + 300, previous
        return previous
    _cache[key] = time.monotonic() + 21600, result
    return result


async def render(email, language, hits):
    lang = language if language in COPY else "en-US"
    subject, heading, daily, weekly, until, shop, accessories, manage, reason = COPY[lang]
    kinds = sorted({item[2] for item in hits.values()})
    catalogs = dict(zip(kinds, await asyncio.gather(*(names(lang, k) for k in kinds))))
    lines = [heading]
    sections = []
    for currency, label, cta, path in [
        ("VP", daily, shop, "shop"),
        ("KC", weekly, accessories, "accessories"),
    ]:
        cards = []
        for uid, (end, unit, kind, item) in hits.items():
            if currency != unit:
                continue
            name = catalogs[kind].get(uid) or item.name
            price = f"{item.cost:,} {unit}"
            stamp = datetime.fromtimestamp(round(end / 60) * 60, timezone.utc).strftime(
                "%Y-%m-%d %H:%M UTC"
            )
            if not cards:
                lines.extend(["", label])
            lines.append(f"{name} · {price} · {until} {stamp}")
            url = getattr(item, "display_icon", "") or ""
            image = ""
            if ICON.fullmatch(url):
                width = 300 if currency == "VP" else 96
                image = f'<img src="{escape(url)}" alt="{escape(name)}" width="{width}" style="display:block;margin:0 auto 14px;max-width:100%;height:auto;color:#e2e8f0">'
            cards.append(f"""<tr><td align="center" style="padding:20px 14px;background:#1a2939;border-bottom:1px solid #354454">
{image}<div style="font-size:19px;font-weight:bold;overflow-wrap:anywhere">{escape(name)}</div>
<div style="color:#8bf3d3;font-size:17px;font-weight:bold;margin:7px 0">{price}</div>
<div style="font-size:13px;color:#c4d1df">{until} {stamp}</div></td></tr>""")
        if cards:
            link = "https://caiyi.gay/" + path
            lines.append(f"{cta} → {link}")
            sections.append(f'''<tr><td style="padding:24px 0 10px;font-size:14px;color:#ff929a;font-weight:bold">{label}</td></tr>
{"".join(cards)}
<tr><td align="center" bgcolor="#c82d41" style="border-radius:0 0 8px 8px"><a href="{link}" style="display:block;padding:14px;color:#fff;font-weight:bold;text-decoration:none">{cta} →</a></td></tr>''')
    lines.extend(["", reason, manage + " → https://caiyi.gay/settings"])
    html = f'''<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#0b131d"><table role="presentation" width="100%" style="table-layout:fixed" cellspacing="0" cellpadding="0" bgcolor="#0b131d"><tr><td align="center" style="padding:20px 14px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="table-layout:fixed;max-width:560px;font:16px/1.45 Arial,sans-serif;color:#f5f7fa;border-top:4px solid #ff4655">
<tr><td style="padding:20px 0 0"><div style="letter-spacing:3px;font-size:12px;color:#ff929a;font-weight:bold">VALORANT SHOP</div><h1 style="margin:8px 0 0;font-size:26px">{heading}</h1></td></tr>
{"".join(sections)}
<tr><td style="padding:26px 0;color:#b3c2d1;font-size:13px">{reason} <a href="https://caiyi.gay/settings" style="color:#d7e6ff">{manage}</a></td></tr>
</table></td></tr></table></body></html>'''
    return dict(to=[email], subject=subject, text="\n".join(lines), html=html)
