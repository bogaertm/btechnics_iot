"""Status naar Btechnics.

Elke installatie stuurt elk uur, en meteen bij een probleem, een korte status
naar de Work-app van Btechnics (work.btechnics.be). Daar komt het overzicht van
alle klanten en de mail bij een probleem:
- een automatische update die 2 keer mislukt is,
- de zelfcontrole die meldt dat de branding niet meer werkt,
- een klant waarvan al 24 uur niets meer binnenkwam (dat beslist de Work-app).

Er wordt enkel iets verstuurd als er een sleutel is ingevuld bij de instellingen.
Wat meegaat: naam en extern adres van de installatie, versies, stand
van de branding en de updates, meldingen, reparaties en de laatste fouten uit
het systeemlog, en (enkel met gebruikersbeheer op afstand aan) de gebruikers
met naam, gebruikersnaam en rechten. Nooit wachtwoorden of de sleutel zelf.
In teksten uit logs en meldingen worden sleutels, wachtwoorden, tokens en
IP-adressen gemaskeerd en < > weggehaald (geen HTML naar de Work-app).
"""
from __future__ import annotations

import asyncio
import logging
import re
from datetime import timedelta
from typing import Any

from homeassistant.const import __version__ as HA_VERSION
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_call_later, async_track_time_interval
from homeassistant.util import dt as dt_util

_SOFT_ORDER = {"core": 0, "os": 1, "supervisor": 2, "addon": 3, "hacs": 4, "custom": 5, "firmware": 6}

_LOGGER = logging.getLogger(__name__)

DOMAIN = "btechnics_branding"
SIGNAL_CHANGED = f"{DOMAIN}_status_changed"
CONF_URL = "status_url"
CONF_TOKEN = "status_token"
DEFAULT_URL = "https://work.btechnics.be/api/iot/status"
SCHEMA_VERSION = 1

_INTERVAL = timedelta(hours=1)
_DEBOUNCE_S = 10
_TIMEOUT_S = 20
_DATA = "btechnics_branding_status"


def _state(hass: HomeAssistant) -> dict:
    return hass.data.setdefault(_DATA, {"unsubs": [], "pending": None, "last": None, "reasons": set()})


# Enkel sleutel=waarde of sleutel: waarde, ook met
# aanhalingstekens (dict/JSON in logs) en url-gecodeerd; losse woorden zoals
# "Token expired" of "Error code 500" blijven leesbaar.
# Elk patroon hieronder moet in lineaire tijd werken, want _clean draait in de event
# loop: geen geneste herhalingen, en een lookbehind zodat een reeks maar een keer
# geprobeerd wordt. tests/unit/test_clean.py bewaakt de duur.
_KEYS = (r"(?:(?<![\w-])[\w-]*(?:password|passwd|passphrase|secret|token|api[_-]?key|apikey|private[_-]?key|"
         r"auth[_-]?key|access[_-]?key)|"
         r"\b(?:pwd|pass|psk|pin|code|key|sig|signature|authorization))")
# sleutel=waarde / sleutel: waarde / "sleutel": "waarde met spaties" / url-gecodeerd
_SECRET_QUOTED_RE = re.compile(r"""(?i)(["']?)(""" + _KEYS + r""")\1(\s*[=:]\s*)(["'])(.*?)(?:\4|\Z)""")
_SECRET_RE = re.compile(r"""(?i)(["']?)(""" + _KEYS + r""")\1(\s*[=:]\s*|%3[dD])([^\s&,;"'}\]]+)""")
_AUTH_LINE_RE = re.compile(r"(?i)\b(authorization)(\s*[=:]\s*)[^\n,;}\]]+")
_BEARER_RE = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*")
_TELEGRAM_RE = re.compile(r"(?i)/bot\d{5,}:[A-Za-z0-9_-]{20,}")
_WEBHOOK_RE = re.compile(r"(?i)(/api/webhook/|hooks\.slack\.com/services/|discord(?:app)?\.com/api/webhooks/)[^\s?\"'<>]+")
_PREFIX_RE = re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|"
                        r"AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,})")
