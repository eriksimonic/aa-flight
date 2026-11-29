#!/usr/bin/env python3
"""Measure baked river width against the photo, cross-section by cross-section.

For each reach (Soca 34 m centrelines, Vipava 22 m centrelines by default) the
script walks the OSM centreline, resamples it by arc length, and at every
station draws a section PERPENDICULAR to the local flow.  Along the section,
1 m apart:

  * baked width  -- the bilinear R channel of the river SDF texture, exactly as
    the shader samples it; the bank is where R crosses 0.5 (sdf = 0 m).  The
    crossings are linearly interpolated, so the width is sub-texel.
  * photo width  -- the HD ortho pixel (nearest texel) classified as WATER.

Photo classifier (per RGB pixel, 8-bit sRGB):

    water  := (G - R) >= 8  and  (B - R) >= 8  and  B >= G - 6
    veg    := B < G - 6                     (olive/dark canopy, pasture)
    gravel := R ~ G ~ B or R > B            (pale shingle, limestone, rock)

Teal Soca/Vipava water is blue-green with B within a few counts of G (dark
turbid reaches as low as G-R = 17, shallow pale ones G-R = 19); grey gravel
bars fail the chroma test, dark forest fails the B >= G - 6 test.

The section width is the length of the contiguous run that contains the
centreline (or the nearest run within 25 m of it), so a neighbouring lake or
an unrelated tributary never leaks in.  Sections without water at the
centreline in the photo are skipped and counted.

Usage:
    python3 -I scripts/measure_river_widths.py
    python3 -I scripts/measure_river_widths.py --sdf-dir .temp/w1_before_sdf --dump 3

Pillow only (numpy is not used anywhere in the bake pipeline).
"""

import argparse
import json
import math
import os
import statistics

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "public", "media")

SDF_THRESH = 127.5          # R byte for sdf = 0 (bank); R = 0.5 in the shader
SDF_RANGE = 120.0           # sdf = R/255 * 240 - 120

# Photo water classifier thresholds (see module docstring).
WATER_CHROMA_MIN = 8
WATER_BG_SLACK = 6
# Dark canopy shadow (22, 31, 30) is chroma-teal but luminance ~27; the river
# is never darker than ~50 in this ortho (turbid Vipava ~50, Soca 60-100).
WATER_LUM_MIN = 40.0
# Photo runs: bridge non-water gaps up to this long, and search for the nearest
# water run this far off the centreline (OSM centrelines sit 0-30 m off the
# photographed channel on the bends).
PHOTO_GAP_M = 8.0
PHOTO_SEARCH_M = 40.0

# Reaches: (label, OSM width tag value, bounding box x0,x1,z0,z1, station step m,
# half-length of section m).
REACHES = {
    "soca": dict(w=34, box=(-22500.0, -15000.0, -11500.0, -3500.0),
                 step=200.0, half=110.0),
    "vipava": dict(w=22, box=(-12000.0, 8000.0, -2000.0, 8000.0),
                   step=300.0, half=70.0),
    # Unnamed OSM rivers: every way without a width tag gets the 15 m class
    # default, so this is the population the default stands for.
    # Inland box only: the Adriatic (south-west of Gorizia) reads as "water".
    "w15": dict(w=15, box=(-14000.0, 6000.0, -6000.0, 6000.0),
                step=300.0, half=60.0),
}


def classify_water(r, g, b):
    """True when an sRGB ortho pixel reads as flowing/still water."""
    lum = 0.3 * r + 0.59 * g + 0.11 * b
    return ((g - r) >= WATER_CHROMA_MIN and (b - r) >= WATER_CHROMA_MIN
            and b >= g - WATER_BG_SLACK and lum >= WATER_LUM_MIN)


