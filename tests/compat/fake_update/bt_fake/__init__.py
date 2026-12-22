"""Enkel voor tests: update entiteiten die slagen of altijd mislukken, en eigen HTML-pagina's."""

import gzip

from aiohttp import web

from homeassistant.components.http import HomeAssistantView


class _Pagina(HomeAssistantView):
    """Een pagina van een andere integratie, met eigen headers en een cookie."""

    requires_auth = False

    def __init__(self, url, name, csp):
        self.url, self.name, self.csp = url, name, csp

    async def get(self, request):
        resp = web.Response(
            text="<!doctype html><html><head><title>Portaal</title></head><body>hallo</body></html>",
            content_type="text/html",
            headers={"Cache-Control": "no-store", "X-Eigen": "1", "ETag": '"oud"',
                     **({"Content-Security-Policy": "default-src 'none'"} if self.csp else {})},
        )
        resp.set_cookie("sessie", "abc", httponly=True)
        return resp


class _Rauw(HomeAssistantView):
    """HTML die niet als utf-8 te lezen is: een andere tekenset of al gecomprimeerd."""

    requires_auth = False
    url = "/bt_test_rauw/{soort}"
    name = "bt_test:rauw"

    async def get(self, request, soort):
        html = "<html><head><title>Één</title></head><body>hallo</body></html>"
        if soort == "gzip":
            return web.Response(body=gzip.compress(html.encode()),
                                headers={"Content-Type": "text/html; charset=utf-8", "Content-Encoding": "gzip"})
        body = html.encode("latin-1")
        return web.Response(body=body, headers={
            "Content-Type": "text/html; charset=iso-8859-1" if soort == "latin" else "text/html"})


async def async_setup(hass, config):
    hass.http.register_view(_Pagina("/bt_test_pagina", "bt_test:pagina", False))
    hass.http.register_view(_Pagina("/bt_test_csp", "bt_test:csp", True))
    hass.http.register_view(_Rauw())
    return True
