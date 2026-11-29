#!/usr/bin/env python3
"""Condition the baked DEM tiers against the OSM coast SDF (task C3).

The coastline is OSM. The DEM tiers disagree with it in two ways:
  * fake land: sea texels with DEM height > 0 (north of Piran, Trieste harbour
    piers, reclaimed areas) -> the water shader shows pale "shoal" blobs;
  * fake sea: real land texels with DEM height <= 0 near the shore.

For every DEM texel inside the coast SDF box (public/media/vipava_water_meta.json
"coast") the signed distance d (metres, +land / -sea, clamped to +-rangeM) is
sampled bilinearly at the texel position and:

  * d < -(texel size / 2)  -> sea: height = SEA_LEVEL (0 m) exactly.
  * d > +(texel size / 2) and height <= 0.3 m -> land: height = max(h, 0.5 m).
  * anything in between is left alone.

Encoding (src/world/dem/heightmap.js, scripts/bake_vipava.py):
    v = clamp(round((h - offset) * scale), 0, 65535), offset = -200, scale = 16
    stored as 16-bit RG in an 8-bit RGB PNG: R = v >> 8, G = v & 255.
    The runtime maps texel i to x = xMin + i / (W - 1) * span (corner-aligned),
    so the texel positions used here follow the same convention. The SDF uses
    the uv convention of the water shader (texel centre = uv * W - 0.5).

Properties:
  * Idempotent: sea texels already at 0 m and land texels already >= 0.5 m are
    not counted or rewritten, so a second run changes nothing.
  * Edit-safe: vipava_edits.json stores height *deltas* that terrain_edits.js adds
    on top of the baked DEM, so conditioning the base tiers keeps edit replay
    intact. Nothing in the edits file is read or rewritten here.
  * The original PNGs are copied once to .temp/dem_backup/ (never overwritten).

Usage:
    python3 scripts/condition_coast_dem.py            # condition the tiers in place
    python3 scripts/condition_coast_dem.py --check    # read-only sanity check
Pure Python + Pillow (no numpy).
"""

import argparse
import json
import math
import os
import shutil
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "public", "media")
BACKUP = os.path.join(ROOT, ".temp", "dem_backup")

LAND_MIN_H = 0.5      # land texels are lifted to at least this height (m)
LAND_MAX_H = 0.3      # ...but only if they are at or below this height (m)


def load_json(name):
    with open(os.path.join(MEDIA, name), "r", encoding="utf-8") as fh:
        return json.load(fh)


def encode_height(h, offset, scale):
    v = int(round((h - offset) * scale))
    return min(max(v, 0), 65535)


def decode_v(hi, lo):
    return hi * 256 + lo


class CoastSDF:
    """Bilinear sampler over the 16-bit RG coast SDF (d metres, +land / -sea)."""

    def __init__(self, path, meta):
        img = Image.open(path).convert("RGBA")
        self.w, self.h = img.size
        self.raw = img.tobytes()  # RGBA, row 0 = zMin (north)
        self.x0, self.x1 = meta["xMin"], meta["xMax"]
        self.z0, self.z1 = meta["zMin"], meta["zMax"]
        self.range_m = float(meta["rangeM"])

    def _d_at(self, col, row):
        o = (row * self.w + col) * 4
        v = decode_v(self.raw[o], self.raw[o + 1])
        return v / 65535.0 * 2.0 * self.range_m - self.range_m

    def d(self, x, z):
        u = (x - self.x0) / (self.x1 - self.x0) * self.w - 0.5
        v = (z - self.z0) / (self.z1 - self.z0) * self.h - 0.5
        u = min(max(u, 0.0), self.w - 1.0)
        v = min(max(v, 0.0), self.h - 1.0)
        c0 = int(math.floor(u))
        r0 = int(math.floor(v))
        c1 = min(c0 + 1, self.w - 1)
        r1 = min(r0 + 1, self.h - 1)
        fx = u - c0
        fy = v - r0
        top = self._d_at(c0, r0) + (self._d_at(c1, r0) - self._d_at(c0, r0)) * fx
        bot = self._d_at(c0, r1) + (self._d_at(c1, r1) - self._d_at(c0, r1)) * fx
        return top + (bot - top) * fy


