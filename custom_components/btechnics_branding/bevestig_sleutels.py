"""Publieke gegevens van de bevestigingspagina (bevestiging.py).

Hier staat niets geheims: met een publieke sleutel kan je enkel nakijken, niet
ondertekenen. Een sleutel vervangen gebeurt met een nieuwe versie van Btechnics IOT.
Is SLEUTELS leeg, dan wordt elke opdracht die een bevestiging vraagt geweigerd.
"""
from __future__ import annotations

ORIGIN = "https://btechnics-bevestigen.github.io"
RP_ID = "btechnics-bevestigen.github.io"  # hetzelfde adres zonder https://

# id van de passkey (base64url) -> publieke sleutel (SPKI, base64url)
SLEUTELS: dict[str, str] = {
    "lhh0amVyohATd2s2O9cPDWwhAPdIw95OQxZVd0oZnN_JO5L0aUogLCuVZOejvLcEwrJcQQ":
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE-WNCeFABYLXsqGzQe3GBQgTw9ke1KjxXMr99aBMSYoQLjyJk2WDcvUqCCgHTV0dRVOIsZ_iOR6SA-lMGj5joow",
}