class Raster:
    """RGBA/RGB image addressed by world metres (row 0 = zMin, texel-centre
    grid over [min, max] like every other bake in this pipeline)."""

    def __init__(self, path, bounds, mode):
        img = Image.open(path).convert(mode)
        self.w, self.h = img.size
        self.bands = len(mode)
        self.data = img.tobytes()
        self.x0, self.x1, self.z0, self.z1 = bounds

    def _uv(self, x, z):
        u = (x - self.x0) / (self.x1 - self.x0) * (self.w - 1)
        v = (z - self.z0) / (self.z1 - self.z0) * (self.h - 1)
        return u, v

    def inside(self, x, z):
        return self.x0 <= x <= self.x1 and self.z0 <= z <= self.z1

    def bilinear_r(self, x, z):
        """Bilinear R byte (0..255) at a world point, or None off the image."""
        if not self.inside(x, z):
            return None
        u, v = self._uv(x, z)
        i = min(int(u), self.w - 2)
        j = min(int(v), self.h - 2)
        fx = u - i
        fz = v - j
        d = self.data
        bnd = self.bands
        rb = self.w * bnd
        o = j * rb + i * bnd
        r00 = d[o]
        r10 = d[o + bnd]
        r01 = d[o + rb]
        r11 = d[o + rb + bnd]
        top = r00 + (r10 - r00) * fx
        bot = r01 + (r11 - r01) * fx
        return top + (bot - top) * fz

    def pixel(self, x, z):
        u, v = self._uv(x, z)
        i = min(max(int(round(u)), 0), self.w - 1)
        j = min(max(int(round(v)), 0), self.h - 1)
        o = (j * self.w + i) * self.bands
        return self.data[o], self.data[o + 1], self.data[o + 2]


def resample_stations(pts, step):
    """Stations (x, z, tx, tz) every ``step`` m along a polyline."""
    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(cum[-1] + math.hypot(pts[i][0] - pts[i - 1][0],
                                        pts[i][1] - pts[i - 1][1]))
    total = cum[-1]
    out = []
    if total <= 1e-6:
        return out
    s = step * 0.5
    seg = 0
    while s < total:
        while seg < len(pts) - 2 and cum[seg + 1] < s:
            seg += 1
        span = cum[seg + 1] - cum[seg]
        f = 0.0 if span <= 1e-9 else (s - cum[seg]) / span
        ax, az = pts[seg]
        bx, bz = pts[seg + 1]
        x = ax + (bx - ax) * f
        z = az + (bz - az) * f
        # Tangent from a +-25 m chord about the station.
        p0 = point_at(pts, cum, max(0.0, s - 25.0))
        p1 = point_at(pts, cum, min(total, s + 25.0))
        tx, tz = p1[0] - p0[0], p1[1] - p0[1]
        tl = math.hypot(tx, tz)
        if tl > 1e-6:
            out.append((x, z, tx / tl, tz / tl))
        s += step
    return out


def point_at(pts, cum, s):
    lo = 0
    hi = len(cum) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if cum[mid] <= s:
            lo = mid
        else:
            hi = mid
    span = cum[hi] - cum[lo]
    f = 0.0 if span <= 1e-9 else (s - cum[lo]) / span
    ax, az = pts[lo]
    bx, bz = pts[hi]
    return ax + (bx - ax) * f, az + (bz - az) * f


def bridge_gaps(samples, gap):
    """Fill False runs shorter than ``gap`` samples that sit between two True."""
    out = list(samples)
    n = len(samples)
    i = 0
    while i < n:
        if samples[i]:
            i += 1
            continue
        j = i
        while j < n and not samples[j]:
            j += 1
        if i > 0 and j < n and (j - i) <= gap:
            for k in range(i, j):
                out[k] = True
        i = j
    return out


def run_width(samples, centre_idx, step_m, search=25):
    """Width of the contiguous True run holding (or nearest to) the centre.

    ``samples`` are booleans at 1 m spacing centred on the centreline.  Returns
    (width_m, left_idx, right_idx) or (0.0, None, None) when there is no water
    within ``search`` m of the centreline.
    """
    n = len(samples)
    c = centre_idx
    if not samples[c]:
        best = None
        for d in range(1, search + 1):
            for k in (c - d, c + d):
                if 0 <= k < n and samples[k]:
                    best = k
                    break
            if best is not None:
                break
        if best is None:
            return 0.0, None, None
        c = best
    lo = c
    while lo - 1 >= 0 and samples[lo - 1]:
        lo -= 1
    hi = c
    while hi + 1 < n and samples[hi + 1]:
        hi += 1
    return (hi - lo + 1) * step_m, lo, hi


