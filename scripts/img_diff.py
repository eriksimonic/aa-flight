#!/usr/bin/env python3
"""Compare same-named PNGs in two screenshot directories. Pillow only.

Per image: mean abs diff per RGB channel, max diff, and the percentage of pixels
whose largest channel difference exceeds --threshold. MAX_MEAN_DIFF is the largest
per-image mean (averaged over R, G, B) across all compared images.
"""
import argparse
import os
import sys

from PIL import Image, ImageChops, ImageStat


def main():
    ap = argparse.ArgumentParser(description="Diff two directories of screenshot PNGs.")
    ap.add_argument("dir_a")
    ap.add_argument("dir_b")
    ap.add_argument("--out", metavar="DIFF_DIR", default=None,
                    help="save amplified (x4) diff images here")
    ap.add_argument("--threshold", type=int, default=12,
                    help="per-pixel max channel diff counted as 'changed' (default 12)")
    args = ap.parse_args()
    if not 0 <= args.threshold <= 255:
        ap.error("--threshold must be in 0..255")
    for d in (args.dir_a, args.dir_b):
        if not os.path.isdir(d):
            ap.error(f"not a directory: {d}")

    def pngs(d):
        return {f for f in os.listdir(d)
                if f.lower().endswith(".png") and os.path.isfile(os.path.join(d, f))}

    names_a, names_b = pngs(args.dir_a), pngs(args.dir_b)
    common = sorted(names_a & names_b)
    for n in sorted(names_a - names_b):
        print(f"only in A: {n}")
    for n in sorted(names_b - names_a):
        print(f"only in B: {n}")
    if args.out:
        os.makedirs(args.out, exist_ok=True)

    thr = args.threshold
    print(f"{'image':<32} {'meanR':>7} {'meanG':>7} {'meanB':>7} {'meanAll':>8} "
          f"{'maxDiff':>7} {'%>' + str(thr):>8}  size")
    max_mean = None
    for name in common:
        try:
            with Image.open(os.path.join(args.dir_a, name)) as ia, \
                    Image.open(os.path.join(args.dir_b, name)) as ib:
                a = ia.convert("RGB")
                b = ib.convert("RGB")
        except Exception as e:  # unreadable file: report and continue
            print(f"{name:<32} ERROR: {e}")
            continue
        if a.size != b.size:
            print(f"{name:<32} SIZE MISMATCH {a.size} vs {b.size}")
            continue

        diff = ImageChops.difference(a, b)
        stat = ImageStat.Stat(diff)
        mr, mg, mb = stat.mean
        mean_all = (mr + mg + mb) / 3.0
        max_diff = max(hi for _, hi in stat.extrema)

        # Largest channel diff per pixel, then count pixels above threshold via histogram.
        dr, dg, db = diff.split()
        maxch = ImageChops.lighter(ImageChops.lighter(dr, dg), db)
        hist = maxch.histogram()
        total = a.size[0] * a.size[1]
        over = sum(hist[thr + 1:])
        pct = 100.0 * over / total if total else 0.0

        print(f"{name:<32} {mr:7.3f} {mg:7.3f} {mb:7.3f} {mean_all:8.3f} "
              f"{max_diff:7d} {pct:7.3f}%  {a.size[0]}x{a.size[1]}")

        if args.out:
            amp = diff.point(lambda v: min(255, v * 4))
            amp.save(os.path.join(args.out, name))

        max_mean = mean_all if max_mean is None else max(max_mean, mean_all)

    if max_mean is None:
        print("MAX_MEAN_DIFF=nan")
    else:
        print(f"MAX_MEAN_DIFF={max_mean:.4f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
