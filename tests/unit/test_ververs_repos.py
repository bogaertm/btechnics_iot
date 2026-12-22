"""Unit test: eigen repositories verversen in de Marktplaats (HA 2026.11+) en in HACS.

Draai in de HA image:
docker run --rm -v "$PWD:/w" -w /w -e PYTHONPATH=/w --entrypoint python3 ghcr.io/home-assistant/home-assistant:stable tests/unit/test_ververs_repos.py
"""
import asyncio
import sys
from types import SimpleNamespace as NS

import custom_components.btechnics_branding.auto_update as au

fails = []


def check(naam, ok, extra=""):
    print("OK  " if ok else "FOUT", naam, "" if ok else extra)
    if not ok:
        fails.append(naam)


class Repo:
    def __init__(self, rid, fout=None, plat=False):
        self.data = NS(id=rid, full_name=f"repo/{rid}")
        self.fout, self.plat, self.unreachable, self.keer = fout, plat, False, 0

    async def update_repository(self, ignore_issues=False, force=False):
        self.keer += 1
        self.unreachable = self.plat
        if self.fout:
            raise self.fout


def winkel(lijst, repos):
    st = NS(geschreven=0, gemeld=0)

    async def write():
        st.geschreven += 1

    def meld():
        st.gemeld += 1

    obj = NS(repositories=NS(**{lijst: repos}, is_default=lambda rid: rid == "standaard"),
             data=NS(async_write=write), coordinators={"integration": NS(async_update_listeners=meld)})
    return obj, st


def ververs(marktplaats=None, hacs=None):
    entries = [NS(runtime_data=marktplaats)] if marktplaats else []
    hass = NS(data={"hacs": hacs} if hacs else {},
              config_entries=NS(async_loaded_entries=lambda d: entries if d == "marketplace" else []))
    return asyncio.run(au.async_refresh_custom_repos(hass))


for naam, lijst, sleutel in (("Marktplaats", "list_installed", "marktplaats"), ("HACS", "list_downloaded", "hacs")):
    eigen, std = Repo("eigen"), Repo("standaard")
    obj, st = winkel(lijst, [eigen, std])
    out = ververs(**{sleutel: obj})
    check(f"{naam}: enkel eigen repository ververst", eigen.keer == 1 and std.keer == 0 and out == {"ververst": ["repo/eigen"], "fouten": []}, str(out))
    check(f"{naam}: bewaard en update-entiteiten verwittigd", st.geschreven == 1 and st.gemeld == 1, str(st))

obj, _ = winkel("list_installed", [Repo("a", fout=RuntimeError("limiet")), Repo("b", plat=True), Repo("c")])
out = ververs(marktplaats=obj)
check("Fout of onbereikbaar GitHub houdt de rest niet tegen", out["ververst"] == ["repo/c"] and len(out["fouten"]) == 2, str(out))
check("Geen Marktplaats en geen HACS: niets doen", ververs() == {"ververst": [], "fouten": []})
check("Marktplaats anders opgebouwd: fout gemeld, geen crash", len(ververs(marktplaats=NS())["fouten"]) == 1)



# Om de 12 uur zoeken
async def reeks():
    gepland, gestopt = [], []

    def later(hass, wacht, fn):
        item = (wacht, fn)
        gepland.append(item)
        return lambda: gestopt.append(item)

    echt, au.async_call_later = au.async_call_later, later
    try:
        eigen = Repo("eigen")
        obj, _ = winkel("list_installed", [eigen])
        hass = NS(data={}, config_entries=NS(async_loaded_entries=lambda d: [NS(runtime_data=obj)]))
        au.async_start_polling(hass)
        check("Zoeken: eerste keer 10 minuten na de start", [w for w, _ in gepland] == [au.timedelta(minutes=10)] and eigen.keer == 0)
        await gepland[-1][1](None)
        check("Zoeken: daarna om de 12 uur", gepland[-1][0] == au.timedelta(hours=12) and eigen.keer == 1, str((gepland, eigen.keer)))
        uur = lambda: gepland[-1][0] / au.timedelta(hours=1)
        async with au._lock(hass):
            await gepland[-1][1](None)
        check("Zoeken: niet tijdens een run, een uur later opnieuw", eigen.keer == 1 and uur() == 1, str((eigen.keer, uur())))

        bezig, meest, gewoon = 0, 0, eigen.update_repository

        async def traag(**kw):
            nonlocal bezig, meest
            bezig += 1
            meest = max(meest, bezig)
            await asyncio.sleep(0.05)
            bezig -= 1
            await gewoon(**kw)

        eigen.update_repository = traag
        await asyncio.gather(au.async_refresh_custom_repos(hass), gepland[-1][1](None))
        check("Zoeken: nooit twee verversingen tegelijk", eigen.keer == 3 and meest == 1, str((eigen.keer, meest)))

        eigen.fout = RuntimeError("GitHub")
        wachten = []
        for _ in range(6):
            await gepland[-1][1](None)
            wachten.append(uur())
        check("Zoeken: bij een fout vroeger opnieuw, telkens trager", wachten == [1, 2, 4, 8, 12, 12], str(wachten))
        lopend = asyncio.create_task(gepland[-1][1](None))
        await asyncio.sleep(0.01)
        au.async_stop_polling(hass)
        aantal = len(gepland)
        await lopend
        check("Zoeken: gestopt tijdens het zoeken blijft gestopt", len(gepland) == aantal and au._DATA_POLL not in hass.data)
        eigen.fout = None
        au.async_start_polling(hass)
        eerste = gepland[-1]
        au.async_start_polling(hass)
        check("Zoeken: twee keer starten geeft een reeks", eerste in gestopt and gepland[-1] not in gestopt)
        await gepland[-1][1](None)
        check("Zoeken: gelukt, terug om de 12 uur", uur() == 12, str(uur()))
        au.async_stop_polling(hass)
        check("Zoeken: stopt bij uitschakelen", gepland[-1] in gestopt and au._DATA_POLL not in hass.data)
    finally:
        au.async_call_later = echt


asyncio.run(reeks())

print("RESULTAAT", "FOUTEN: " + ", ".join(fails) if fails else "ALLES OK")
sys.exit(1 if fails else 0)
