"""Enkel voor tests (HA 2026.11+): nabootsing van de ingebouwde Marktplaats.

Net als de echte: een config entry met de beheerder in runtime_data, en de
update-entiteit op het platform marketplace.
"""
from types import SimpleNamespace

DOMAIN = "marketplace"


async def async_setup(hass, config):
    hass.async_create_task(
        hass.config_entries.flow.async_init(DOMAIN, context={"source": "import"}, data={})
    )
    return True


async def async_setup_entry(hass, entry):
    entry.runtime_data = SimpleNamespace(warning_acceptances={"test": 1})
    await hass.config_entries.async_forward_entry_setups(entry, ["update"])
    return True