_URL_CRED_RE = re.compile(r"://[^/\s]*@")
_PEM_RE = re.compile(r"-----BEGIN [A-Z ]+-----.*?(?:-----END [A-Z ]+-----|$)", re.S)
_HEX_RE = re.compile(r"\b0x[0-9a-fA-F]{16,}\b|\b[0-9a-fA-F]{32,}\b")
_EMAIL_RE = re.compile(r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
# Lange willekeurige reeksen met hoofdletters, kleine letters en cijfers (sleutels);
# entity_id's en hex-id's (enkel kleine letters) blijven staan.
_ENTROPY_RE = re.compile(r"(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}\b")
_IP4_RE = re.compile(r"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b")
# Kandidaten voor IPv6 en MAC-adressen; _mask_ip6 beslist
_IP6_RE = re.compile(r"(?<!\w)(?:[0-9A-Fa-f]{0,4}:){2,8}[0-9A-Fa-f]{0,4}(?!\w)")
# Teksten in de status worden daarna nog korter afgeknipt (cut, 120 tot 800 tekens)
_CLEAN_MAX = 4000


def _mask_ip6(m: re.Match) -> str:
    """Adressen maskeren, een uur zoals 12:30:45 laten staan."""
    found = m.group(0)
    if found.strip(":") and ("::" in found or found.count(":") >= 4):
        return "x:x:x:x"
    return found


def _clean(text: Any) -> str:
    """Geheimen, e-mail en IP-adressen maskeren, geen HTML doorgeven."""
    text = str(text or "")
    if len(text) > _CLEAN_MAX:
        # Op een scheidingsteken knippen: een half geheim zou niet meer herkend worden
        text = text[:_CLEAN_MAX]
        text = text[:max(text.rfind(c) for c in " \n\t,;&}") + 1] or "…"
    text = _PEM_RE.sub("-----***-----", text)
    text = _URL_CRED_RE.sub("://***@", text)
    text = _HEX_RE.sub("***", text)
    text = _WEBHOOK_RE.sub(r"\1***", text)
    text = _TELEGRAM_RE.sub("/bot***", text)
    text = _PREFIX_RE.sub("***", text)
    text = _JWT_RE.sub("***", text)
    text = _AUTH_LINE_RE.sub(r"\1\2***", text)
    text = _BEARER_RE.sub(lambda m: f"{m.group(1)} ***", text)
    text = _SECRET_QUOTED_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}{m.group(1)}{m.group(3)}{m.group(4)}***{m.group(4)}", text)
    text = _SECRET_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}{m.group(1)}{m.group(3)}***", text)
    text = _EMAIL_RE.sub("***@***", text)
    text = _ENTROPY_RE.sub("***", text)
    text = _IP4_RE.sub("x.x.x.x", text)
    text = _IP6_RE.sub(_mask_ip6, text)
    return _safe(text)


