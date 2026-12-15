import asyncio
import os
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formatdate
from app import mail_quota


def ready():
    if os.getenv("WISHLIST_MAIL_ENABLED") != "1":
        return False
    provider = os.getenv("WISHLIST_MAIL_PROVIDER")
    return (
        provider == "oci"
        and os.getenv("OCI_SMTP_PORT") == "587"
        and all(
            os.getenv("OCI_SMTP_" + field, "").strip()
            for field in ("HOST", "FROM", "USERNAME", "PASSWORD")
        )
    )


def _smtp(body, key):
    sender = os.environ["OCI_SMTP_FROM"]
    recipients = body["to"]
    if (
        not isinstance(recipients, list)
        or not recipients
        or any(
            not isinstance(r, str) or r.count("@") != 1 or any(c in r for c in ",;<>\r\n")
            for r in recipients
        )
    ):
        raise ValueError("Invalid envelope recipients")
    msg = EmailMessage()
    msg["From"] = f"Valorant Shop <{sender}>"
    msg["To"] = recipients[0] if len(recipients) == 1 else "undisclosed-recipients:;"
    msg["Subject"] = body["subject"]
    msg["Date"] = formatdate(usegmt=True)
    msg["Message-ID"] = f"<{key}@caiyi.gay>"
    msg.set_content(body["text"], charset="utf-8", cte="base64")
    if body.get("html"):
        msg.add_alternative(body["html"], subtype="html", charset="utf-8", cte="base64")
    with smtplib.SMTP(
        os.environ["OCI_SMTP_HOST"], int(os.environ["OCI_SMTP_PORT"]), timeout=20
    ) as smtp:
        smtp.ehlo()
        smtp.starttls(context=ssl.create_default_context())
        smtp.ehlo()
        smtp.login(os.environ["OCI_SMTP_USERNAME"], os.environ["OCI_SMTP_PASSWORD"])
        # Commit before MAIL FROM. Never refund partial or ambiguous outcomes.
        mail_quota.reserve(len(recipients))
        refused = smtp.send_message(msg, from_addr=sender, to_addrs=recipients)
        if refused:
            raise smtplib.SMTPRecipientsRefused(refused)


async def deliver(body, key):
    if not ready():
        raise RuntimeError("Wishlist delivery disabled or incomplete")
    await asyncio.to_thread(_smtp, body, key)