def tier_specs(base_meta, coast_meta):
    """DEM tiers as (label, file, bounds, grid-from-image). Mirrors loadVipavaDEM()."""
    half = float(base_meta.get("sizeM", 100000.0)) * 0.5
    base = dict(label="base", file="vipava_dem.png",
                xMin=-half, xMax=half, zMin=-half, zMax=half)
    hd_m = base_meta["hd"]
    hd = dict(label="hd", file="vipava_dem_hd.png",
              xMin=hd_m["xMin"], xMax=hd_m["xMax"], zMin=hd_m["zMin"], zMax=hd_m["zMax"])
    mac_m = base_meta["macro"]
    macro = dict(label="macro", file="vipava_dem_macro.png",
                 xMin=mac_m["xMin"], xMax=mac_m["xMax"], zMin=mac_m["zMin"], zMax=mac_m["zMax"])
    return [base, hd, macro]


def box_overlaps(t, box):
    return not (t["xMax"] < box["xMin"] or t["xMin"] > box["xMax"]
                or t["zMax"] < box["zMin"] or t["zMin"] > box["zMax"])


def condition(sdf, tiers, box, offset, scale, dry_run):
    sea_v = encode_height(0.0, offset, scale)
    land_v = encode_height(LAND_MIN_H, offset, scale)
    land_max_v_h = LAND_MAX_H
    results = []
    for t in tiers:
        path = os.path.join(MEDIA, t["file"])
        if not box_overlaps(t, box):
            print(f"[{t['label']}] outside coast box, skipped")
            continue
        img = Image.open(path)
        if img.mode != "RGB":
            raise SystemExit(f"{t['file']}: expected RGB, got {img.mode}")
        w, h = img.size
        raw = bytearray(img.tobytes())
        sx = (t["xMax"] - t["xMin"]) / (w - 1)
        sz = (t["zMax"] - t["zMin"]) / (h - 1)
        half_texel = max(sx, sz) * 0.5
        c_sea = c_land = n_box = n_sea_changed = n_land_changed = 0
        j0 = max(0, int(math.ceil((box["zMin"] - t["zMin"]) / sz)))
        j1 = min(h - 1, int(math.floor((box["zMax"] - t["zMin"]) / sz)))
        i0 = max(0, int(math.ceil((box["xMin"] - t["xMin"]) / sx)))
        i1 = min(w - 1, int(math.floor((box["xMax"] - t["xMin"]) / sx)))
        for j in range(j0, j1 + 1):
            z = t["zMin"] + j * sz
            for i in range(i0, i1 + 1):
                x = t["xMin"] + i * sx
                n_box += 1
                d = sdf.d(x, z)
                o = (j * w + i) * 3
                v = decode_v(raw[o], raw[o + 1])
                if d < -half_texel:
                    c_sea += 1
                    if v != sea_v:
                        n_sea_changed += 1
                        if not dry_run:
                            raw[o] = sea_v >> 8
                            raw[o + 1] = sea_v & 255
                elif d > half_texel:
                    c_land += 1
                    hh = v / scale + offset
                    if hh <= land_max_v_h and v < land_v:
                        n_land_changed += 1
                        if not dry_run:
                            raw[o] = land_v >> 8
                            raw[o + 1] = land_v & 255
        changed = n_sea_changed + n_land_changed
        print(f"[{t['label']}] {t['file']} {w}x{h} texel={sx:.2f}x{sz:.2f} m, "
              f"box texels={n_box}, sea={c_sea} (changed {n_sea_changed} -> 0 m), "
              f"land={c_land} (changed {n_land_changed} -> {LAND_MIN_H} m), "
              f"total changed={changed}")
        if changed and not dry_run:
            os.makedirs(BACKUP, exist_ok=True)
            bak = os.path.join(BACKUP, t["file"])
            if not os.path.exists(bak):
                shutil.copy2(path, bak)
                print(f"  backed up original -> {os.path.relpath(bak, ROOT)}")
            Image.frombytes("RGB", (w, h), bytes(raw)).save(path, optimize=True)
            print(f"  wrote {os.path.relpath(path, ROOT)}")
        results.append((t["label"], changed))
    return results