def sdf_run_width(raster, cx, cz, nx, nz, half, step_m):
    """Baked width: interpolated 0.5-crossings of the bilinear R profile."""
    n = int(round(2 * half / step_m)) + 1
    offs = [(-half + k * step_m) for k in range(n)]
    rv = []
    for o in offs:
        v = raster.bilinear_r(cx + nx * o, cz + nz * o)
        rv.append(v)
    if any(v is None for v in rv):
        return None, "edge"
    inside = [v < SDF_THRESH for v in rv]
    centre = min(range(n), key=lambda k: abs(offs[k]))
    w_cells, lo, hi = run_width(inside, centre, step_m)
    if lo is None:
        return 0.0, "none"
    # Interpolated crossings on each side of the run.
    if lo > 0:
        a, b = rv[lo - 1], rv[lo]
        fl = (SDF_THRESH - a) / (b - a) if b != a else 0.0
        left = offs[lo - 1] + fl * step_m
    else:
        left = offs[lo]
    if hi < n - 1:
        a, b = rv[hi], rv[hi + 1]
        fr = (a - SDF_THRESH) / (a - b) if a != b else 0.0
        right = offs[hi] + fr * step_m
    else:
        right = offs[hi]
    return right - left, ("edge" if (lo == 0 or hi == n - 1) else "ok")


def photo_run_width(ortho, cx, cz, nx, nz, half, step_m):
    n = int(round(2 * half / step_m)) + 1
    offs = [(-half + k * step_m) for k in range(n)]
    water = []
    for o in offs:
        px = cx + nx * o
        pz = cz + nz * o
        if not ortho.inside(px, pz):
            water.append(False)
            continue
        r, g, b = ortho.pixel(px, pz)
        water.append(classify_water(r, g, b))
    # Single-pixel speckle and texel-edge blips cut a true run in two; bridge
    # gaps up to PHOTO_GAP_M so the run is the channel, not its noisiest pixel.
    water = bridge_gaps(water, int(round(PHOTO_GAP_M / step_m)))
    centre = min(range(n), key=lambda k: abs(offs[k]))
    w, lo, hi = run_width(water, centre, step_m,
                          search=int(round(PHOTO_SEARCH_M / step_m)))
    return w, water, offs


