#!/usr/bin/env python3
"""Bake the naked-eye star catalogue for the sky: public/media/stars.bin.

Source: Yale Bright Star Catalogue, 5th revised ed. (BSC5, Hoffleit & Warren
1991), public domain. Downloaded once and cached under
theaters/.bake_cache/stars/ (never re-downloaded while present). If the Harvard
mirror is unreachable, the VizieR V/50 copy of the same fixed-width file is used.

Output (little-endian float32, 16 bytes per star, HR order):
    [raDeg (J2000), decDeg (J2000), vmag, bv]
Only stars with Vmag <= 6.5 are kept (~8400 stars, ~135 KB). Entries without a
visual magnitude are dropped; entries without B-V keep bv = 0.6 (neutral).
Sidecar: public/media/stars_meta.json {count, epoch, fields, source, licence}.

    python3 scripts/bake_stars.py
"""

import array
import gzip
import json
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(ROOT, "theaters", ".bake_cache", "stars")
CACHE_FILE = os.path.join(CACHE_DIR, "bsc5.dat.gz")
OUT_BIN = os.path.join(ROOT, "public", "media", "stars.bin")
OUT_META = os.path.join(ROOT, "public", "media", "stars_meta.json")

URLS = [
    "http://tdc-www.harvard.edu/catalogs/bsc5.dat.gz",
    "https://cdsarc.u-strasbg.fr/ftp/cats/V/50/catalog.gz",
]
VMAG_LIMIT = 6.5
BV_DEFAULT = 0.6  # used where the catalogue gives no colour index
USER_AGENT = "falcon-infinite-bake/1.0"


def _download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read()
    tmp = dest + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, dest)


def _load_raw():
    """Return the decompressed fixed-width catalogue text (cached on disk)."""
    if not os.path.exists(CACHE_FILE):
        os.makedirs(CACHE_DIR, exist_ok=True)
        last_err = None
        for url in URLS:
            try:
                print(f"downloading {url}")
                _download(url, CACHE_FILE)
                break
            except Exception as e:  # noqa: BLE001 - try the next mirror
                last_err = e
                print(f"  failed: {e}")
        else:
            sys.exit(f"could not download BSC5 from any mirror: {last_err}")
    with open(CACHE_FILE, "rb") as f:
        raw = f.read()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return raw.decode("ascii", errors="replace").splitlines()


def _field(line, a, b):
    """1-based inclusive column slice (BSC5 ReadMe convention)."""
    return line[a - 1:b].strip()


def _parse(lines):
    stars = []
    named = {}
    for line in lines:
        if len(line) < 110:
            continue
        hr = _field(line, 1, 4)
        if not hr.isdigit():
            continue
        try:
            rah = int(_field(line, 76, 77))
            ram = int(_field(line, 78, 79))
            ras = float(_field(line, 80, 83))
            sign = _field(line, 84, 84)
            ded = int(_field(line, 85, 86))
            dem = int(_field(line, 87, 88))
            des = int(_field(line, 89, 90))
            vtxt = _field(line, 103, 107)
            bvtxt = _field(line, 110, 114)
        except ValueError:
            continue
        if not vtxt:
            continue  # no visual magnitude (novae, clusters, galaxies)
        vmag = float(vtxt)
        if vmag > VMAG_LIMIT:
            continue
        # ~3% of the bright stars have no B-V; keep them as neutral white.
        bv = float(bvtxt) if bvtxt else BV_DEFAULT
        ra = (rah + ram / 60.0 + ras / 3600.0) * 15.0
        dec = ded + dem / 60.0 + des / 3600.0
        if sign == "-":
            dec = -dec
        stars.append((ra, dec, vmag, bv))
        name = _field(line, 5, 14)
        if name:
            named[int(hr)] = name
    return stars, named


def _sanity(stars):
    """Fail loudly if the column offsets are wrong: check Vega and Sirius."""
    def near(ra, dec):
        return min(
            (s for s in stars),
            key=lambda s: (s[0] - ra) ** 2 + (s[1] - dec) ** 2,
        )
    vega = near(279.23, 38.78)
    sirius = near(101.29, -16.72)
    if abs(vega[2] - 0.03) > 0.1 or abs(vega[0] - 279.23) > 0.05:
        sys.exit(f"sanity check failed: Vega entry {vega}")
    if abs(sirius[2] + 1.46) > 0.1 or abs(sirius[0] - 101.29) > 0.05:
        sys.exit(f"sanity check failed: Sirius entry {sirius}")


def main():
    lines = _load_raw()
    stars, _named = _parse(lines)
    # BSC5 holds 9110 entries in total; Vmag <= 6.5 keeps ~8400 of them.
    if not (8200 <= len(stars) <= 8600):
        sys.exit(f"unexpected star count {len(stars)} (expected ~8400 at Vmag <= 6.5)")
    _sanity(stars)

    arr = array.array("f")
    for ra, dec, vmag, bv in stars:
        arr.extend((ra, dec, vmag, bv))
    if sys.byteorder != "little":
        arr.byteswap()
    os.makedirs(os.path.dirname(OUT_BIN), exist_ok=True)
    with open(OUT_BIN, "wb") as f:
        f.write(arr.tobytes())

    meta = {
        "count": len(stars),
        "epoch": "J2000",
        "fields": ["raDeg", "decDeg", "vmag", "bv"],
        "encoding": "float32 little-endian, 4 floats per star, stride 16 bytes",
        "vmagLimit": VMAG_LIMIT,
        "bvDefault": BV_DEFAULT,
        "source": "Yale Bright Star Catalogue, 5th revised ed. (BSC5), "
                  "Hoffleit & Warren 1991 (VizieR V/50)",
        "licence": "Public domain (US government / Yale catalogue data)",
    }
    with open(OUT_META, "w") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    print(f"wrote {OUT_BIN}: {len(stars)} stars, {os.path.getsize(OUT_BIN)} bytes")


if __name__ == "__main__":
    main()