def _deep(obj: Any) -> Any:
    """_clean op alle teksten in een lijst of dict (bv. de laatste run)."""
    if isinstance(obj, str):
        return _clean(obj)
    if isinstance(obj, list):
        return [_deep(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _deep(v) for k, v in obj.items()}
    return obj


def _safe(text: Any) -> str:
    """Geen HTML naar de Work-app, ook niet in namen."""
    if text is None:
        return None
    return str(text).replace("<", "‹").replace(">", "›")


def _logs(hass: HomeAssistant) -> dict[str, Any]:
    """Meldingen voor de Work-app. Kort gehouden: laatste items, ingekorte tekst."""
    from homeassistant.helpers import issue_registry as ir

    def cut(text: Any, n: int = 300) -> str:
        text = _clean(text)
        return text if len(text) <= n else text[: n - 1] + "…"

    out: dict[str, Any] = {}
    # Eigen gebeurtenissen: updates, op afstand, herstarts. v1.48.2: 800 tekens,
    # anders viel de oorzaak van een mislukte update weg (Unsuccessful w…).
    out["btechnics"] = [{"at": e.get("at"), "message": cut(e.get("message"), 800)}
                         for e in list(hass.data.get("btechnics_branding_events", []))[-50:]]
    # Reparaties (alle integraties), zoals onder Instellingen > Reparaties
    repairs: list[dict] = []
    for (domain, issue_id), issue in ir.async_get(hass).issues.items():
        if not issue.active or issue.dismissed_version:
            continue
        if len(repairs) >= 50:
            break
        repairs.append({
            "domain": _safe(domain), "issue_id": _safe(issue_id),
            "severity": str(issue.severity) if issue.severity else None,
            "translation_key": issue.translation_key,
            "placeholders": {k: cut(v, 120) for k, v in (issue.translation_placeholders or {}).items()},
            "created": issue.created.isoformat() if issue.created else None,
            "fixable": bool(issue.is_fixable),
        })
    out["repairs"] = repairs
    # Meldingen (persistent notifications)
    notes = []
    try:
        from homeassistant.components.persistent_notification import (
            _async_get_or_create_notifications,
        )
        for n in list(_async_get_or_create_notifications(hass).values())[-30:]:
            created = n.get("created_at")
            notes.append({
                "id": n.get("notification_id"), "title": cut(n.get("title"), 150),
                "message": cut(n.get("message")),
                "created": created.isoformat() if hasattr(created, "isoformat") else created,
            })
    except Exception:  # noqa: BLE001
        pass
    out["notifications"] = notes
    # Fouten en waarschuwingen uit het systeemlog
    errors = []
    try:
        handler = hass.data.get("system_log")
        for rec in handler.records.to_list() if handler else []:
            if rec.get("level") not in ("ERROR", "CRITICAL", "WARNING"):
                continue
            msg = rec.get("message")
            errors.append({
                "level": rec.get("level"), "name": _safe(rec.get("name")),
                "message": cut(msg[0] if isinstance(msg, list) and msg else msg),
                "count": rec.get("count"), "last": rec.get("timestamp"),
                "first": rec.get("first_occurred"),
            })
    except Exception:  # noqa: BLE001
        pass
    errors.sort(key=lambda e: e.get("last") or 0, reverse=True)
    out["errors"] = errors[:30]
    return out


async def async_build(hass: HomeAssistant, options: dict, reason: str) -> dict[str, Any]:
    """Het bericht dat naar de Work-app gaat."""
    from homeassistant.helpers import instance_id
    from homeassistant.loader import async_get_integration

    from . import auto_update

    try:
        integration_version = str((await async_get_integration(hass, DOMAIN)).version)
    except Exception:  # noqa: BLE001
        integration_version = None
    try:
        from homeassistant.helpers.system_info import async_get_system_info
        info = await async_get_system_info(hass)
    except Exception:  # noqa: BLE001
        info = {}
    try:
        from homeassistant.helpers.network import NoURLAvailableError, get_url
        try:
            url = get_url(hass, allow_internal=False, allow_ip=False)
        except NoURLAvailableError:
            url = None
    except Exception:  # noqa: BLE001
        url = None

    health = hass.data.get("btechnics_branding_health") or {}
    problems = sorted(set(health.get("backend", set())) | set(health.get("frontend", set())))

    tracker = auto_update._tracker(hass)  # noqa: SLF001
    reg = er.async_get(hass)
    pending: list[dict] = []
    for st in hass.states.async_all("update"):
        if st.state != "on":
            continue
        entry = reg.async_get(st.entity_id)
        latest = st.attributes.get("latest_version")
        attempts = tracker.count(st.entity_id, latest) if tracker else 0
        feats = int(st.attributes.get("supported_features", 0) or 0)
        pending.append({
            "entity_id": st.entity_id,
            "installable": bool(feats & 1),
            "backup_supported": bool(feats & 8),
            "in_progress": bool(st.attributes.get("in_progress")),
            "name": _safe(st.attributes.get("title") or st.attributes.get("friendly_name") or st.entity_id),
            "installed": _safe(st.attributes.get("installed_version")),
            "latest": _safe(latest),
            "kind": auto_update._kind(entry),  # noqa: SLF001
            "hidden": bool(entry and entry.hidden_by),
            "attempts": attempts,
            # Tijdens poging 2 nog niet mislukt
            "failed": attempts >= auto_update.MAX_ATTEMPTS and not auto_update.is_installing(hass, st.entity_id),
            # Waarom de laatste poging mislukte
            "error": (_clean(tracker.error(st.entity_id, latest)) or None) if tracker and attempts else None,
        })

    # Volledige softwarelijst (ook wat up-to-date is): HA zelf, OS,
    # Supervisor, apps (add-ons), HACS en firmware, via hun update-entiteit.
    software: list[dict] = []
    for st in hass.states.async_all("update"):
        entry = reg.async_get(st.entity_id)
        software.append({
            "entity_id": st.entity_id,
            "name": _safe(st.attributes.get("title") or st.attributes.get("friendly_name") or st.entity_id),
            "kind": auto_update._kind(entry),  # noqa: SLF001
            "installed": _safe(st.attributes.get("installed_version")),
            "latest": _safe(st.attributes.get("latest_version")),
            "up_to_date": st.state == "off",
            "available": st.state not in ("unavailable", "unknown"),
        })
    # Een update-entiteit die niet beschikbaar is: staat het toestel zelf uit
    # (alle entiteiten van dat toestel onbeschikbaar), of is er gewoon geen OTA-info?
    offline_devices: list[dict] = []
    no_ota: list[str] = []
    try:
        from homeassistant.helpers import device_registry as dr
        dreg = dr.async_get(hass)
        seen_dev: set[str] = set()
        for st in hass.states.async_all("update"):
            if st.state not in ("unavailable", "unknown"):
                continue
            entry = reg.async_get(st.entity_id)
            dev_id = entry.device_id if entry else None
            if not dev_id:
                no_ota.append(st.entity_id)
                continue
            if dev_id in seen_dev:
                # review 1.55.0: tweede update van hetzelfde toestel ook meetellen
                if not any(d.get("entity_id") and reg.async_get(d["entity_id"]) and
                           reg.async_get(d["entity_id"]).device_id == dev_id for d in offline_devices):
                    no_ota.append(st.entity_id)
                continue
            seen_dev.add(dev_id)
            others = [e.entity_id for e in er.async_entries_for_device(reg, dev_id)
                      if e.entity_id != st.entity_id and not e.disabled_by]
            states = [hass.states.get(e) for e in others]
            states = [x for x in states if x is not None]
            if states and all(x.state in ("unavailable", "unknown") for x in states):
                dev = dreg.async_get(dev_id)
                offline_devices.append({
                    "name": _safe((dev.name_by_user or dev.name) if dev else st.entity_id),
                    "entity_id": st.entity_id,
                })
            else:
                no_ota.append(st.entity_id)
    except Exception:  # noqa: BLE001
        pass
    # Eigen integraties (custom_components) met de versie uit hun manifest. Wie via
    # HACS komt, staat ook hierboven als "hacs"; hier gaat het om de code die draait.
    try:
        from homeassistant.loader import async_get_custom_components
        customs = await async_get_custom_components(hass)
        for domain, integ in sorted(customs.items()):
            name = _safe(integ.name)
            software.append({
                "entity_id": None, "name": name, "kind": "custom", "domain": domain,
                "installed": _safe(str(integ.version) if integ.version else None),
                "latest": None, "up_to_date": None, "available": True,
            })
    except Exception:  # noqa: BLE001
        pass
    software.sort(key=lambda x: (_SOFT_ORDER.get(x["kind"], 9), str(x["name"]).lower()))

    skipped_list = [
        {"entity_id": s.entity_id,
         "name": _safe(s.attributes.get("title") or s.attributes.get("friendly_name") or s.entity_id),
         "skipped_version": _safe(s.attributes.get("skipped_version"))}
        for s in hass.states.async_all("update") if s.attributes.get("skipped_version")
    ]
    last = hass.data.get("btechnics_branding_update_last")
    from . import users
    user_list = None
    if options.get(users.CONF_REMOTE_USERS, False):
        try:
            user_list = [{**u, "name": _safe(u.get("name")), "username": _safe(u.get("username"))}
                         for u in await users.async_list(hass)]
        except Exception:  # noqa: BLE001
            user_list = None
    rollen_blok = None
    if options.get(users.CONF_REMOTE_USERS, False):
        from . import roles
        try:
            rollen_blok = await roles.async_status(hass)
            for p in rollen_blok["panels"]:
                p["title"] = _safe(p["title"])
        except Exception:  # noqa: BLE001
            rollen_blok = None
    from . import toegang
    toegang_blok = await toegang.async_status(hass, options)
    from . import desktop
    try:
        desktop_apps = [{**a, "naam": _safe(a.get("naam"))} for a in await desktop.async_list(hass)]
    except Exception:  # noqa: BLE001
        desktop_apps = None
    return {
        "rollen": rollen_blok,
        "desktop_apps": desktop_apps,
        # Deurtoegang (btechnics_toegang), enkel als de optie aan staat
        **({"toegang": toegang_blok} if toegang_blok is not None else {}),
        "logs": _logs(hass),
        "users": user_list,
        "schema": SCHEMA_VERSION,
        "instance_id": await instance_id.async_get(hass),
        "name": _safe(hass.config.location_name),
        "url": url,
        "reason": reason,
        "sent_at": dt_util.utcnow().isoformat(),
        "versions": {
            "integration": integration_version,
            "home_assistant": HA_VERSION,
            "installation_type": info.get("installation_type"),
            "os": info.get("os_name"),
            "os_version": info.get("os_version"),
        },
        "branding": {"ok": not problems, "problems": problems},
        # Bediening op afstand (remote.py)
        "remote": {
            "enabled": bool(options.get("remote_control", True)),
            "users": bool(options.get("remote_users", False)),
            "toegang": bool(options.get("remote_toegang", False)),
            # Gebruikers, rollen, deuren en update-instellingen vragen een bevestiging (bevestiging.py)
            "ondertekening": 1,
            "last_poll": _deep((hass.data.get("btechnics_branding_remote") or {}).get("last")),
        },
        "auto_update": {
            "enabled": bool(options.get(auto_update.CONF_ENABLED, False)),
            "time": options.get(auto_update.CONF_TIME, auto_update.DEFAULT_TIME),
            "categories": list(options.get(auto_update.CONF_CATEGORIES, auto_update.DEFAULT_CATEGORIES)),
            "backup": bool(options.get(auto_update.CONF_BACKUP, True)),
            "last_run": _deep(last),
            # Herstart na een HACS update op afstand, uitgesteld tot de nacht
            "restart_planned": auto_update.deferred_restart(hass),
        },
        "software": software,
        # Toestellen die offline zijn (alle entiteiten onbeschikbaar) en
        # update-entiteiten die enkel geen OTA-info hebben (toestel werkt wel)
        "offline_devices": offline_devices,
        "updates_without_ota": len(no_ota),
        "updates": {
            "pending": pending,
            "failed": [p for p in pending if p["failed"]],
            "skipped": skipped_list,
        },
    }


async def async_send(hass: HomeAssistant, options: dict, reason: str) -> dict[str, Any]:
    """Verstuur de status. Geeft het resultaat terug (ook voor de service en diagnose)."""
    token = (options.get(CONF_TOKEN) or "").strip()
    url = (options.get(CONF_URL) or DEFAULT_URL).strip()
    result: dict[str, Any] = {"at": dt_util.utcnow().isoformat(), "reason": reason, "url": url}
    if not token:
        result.update(ok=False, error="geen sleutel ingevuld")
        _state(hass)["last"] = result
        return result
    from .config_flow import _status_url_ok
    if not _status_url_ok(url):
        result.update(ok=False, error="adres niet toegelaten (https verplicht)")
        _state(hass)["last"] = result
        return result
    payload = await async_build(hass, options, reason)
    try:
        session = async_get_clientsession(hass)
        async with asyncio.timeout(_TIMEOUT_S):
            async with session.post(
                url, json=payload,
                headers={"Authorization": f"Bearer {token}", "User-Agent": f"btechnics-iot/{payload['versions']['integration']}"},
                allow_redirects=False,
            ) as resp:
                result["http"] = resp.status
                result["ok"] = 200 <= resp.status < 300
                if not result["ok"]:
                    result["error"] = (await resp.text())[:200]
    except Exception as err:  # noqa: BLE001
        result.update(ok=False, error=str(err) or type(err).__name__)
    if not result.get("ok"):
        _LOGGER.warning("BT status naar Btechnics niet gelukt: %s", result.get("error") or result.get("http"))
    _state(hass)["last"] = result
    return result


@callback
def async_request_send(hass: HomeAssistant, get_options, reason: str) -> None:
    """Binnen enkele seconden versturen; meerdere aanvragen worden samengevoegd."""
    st = _state(hass)
    st["reasons"].add(reason)
    if st["pending"] is not None:
        return

    async def _go(_now) -> None:
        st["pending"] = None
        reasons = ",".join(sorted(st["reasons"])) or reason
        st["reasons"] = set()
        await async_send(hass, get_options(), reasons)

    st["pending"] = async_call_later(hass, _DEBOUNCE_S, _go)


async def async_setup(hass: HomeAssistant, get_options) -> None:
    """Elk uur versturen, en meteen als er iets verandert."""
    async_teardown(hass)
    st = _state(hass)

    async def _hourly(_now) -> None:
        await async_send(hass, get_options(), "uur")

    @callback
    def _changed(reason: str = "wijziging") -> None:
        async_request_send(hass, get_options, reason)

    st["unsubs"] = [
        async_track_time_interval(hass, _hourly, _INTERVAL),
        async_dispatcher_connect(hass, SIGNAL_CHANGED, _changed),
    ]
    async_request_send(hass, get_options, "start")


@callback
def async_teardown(hass: HomeAssistant) -> None:
    st = _state(hass)
    for unsub in st["unsubs"]:
        unsub()
    st["unsubs"] = []
    if st["pending"] is not None:
        st["pending"]()
        st["pending"] = None


def register_services(hass: HomeAssistant, get_options) -> None:
    """Service om de status meteen te versturen (en te bekijken wat er verstuurd wordt)."""
    if hass.services.has_service(DOMAIN, "send_status"):
        return
    from homeassistant.core import ServiceCall, SupportsResponse
    from homeassistant.helpers.service import async_register_admin_service

    async def _send(call: ServiceCall) -> dict:
        options = get_options()
        result = await async_send(hass, options, "manueel")
        return {"resultaat": result, "bericht": await async_build(hass, options, "manueel")}

    # Enkel beheerders (het antwoord toont de instellingen van Btechnics)
    async_register_admin_service(hass, DOMAIN, "send_status", _send, supports_response=SupportsResponse.OPTIONAL)
