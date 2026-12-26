"""Opdrachten die Btechnics eerst met een passkey bevestigt.

Welke opdrachten dat zijn, staat in nodig(). De opdracht komt dan mee als
"ondertekend": {v, key, payload, client, auth, sig}. Enkel de ondertekende inhoud
(payload) wordt uitgevoerd; velden ernaast tellen niet mee.

Nagekeken wordt (W3C Web Authentication, "Verifying an Authentication Assertion"):
- de handtekening, met een sleutel uit bevestig_sleutels.py;
- dat ze op de juiste pagina gezet is, niet in een kader, met vingerafdruk of code;
- dat ze bij deze installatie, deze opdracht en deze gebruiker hoort;
- dat ze hoogstens een uur oud is en nieuwer dan de vorige uitgevoerde opdracht.

Een gemaakt wachtwoord gaat versleuteld terug: enkel het toestel waarmee bevestigd
werd, kan het openen.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from . import bevestig_sleutels, status, toegang, users
from .users import CommandError

VELD = "ondertekend"
_VOOR = b"btechnics-iot-opdracht-v1\0"
_WACHTWOORD_INFO = b"btechnics-iot-wachtwoord-v1"
_GELDIG_MS = 3600 * 1000
_KLOK_MS = 5 * 60 * 1000  # speling tussen de klok van het toestel en deze installatie
_MAX_DEEL = 64 * 1024
_UP_UV = 0x05  # aanwezig en nagekeken met vingerafdruk, gezicht of code
_META = ("v", "instance_id", "klant", "issued_at", "expires_at", "antwoordsleutel")
_MET_WACHTWOORD = ("create_user", "set_password")
_BESTAANDE_GEBRUIKER = ("update_user", "set_password", "logout_user", "delete_user", "set_role")


def _fout(code: str, tekst: str) -> CommandError:
    return CommandError(tekst, code)


def _ongeldig(tekst: str) -> CommandError:
    return _fout("handtekening_ongeldig", f"de bevestiging klopt niet: {tekst}")


def nodig(cmd: dict) -> bool:
    """Moet deze opdracht bevestigd zijn?"""
    kind = cmd.get("type")
    if kind in users.KINDS or kind in ("set_auto_update", "skip_update"):
        return True
    if kind == toegang.KIND:
        return cmd.get("actie") != "overzicht"
    if kind == "install_update":
        return cmd.get("force", False) is not False
    return False


def _b64(value: Any) -> bytes:
    if not isinstance(value, str) or len(value) > _MAX_DEEL:
        raise _ongeldig("onleesbaar")
    try:
        return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    except (binascii.Error, ValueError) as err:
        raise _ongeldig("onleesbaar") from err


def _naar_b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def _uniek(paren: list) -> dict:
    if len({k for k, _ in paren}) != len(paren):
        raise ValueError("dubbel veld")
    return dict(paren)


def _json(raw: bytes) -> dict:
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_uniek)
        # Een half teken (\ud800) kan Home Assistant niet bewaren, daarna bewaart hij niets meer
        json.dumps(data, ensure_ascii=False).encode("utf-8")
    except (ValueError, RecursionError) as err:
        raise _ongeldig("onleesbaar") from err
    if not isinstance(data, dict):
        raise _ongeldig("onleesbaar")
    return data


def _handtekening(blok: Any) -> dict:
    """Kijk de handtekening na en geef de ondertekende inhoud terug."""
    if not isinstance(blok, dict) or blok.get("v") != 1:
        raise _ongeldig("onleesbaar")
    key_id = blok.get("key")
    spki = bevestig_sleutels.SLEUTELS.get(key_id) if isinstance(key_id, str) else None
    if not spki or not bevestig_sleutels.ORIGIN or not bevestig_sleutels.RP_ID:
        raise _ongeldig("onbekende sleutel")
    payload, client, auth, sig = (_b64(blok.get(k)) for k in ("payload", "client", "auth", "sig"))
    key = serialization.load_der_public_key(_b64(spki))
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        raise _ongeldig("onbekende sleutel")
    try:
        key.verify(sig, auth + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
    except InvalidSignature as err:
        raise _ongeldig("verkeerde handtekening") from err
    data = _json(client)
    if data.get("type") != "webauthn.get":
        raise _ongeldig("verkeerde soort")
    if data.get("challenge") != _naar_b64(hashlib.sha256(_VOOR + payload).digest()):
        raise _ongeldig("de inhoud is gewijzigd")
    if data.get("origin") != bevestig_sleutels.ORIGIN or data.get("crossOrigin") or "topOrigin" in data:
        raise _ongeldig("verkeerde pagina")
    if len(auth) < 37 or auth[:32] != hashlib.sha256(bevestig_sleutels.RP_ID.encode()).digest():
        raise _ongeldig("verkeerde pagina")
    if auth[32] & _UP_UV != _UP_UV:
        raise _ongeldig("zonder vingerafdruk of code")
    return _json(payload)


def _is_ms(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


async def async_controleer(hass: HomeAssistant, cmd: dict, laatste: int) -> tuple[dict, int, bytes | None]:
    """Geef (uit te voeren opdracht, tijdstip, sleutel voor het wachtwoord) of een CommandError."""
    from homeassistant.helpers import instance_id

    data = _handtekening(cmd.get(VELD))
    if data.get("v") != 1 or data.get("id") != cmd.get("id"):
        raise _ongeldig("hoort bij een andere opdracht")
    if (data.get("instance_id") != await instance_id.async_get(hass)
            or data.get("klant") != status._safe(hass.config.location_name)):  # noqa: SLF001
        raise _fout("andere_installatie", "deze opdracht hoort bij een andere installatie")

    issued, expires = data.get("issued_at"), data.get("expires_at")
    now = int(dt_util.utcnow().timestamp() * 1000)
    if not _is_ms(issued) or not _is_ms(expires) or not issued < expires <= issued + _GELDIG_MS:
        raise _ongeldig("ongeldig tijdstip")
    if issued > now + _KLOK_MS:
        raise _ongeldig("het tijdstip ligt in de toekomst, kijk de klok na")
    if now >= expires:
        raise _fout("handtekening_verlopen", "de bevestiging is verlopen")
    if issued <= laatste:
        raise _fout("handtekening_ouder", "er is al een nieuwere bevestigde opdracht uitgevoerd")

    kind = data.get("type")
    if not isinstance(kind, str):
        raise _ongeldig("onleesbaar")
    if "password" in data:
        raise _ongeldig("een wachtwoord mag niet meegestuurd worden")
    uit = {k: v for k, v in data.items() if k not in _META}
    if kind in _BESTAANDE_GEBRUIKER:
        # Wat op het scherm stond (de gebruikersnaam) moet horen bij wie aangepast wordt
        user = await hass.auth.async_get_user(str(data.get("user_id") or ""))
        naam = users._username(user) if user else None  # noqa: SLF001
        getoond = uit.pop("username", None)
        if not naam or getoond not in (naam, status._safe(naam)):  # noqa: SLF001
            raise _fout("naam_klopt_niet", "de gebruiker is intussen gewijzigd of klopt niet")
        if "new_username" in uit:
            uit["username"] = uit.pop("new_username")

    antwoord = None
    if kind in _MET_WACHTWOORD:
        antwoord = _b64(data.get("antwoordsleutel"))
        try:
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), antwoord)
        except ValueError as err:
            raise _ongeldig("geen sleutel voor het wachtwoord") from err
    return uit, issued, antwoord


def verzegel(tekst: str, antwoordsleutel: bytes, cmd_id: str) -> dict[str, Any]:
    """Versleutel een wachtwoord voor het toestel waarmee bevestigd werd (ECDH, HKDF, AES-GCM)."""
    ander = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), antwoordsleutel)
    eigen = ec.generate_private_key(ec.SECP256R1())
    key = HKDF(hashes.SHA256(), 32, cmd_id.encode(), _WACHTWOORD_INFO).derive(eigen.exchange(ec.ECDH(), ander))
    iv = os.urandom(12)
    return {
        "v": 1,
        "epk": _naar_b64(eigen.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)),
        "iv": _naar_b64(iv),
        "ct": _naar_b64(AESGCM(key).encrypt(iv, tekst.encode(), cmd_id.encode())),
    }