def load_water_reaches(path):
    with open(path, "r") as fh:
        return json.load(fh)["rivers"]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--sdf-dir", default=MEDIA,
                    help="directory holding vipava_rivers_sdf_hd.png and the water json (default public/media)")
    ap.add_argument("--reach", default="soca,vipava",
                    help="comma list of reaches: soca, vipava")
    ap.add_argument("--min-sections", type=int, default=20,
                    help="report a warning when a reach has fewer sections")
    ap.add_argument("--dump", type=int, default=-1,
                    help="print the RGB and classifier along section N of the first reach")
    ap.add_argument("--csv", default="",
                    help="optional CSV output path for every section")
    args = ap.parse_args()

    meta = json.load(open(os.path.join(MEDIA, "vipava_ortho_meta.json")))["hd"]
    ortho_bounds = (float(meta["xMin"]), float(meta["xMax"]),
                    float(meta["zMin"]), float(meta["zMax"]))
    ortho = Raster(os.path.join(MEDIA, "vipava_ortho_hd.jpg"), ortho_bounds, "RGB")

    wmeta = json.load(open(os.path.join(args.sdf_dir, "vipava_water_meta.json")))["riversHd"]
    sdf_bounds = (float(wmeta["xMin"]), float(wmeta["xMax"]),
                  float(wmeta["zMin"]), float(wmeta["zMax"]))
    sdf = Raster(os.path.join(args.sdf_dir, "vipava_rivers_sdf_hd.png"), sdf_bounds, "RGBA")

    rivers = load_water_reaches(os.path.join(MEDIA, "vipava_water.json"))

    print("classifier: water = (G-R)>=%d and (B-R)>=%d and B>=G-%d and lum>=%d; "
          "bank = baked R crosses 0.5 (sdf 0 m); ortho %dx%d @ %.2f m/px"
          % (WATER_CHROMA_MIN, WATER_CHROMA_MIN, WATER_BG_SLACK, WATER_LUM_MIN,
             ortho.w, ortho.h,
             (ortho_bounds[1] - ortho_bounds[0]) / (ortho.w - 1)))

    rows = []
    summary = {}
    for name in [s.strip() for s in args.reach.split(",") if s.strip()]:
        spec = REACHES[name]
        bx0, bx1, bz0, bz1 = spec["box"]
        stations = []
        for r in rivers:
            if r["w"] != spec["w"]:
                continue
            pts = r["pts"]
            if not any(bx0 <= p[0] <= bx1 and bz0 <= p[1] <= bz1 for p in pts):
                continue
            for st in resample_stations(pts, spec["step"]):
                x, z = st[0], st[1]
                if bx0 <= x <= bx1 and bz0 <= z <= bz1:
                    stations.append(st)
        sections = []
        skipped = 0
        for (x, z, tx, tz) in stations:
            nx, nz = -tz, tx
            pw, _pw_samples, _offs = photo_run_width(ortho, x, z, nx, nz,
                                                     spec["half"], 1.0)
            bw, flag = sdf_run_width(sdf, x, z, nx, nz, spec["half"], 1.0)
            if bw is None or pw <= 0.0:
                skipped += 1
                continue
            sections.append((x, z, math.degrees(math.atan2(tz, tx)), bw, pw, flag))
        if args.dump >= 0 and name == args.reach.split(",")[0] and sections:
            x, z, _ang, _bw, _pw, _f = sections[min(args.dump, len(sections) - 1)]
            tx = math.cos(math.radians(_ang))
            tz = math.sin(math.radians(_ang))
            nx, nz = -tz, tx
            half = spec["half"]
            _pw, samp, offs = photo_run_width(ortho, x, z, nx, nz, half, 1.0)
            print("dump section at (%.0f, %.0f):" % (x, z))
            for o, ok in zip(offs[::4], samp[::4]):
                px, pz = x + nx * o, z + nz * o
                rgb = ortho.pixel(px, pz) if ortho.inside(px, pz) else None
                print("  off %+7.1f  rgb %-16s water %s" % (o, str(rgb), ok))
        bws = [s[3] for s in sections]
        pws = [s[4] for s in sections]
        for s in sections:
            rows.append((name,) + s)
        if sections:
            med_b = statistics.median(bws)
            med_p = statistics.median(pws)
            summary[name] = dict(n=len(sections), skipped=skipped,
                                 bake_med=med_b, photo_med=med_p,
                                 bake_mean=statistics.mean(bws),
                                 photo_mean=statistics.mean(pws),
                                 bake_min=min(bws), bake_max=max(bws),
                                 photo_min=min(pws), photo_max=max(pws))
        else:
            summary[name] = dict(n=0, skipped=skipped)

    print()
    print("%-7s %4s %10s %10s %6s %8s %8s %7s %6s" % (
        "reach", "#", "x", "z", "bear", "bakeW", "photoW", "ratio", "edge"))
    for idx, (name, x, z, ang, bw, pw, flag) in enumerate(rows, 1):
        print("%-7s %4d %10.0f %10.0f %6.0f %8.1f %8.1f %7.2f %6s" % (
            name, idx, x, z, ang, bw, pw, bw / pw if pw > 0 else float("nan"), flag))
    print()
    for name, s in summary.items():
        if s["n"] == 0:
            print("%s: no sections with photo water at the centreline (skipped %d)" % (name, s["skipped"]))
            continue
        warn = "" if s["n"] >= args.min_sections else "  [WARN < %d sections]" % args.min_sections
        print("%s: %d sections (skipped %d)%s" % (name, s["n"], s["skipped"], warn))
        print("   baked width  median %6.1f  mean %6.1f  min %6.1f  max %6.1f m"
              % (s["bake_med"], s["bake_mean"], s["bake_min"], s["bake_max"]))
        print("   photo width  median %6.1f  mean %6.1f  min %6.1f  max %6.1f m"
              % (s["photo_med"], s["photo_mean"], s["photo_min"], s["photo_max"]))
        print("   baked / photo (median ratio) %.2f" % (s["bake_med"] / s["photo_med"]))

    if args.csv:
        with open(args.csv, "w") as fh:
            fh.write("reach,x,z,bearing_deg,bake_w_m,photo_w_m,edge\n")
            for (name, x, z, ang, bw, pw, flag) in rows:
                fh.write("%s,%.1f,%.1f,%.1f,%.2f,%.2f,%s\n" % (name, x, z, ang, bw, pw, flag))
        print("wrote", args.csv)


if __name__ == "__main__":
    main()
