"""Download-once disk cache shared by every baker that reads a web source.

Bakes must be repeatable offline: each remote file (DEM / imagery tile,
bathymetry coverage) is fetched once into ``theaters/.bake_cache/<source>/``
(git-ignored) and read from there on every later run. Writes are atomic
(unique temp name + rename), so parallel fetchers and interrupted runs never
leave a truncated file behind.

    from bake_cache import cached_get, cache_path
    body = cached_get(url, cache_path("terrarium", z, x, f"{y}.png"),
                      user_agent="falcon-infinite-dem-baker/1.2")

OSM data is not fetched here: it comes from the Geofabrik .osm.pbf extracts
(scripts/osm_pbf.py --download, read through scripts/osm_local.py).
"""

import os
import threading
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_ROOT = os.path.join(ROOT, "theaters", ".bake_cache")


def cache_path(source, *parts):
    """theaters/.bake_cache/<source>/<parts...> (parts are str()-ed)."""
    return os.path.join(CACHE_ROOT, str(source), *(str(p) for p in parts))


def cached_get(url, path, *, user_agent="falcon-infinite-baker/1.0", accept=None,
               timeout=30, retries=4, validate=None, offline=None):
    """Bytes of `url`, served from `path` when cached, else downloaded to it.

    `validate(body)` may raise to reject a bad response (it is then retried
    and never cached). With offline=True (or FALCON_BAKE_OFFLINE=1) a cache
    miss raises instead of touching the network.
    """
    if os.path.exists(path) and os.path.getsize(path) > 0:
        with open(path, "rb") as f:
            return f.read()
    if offline is None:
        offline = os.environ.get("FALCON_BAKE_OFFLINE") == "1"
    if offline:
        raise RuntimeError(f"offline bake: {path} is not cached ({url})")
    headers = {"User-Agent": user_agent}
    if accept:
        headers["Accept"] = accept
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read()
            if not body:
                raise ValueError("empty response body")
            if validate is not None:
                validate(body)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.part"
            with open(tmp, "wb") as f:
                f.write(body)
            os.replace(tmp, path)
            return body
        except Exception as err:  # noqa: BLE001 - retry any transport failure
            last_err = err
            time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"failed to fetch {url}: {last_err}")