def check(sdf, tiers, box, offset, scale, coast_meta):
    """Read-only sanity check: sea points must read exactly 0 m, land points > 0 m."""
    lat0 = coast_meta.get("lat0", 45.8878)
    lon0 = coast_meta.get("lon0", 13.8869)
    m_lat = 111132.92
    m_lon = 77550.65552424808
    towns = {
        "Piran": (45.5282, 13.5684),
        "Trieste": (45.6495, 13.7768),
        "Koper": (45.5469, 13.7294),
    }
    margin = 80.0  # keep sample points well clear of the texel threshold
    ok_all = True
    for name, (lat, lon) in towns.items():
        cx = (lon - lon0) * m_lon
        cz = -(lat - lat0) * m_lat
        sea_pt = land_pt = None
        for r in range(0, 4000, 10):
            if sea_pt and land_pt:
                break
            steps = 1 if r == 0 else int(2 * math.pi * r / 10)
            for k in range(max(steps, 1)):
                ang = 2 * math.pi * k / max(steps, 1)
                x = cx + r * math.cos(ang)
                z = cz + r * math.sin(ang)
                d = sdf.d(x, z)
                if sea_pt is None and d < -margin:
                    sea_pt = (x, z, d)
                if land_pt is None and d > margin:
                    land_pt = (x, z, d)
        for kind, pt in (("sea", sea_pt), ("land", land_pt)):
            if pt is None:
                print(f"{name:8s} {kind:5s}: no point found")
                ok_all = False
                continue
            x, z, d = pt
            parts = []
            finest = None  # (texel size, height) of the finest tier covering the point
            for t in tiers:
                if not (t["xMin"] <= x <= t["xMax"] and t["zMin"] <= z <= t["zMax"]):
                    continue
                img = Image.open(os.path.join(MEDIA, t["file"]))
                w, h = img.size
                sx = (t["xMax"] - t["xMin"]) / (w - 1)
                sz = (t["zMax"] - t["zMin"]) / (h - 1)
                half = max(sx, sz) * 0.5
                i = int(round((x - t["xMin"]) / sx))
                j = int(round((z - t["zMin"]) / sz))
                px = img.getpixel((i, j))
                v = decode_v(px[0], px[1])
                hm = v / scale + offset
                # Each texel must agree with its own SDF classification (the
                # invariant the conditioning enforces); coarse tiers can have a
                # texel whose centre is on the other side of the coast.
                tx, tz = t["xMin"] + i * sx, t["zMin"] + j * sz
                dt = sdf.d(tx, tz)
                if dt < -half and v != encode_height(0.0, offset, scale):
                    ok_all = False
                if dt > half and not hm > 0.0:
                    ok_all = False
                tag = f"{hm:.3f}m(d={dt:+.0f})"
                parts.append(f"{t['label']}={tag}")
                if finest is None or max(sx, sz) < finest[0]:
                    finest = (max(sx, sz), hm)
            if finest is not None:
                if kind == "sea" and finest[1] != 0.0:
                    ok_all = False
                if kind == "land" and not finest[1] > 0.0:
                    ok_all = False
            lat_p = lat0 - z / m_lat
            lon_p = lon0 + x / m_lon
            print(f"{name:8s} {kind:5s}: lat={lat_p:.5f} lon={lon_p:.5f} "
                  f"x={x:.0f} z={z:.0f} sdf_d={d:+.1f}m  " + " ".join(parts))
    print("CHECK", "PASS" if ok_all else "FAIL")
    return ok_all


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--check", action="store_true",
                    help="read-only: report sample points, do not write PNGs")
    args = ap.parse_args(argv)

    base_meta = load_json("vipava_meta.json")
    water_meta = load_json("vipava_water_meta.json")
    coast = water_meta["coast"]
    offset = float(base_meta.get("offset", -200.0))
    scale = float(base_meta.get("scale", 16.0))
    box = dict(xMin=coast["xMin"], xMax=coast["xMax"],
               zMin=coast["zMin"], zMax=coast["zMax"])
    sdf = CoastSDF(os.path.join(MEDIA, os.path.basename(coast["url"])), coast)
    tiers = tier_specs(base_meta, coast)

    if args.check:
        ok = check(sdf, tiers, box, offset, scale, water_meta.get("projection", {}))
        return 0 if ok else 1

    print(f"coast SDF {sdf.w}x{sdf.h}, rangeM={sdf.range_m:g}, "
          f"box x[{box['xMin']},{box['xMax']}] z[{box['zMin']},{box['zMax']}]")
    results = condition(sdf, tiers, box, offset, scale, dry_run=False)
    total = sum(c for _, c in results)
    print(f"total changed texels: {total}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
