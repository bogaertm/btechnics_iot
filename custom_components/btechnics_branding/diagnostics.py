"""Diagnose downloaden.

Instellingen > Apparaten en diensten > Btechnics IOT > drie puntjes >
Diagnose downloaden. Handig bij support: alles wat de integratie weet in een
bestand, zonder sleutel.
"""
from __future__ import annotations

import re
from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from . import auto_update, status

# De teksten bevatten vaak de naam of het adres van de klant
TO_REDACT = {status.CONF_TOKEN, "login_text", "sidebar_text"}


def _summary(msg: dict) -> dict:
    """Diagnose komt soms in publieke issues; geen gebruikers, adres of logs."""
    msg = dict(msg)
    msg.pop("instance_id", None)
    msg["url"] = "**REDACTED**" if msg.get("url") else None
    users = msg.pop("users", None)
    msg["users"] = f"{len(users)} gebruikers" if isinstance(users, list) else None
    logs = msg.pop("logs", None) or {}
    msg["logs"] = {k: f"{len(v)} items" for k, v in logs.items() if isinstance(v, list)}
    # Ook geen IP-adressen, computernamen, deuren, personen of rollen
    apps = msg.pop("desktop_apps", None)
    msg["desktop_apps"] = f"{len(apps)} apps" if isinstance(apps, (list, dict)) else None
    if "toegang" in msg:
        msg["toegang"] = "**REDACTED**" if msg.get("toegang") else None
    if "rollen" in msg:
        msg["rollen"] = "**REDACTED**" if msg.get("rollen") else None
    msg["name"] = "**REDACTED**" if msg.get("name") else None
    # Toestelnamen verraden vaak een kamer of persoon
    msg["offline_devices"] = f"{len(msg.get('offline_devices') or [])} toestellen"
    return msg


def _hide_devices(hass: HomeAssistant, obj: Any, extra: set[str]) -> Any:
    """Namen en entity_id's van toestellen vervangen door toestel_1, toestel_2, ...

    extra: entity_id's die wij onthouden, ook van toestellen die al verwijderd zijn.
    """
    reg = er.async_get(hass)
    ids: dict[str, str] = {}
    names: dict[str, str] = {}
    known = {st.entity_id: st for st in hass.states.async_all("update")}
    for i, eid in enumerate(sorted(known.keys() | extra), 1):
        if auto_update._kind(reg.async_get(eid)) != "firmware":  # noqa: SLF001
            continue
        ids[eid] = names[eid] = f"toestel_{i}"
        attrs = known[eid].attributes if eid in known else {}
        for name in (attrs.get("title"), attrs.get("friendly_name")):
            # Zoals _clean en _safe ze doorgeven; heel korte namen zouden gewone tekst raken
            if name and len(str(name)) > 2:
                for form in (str(name), status._safe(name), status._clean(name)):  # noqa: SLF001
                    names.setdefault(form, ids[eid])
    if not names:
        return obj
    pattern = re.compile(
        r"(?<!\w)(?:" + "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True)) + r")(?!\w)")

    def walk(o: Any) -> Any:
        if isinstance(o, str):
            return pattern.sub(lambda m: names[m.group(0)], o)
        if isinstance(o, (list, tuple)):
            return [walk(x) for x in o]
        if isinstance(o, dict):
            # Van de sleutels enkel de entity_id's: een toestel kan ook "name" heten
            return {ids.get(k, k): walk(v) for k, v in o.items()}
        return o

    return walk(obj)


async def async_get_config_entry_diagnostics(hass: HomeAssistant, entry) -> dict[str, Any]:
    options = dict(entry.options)
    tracker = auto_update._tracker(hass)  # noqa: SLF001
    health = hass.data.get("btechnics_branding_health") or {}
    data = {
        "instellingen": async_redact_data(options, TO_REDACT),
        "zelfcontrole": {
            "backend": sorted(health.get("backend", set())),
            "frontend": sorted(health.get("frontend", set())),
        },
        "automatische_updates": {
            "laatste_run": status._deep(hass.data.get("btechnics_branding_update_last")),  # noqa: SLF001
            "pogingen": status._deep(tracker.attempts) if tracker else None,  # noqa: SLF001
            "door_ons_verborgen": sorted(tracker.hidden) if tracker else None,
        },
        "op_afstand": status._deep((hass.data.get("btechnics_branding_remote") or {}).get("last")),  # noqa: SLF001
        "status_naar_btechnics": {
            "laatste": status._deep((hass.data.get("btechnics_branding_status") or {}).get("last")),  # noqa: SLF001
            "bericht": _summary(await status.async_build(hass, options, "diagnose")),
        },
    }
    extra = set(tracker.attempts) | set(tracker.hidden) if tracker else set()
    return _hide_devices(hass, data, extra)
