"""Config flow van de nep-Marktplaats (enkel voor tests)."""
from homeassistant import config_entries


class FakeMarketplaceFlow(config_entries.ConfigFlow, domain="marketplace"):
    VERSION = 1

    async def async_step_import(self, data):
        await self.async_set_unique_id("nep")
        self._abort_if_unique_id_configured()
        return self.async_create_entry(title="Nep-Marktplaats", data={})
