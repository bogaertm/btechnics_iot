"""Test Marktplaats update (v1.55.0), kopie van de nep-HACS met platform marketplace."""

from types import SimpleNamespace

from homeassistant.components.update import UpdateEntity, UpdateEntityFeature
from homeassistant.core import SupportsResponse


class _Repo:
    def __init__(self, hass, ent, full_name, rid):
        self.hass, self.ent = hass, ent
        self.data = SimpleNamespace(id=rid, full_name=full_name)

    async def update_repository(self, ignore_issues=False, force=False):
        st = self.hass.data["bt_fake_hacs"]
        st["refreshes"] += 1
        if st["bump"] and self.ent is not None:
            self.ent._attr_latest_version = "v1.1.0"


class _Coord:
    def __init__(self, ent):
        self.ent = ent

    def async_update_listeners(self):
        self.ent.async_write_ha_state()


async def async_setup_entry(hass, entry, async_add_entities):
    ent = FakeHacsUpdate()
    derden = FakeDerdenUpdate()
    async_add_entities([ent, derden])
    hass.data["bt_fake_hacs"] = {"refreshes": 0, "bump": False}
    custom = _Repo(hass, ent, "bogaertm/test_hacs_integratie", "111")
    default = _Repo(hass, None, "hacs/default_repo", "222")

    async def _write():
        return None

    # Zelfde vorm als MarketplaceManager: list_installed i.p.v. list_downloaded
    entry.runtime_data.repositories = SimpleNamespace(
        list_installed=[custom, default],
        is_default=lambda rid: rid == "222",
    )
    entry.runtime_data.data = SimpleNamespace(async_write=_write)
    entry.runtime_data.coordinators = {"integration": _Coord(ent)}

    async def _nieuw(call):
        ent._attr_latest_version = "v1.1.0"
        ent.async_write_ha_state()

    async def _bij_verversen(call):
        hass.data["bt_fake_hacs"]["bump"] = True

    async def _derden(call):
        derden._attr_latest_version = call.data["versie"]
        derden.async_write_ha_state()

    async def _teller(call):
        return {"refreshes": hass.data["bt_fake_hacs"]["refreshes"]}

    hass.services.async_register("marketplace", "test_nieuwe_versie", _nieuw)
    hass.services.async_register("marketplace", "test_bij_verversen", _bij_verversen)
    hass.services.async_register("marketplace", "test_derden", _derden)
    hass.services.async_register("marketplace", "test_teller", _teller, supports_response=SupportsResponse.ONLY)


class FakeHacsUpdate(UpdateEntity):
    _attr_unique_id = "fake_hacs_integratie"
    _attr_name = "Test HACS integratie"
    _attr_title = "Test HACS integratie"
    _attr_installed_version = "v1.0.0"
    _attr_latest_version = "v1.0.0"
    _attr_release_url = "https://github.com/bogaertm/test_hacs_integratie/releases/v1.1.0"
    _attr_supported_features = UpdateEntityFeature.INSTALL

    async def async_install(self, version, backup, **kwargs):
        self._attr_installed_version = self._attr_latest_version
        self.async_write_ha_state()


class FakeDerdenUpdate(FakeHacsUpdate):
    _attr_unique_id = "fake_hacs_derden"
    _attr_name = "Test HACS derden"
    _attr_title = "Test HACS derden"
    _attr_release_url = "https://github.com/iemand/kaart/releases/v1.1.0"
