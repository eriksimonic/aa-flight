#!/usr/bin/env python3
"""Local seamless ground-texture generator (SDXL base 1.0 + circular padding).

Produces seamless, top-down (nadir) ground textures for field / landuse classes
from the prompt library in presets.json. Runs fully offline once the model is
cached; no cloud API is used. Intended to run inside the Docker image built from
tools/texgen/Dockerfile (see scripts/texgen.sh and
docs/features/43-local-texture-generation.md).

Outputs per run, under <out>/<YYYYmmdd-HHMMSS>_<preset|all>/:
  <preset>_s<seed>.png         sRGB albedo at --size (default 1024)
  <preset>_s<seed>_512.png     512 downsample
  <preset>_s<seed>_normal.png  tangent-space normal map (only with --normal)
  <preset>_s<seed>.json        sidecar: prompt, seed, steps, model, seam score, timing
  contact_sheet.png            raw + 2x2-tiled view of every result (seams visible)

Environment:
  TEXGEN_OUT       default output root (container sets /out)
  HF_HOME          Hugging Face cache (container sets /hf_cache)
"""

import argparse
import datetime as _dt
import json
import math
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_PRESETS = HERE / "presets.json"


# --------------------------------------------------------------------------
# Config / prompt assembly (no heavy imports here so --list works anywhere)
# --------------------------------------------------------------------------

def load_config(path):
    with open(path, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    for key in ("model", "style_suffix", "negative", "defaults", "presets"):
        if key not in cfg:
            raise SystemExit(f"presets file {path} is missing '{key}'")
    return cfg


def build_jobs(cfg, names, n_seeds, steps_override, cfg_override, model_id):
    jobs = []
    d = cfg["defaults"]
    for name in names:
        p = cfg["presets"][name]
        prompt = f"{p['positive']}, {cfg['style_suffix']}"
        negative = p.get("negative", cfg["negative"])
        if p.get("negative_extra"):
            negative = f"{negative}, {p['negative_extra']}"
        steps = steps_override or p.get("steps", d["steps"])
        guidance = cfg_override if cfg_override is not None else p.get("cfg", d["cfg"])
        seed_list = p.get("seeds", d["seeds"])
        for i in range(n_seeds):
            if i < len(seed_list):
                seed = seed_list[i]
            else:  # deterministic extension beyond the preset's list
                seed = seed_list[0] + 1000 * i
            jobs.append({
                "preset": name,
                "seed": int(seed),
                "prompt": prompt,
                "negative": negative,
                "steps": int(steps),
                "cfg": float(guidance),
                "model": model_id,
                "vae": cfg.get("vae"),
            })
    return jobs


# --------------------------------------------------------------------------
# Tileability
# --------------------------------------------------------------------------

def make_seamless(module):
    """Switch every Conv2d to circular padding so the output wraps at its edges."""
    import torch

    n = 0
    for m in module.modules():
        if isinstance(m, torch.nn.Conv2d) and m.padding_mode != "circular":
            m.padding_mode = "circular"
            n += 1
    return n


def seam_metrics(img):
    """Seam score: wrap-seam difference relative to ordinary neighbour difference.

    The image is rolled by half its width/height so the wrap seam sits in the
    centre. 1.0 means the seam differs from ordinary texture detail by the same
    amount as neighbouring pixels do (invisible). Values well above ~1.5 mean a
    visible seam. Reported per axis and as the worst of the two ('max').
    """
    import numpy as np

    a = np.asarray(img.convert("RGB"), dtype=np.float32) / 255.0
    H, W = a.shape[:2]
    base_x = float(np.abs(np.diff(a, axis=1)).mean())
    base_y = float(np.abs(np.diff(a, axis=0)).mean())
    r = np.roll(a, (H // 2, W // 2), axis=(0, 1))
    seam_x = float(np.abs(r[:, W // 2] - r[:, W // 2 - 1]).mean())
    seam_y = float(np.abs(r[H // 2] - r[H // 2 - 1]).mean())
    sx = seam_x / max(base_x, 1e-6)
    sy = seam_y / max(base_y, 1e-6)
    return {"x": round(sx, 3), "y": round(sy, 3), "max": round(max(sx, sy), 3)}


# --------------------------------------------------------------------------
# Normal map (cheap Sobel on luminance; no extra model)
# --------------------------------------------------------------------------

def normal_from_luma(img, strength):
    """Tangent-space normal map, OpenGL convention (+Y = up in texture space,
    i.e. towards decreasing image row). Wraps at the edges so tiling holds."""
    import numpy as np
    from PIL import Image

    a = np.asarray(img.convert("L"), dtype=np.float32) / 255.0
    # 3x3 box blur first: suppresses per-pixel speckle that would dominate Sobel.
    h = sum(np.roll(np.roll(a, dy, 0), dx, 1) for dy in (-1, 0, 1) for dx in (-1, 0, 1)) / 9.0

    def sh(dy, dx):  # h sampled at (row+dy, col+dx), wrapped
        return np.roll(np.roll(h, -dy, 0), -dx, 1)

    gx = (sh(-1, 1) + 2 * sh(0, 1) + sh(1, 1)) - (sh(-1, -1) + 2 * sh(0, -1) + sh(1, -1))
    gy = (sh(1, -1) + 2 * sh(1, 0) + sh(1, 1)) - (sh(-1, -1) + 2 * sh(-1, 0) + sh(-1, 1))
    slope_x = strength * gx / 8.0  # dh/dcol (Sobel weight sum is 8)
    slope_y = strength * gy / 8.0  # dh/drow
    nx = -slope_x
    ny = slope_y  # OpenGL: up = decreasing row
    nz = np.ones_like(nx)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz)
    n = np.stack([nx / norm, ny / norm, nz / norm], axis=-1)
    rgb = np.clip((n * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return Image.fromarray(rgb, "RGB")


# --------------------------------------------------------------------------
# Contact sheet
# --------------------------------------------------------------------------

def contact_sheet(items, out_path, thumb=320, cols=3):
    """items: list of (label, PIL image). Each cell shows the raw image and a
    2x2 tiled version of it, so seams are visible at a glance."""
    from PIL import Image, ImageDraw

    label_h = 18
    gap = 8
    cell_w = thumb * 2 + gap * 3
    cell_h = label_h + thumb + gap * 2
    cols = max(1, min(cols, len(items)))
    rows = math.ceil(len(items) / cols)
    sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    half = thumb // 2
    for k, (label, img) in enumerate(items):
        cx = (k % cols) * cell_w
        cy = (k // cols) * cell_h
        draw.text((cx + gap, cy + 3), label, fill=(230, 230, 230))
        raw = img.convert("RGB").resize((thumb, thumb), Image.LANCZOS)
        sheet.paste(raw, (cx + gap, cy + label_h + gap))
        small = img.convert("RGB").resize((half, half), Image.LANCZOS)
        tx = cx + gap * 2 + thumb
        ty = cy + label_h + gap
        for oy in (0, 1):
            for ox in (0, 1):
                sheet.paste(small, (tx + ox * half, ty + oy * half))
    sheet.save(out_path, "PNG")


# --------------------------------------------------------------------------
# Pipeline
# --------------------------------------------------------------------------

def load_pipeline(cfg, model_id, cpu_offload):
    import torch
    from diffusers import AutoencoderKL, StableDiffusionXLPipeline

    kwargs = {"torch_dtype": torch.float16, "use_safetensors": True, "variant": "fp16"}
    if cfg.get("vae"):
        # The stock SDXL VAE produces NaNs in fp16 on some inputs; this is the
        # fp16-safe retrained VAE with the same latent space.
        kwargs["vae"] = AutoencoderKL.from_pretrained(cfg["vae"], torch_dtype=torch.float16)
    print(f"[texgen] loading {model_id} (fp16) ...", flush=True)
    t0 = time.time()
    pipe = StableDiffusionXLPipeline.from_pretrained(model_id, **kwargs)
    n_unet = make_seamless(pipe.unet)
    n_vae = make_seamless(pipe.vae)
    print(f"[texgen] circular padding on {n_unet} UNet + {n_vae} VAE Conv2d layers", flush=True)
    if cpu_offload:
        pipe.enable_model_cpu_offload()
    else:
        pipe.to("cuda")
    print(f"[texgen] model ready in {time.time() - t0:.1f}s", flush=True)
    return pipe, {"unet_conv_patched": n_unet, "vae_conv_patched": n_vae}


def generate_one(pipe, job, size):
    import torch

    gen = torch.Generator(device="cuda").manual_seed(job["seed"])
    t0 = time.time()
    with torch.inference_mode():
        img = pipe(
            prompt=job["prompt"],
            negative_prompt=job["negative"],
            num_inference_steps=job["steps"],
            guidance_scale=job["cfg"],
            width=size,
            height=size,
            generator=gen,
        ).images[0]
    return img.convert("RGB"), time.time() - t0


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main(argv=None):
    from PIL import Image

    ap = argparse.ArgumentParser(description="Seamless top-down ground textures with local SDXL.")
    ap.add_argument("--preset", help="preset name from presets.json, or 'all'")
    ap.add_argument("--list", action="store_true", help="list presets and exit")
    ap.add_argument("--seeds", type=int, default=2, help="images per preset (default 2)")
    ap.add_argument("--size", type=int, default=1024, help="output size in px, multiple of 64 (default 1024)")
    ap.add_argument("--steps", type=int, help="override diffusion steps")
    ap.add_argument("--cfg", type=float, help="override guidance scale")
    ap.add_argument("--out", default=os.environ.get("TEXGEN_OUT", "out"), help="output root (env TEXGEN_OUT)")
    ap.add_argument("--normal", action="store_true", help="also write a Sobel-derived normal map")
    ap.add_argument("--normal-strength", type=float, default=2.0, help="normal map slope strength (default 2.0)")
    ap.add_argument("--check-seams", action="store_true", help="compute the seam score for each image")
    ap.add_argument("--cpu-offload", action="store_true", help="enable_model_cpu_offload (lower VRAM, slower)")
    ap.add_argument("--model", help="override model id from presets.json")
    ap.add_argument("--presets", default=str(DEFAULT_PRESETS), help="path to presets.json")
    args = ap.parse_args(argv)

    cfg = load_config(args.presets)
    names_all = list(cfg["presets"].keys())

    if args.list or not args.preset:
        print("Presets:")
        for n in names_all:
            print(f"  {n:20s} {cfg['presets'][n]['positive'][:90]}")
        if args.list:
            return 0
        print("\nUse --preset NAME or --preset all (see --help).", file=sys.stderr)
        return 2

    if args.size < 256 or args.size % 64:
        raise SystemExit("--size must be >= 256 and a multiple of 64")

    if args.preset == "all":
        names = names_all
    elif args.preset in cfg["presets"]:
        names = [args.preset]
    else:
        print(f"unknown preset '{args.preset}'. Known: {', '.join(names_all)}", file=sys.stderr)
        return 2

    model_id = args.model or cfg["model"]
    jobs = build_jobs(cfg, names, args.seeds, args.steps, args.cfg, model_id)

    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    label = args.preset if args.preset != "all" else "all"
    run_dir = Path(args.out) / f"{stamp}_{label}"
    run_dir.mkdir(parents=True, exist_ok=True)
    print(f"[texgen] {len(jobs)} image(s) -> {run_dir}", flush=True)

    pipe, patch_info = load_pipeline(cfg, model_id, args.cpu_offload)
    import torch

    sheet_items = []
    for job in jobs:
        base = f"{job['preset']}_s{job['seed']}"
        img, secs = generate_one(pipe, job, args.size)
        img.save(run_dir / f"{base}.png", "PNG")
        img.resize((512, 512), Image.LANCZOS).save(run_dir / f"{base}_512.png", "PNG")

        seam = seam_metrics(img) if args.check_seams else None
        normal_path = None
        if args.normal:
            normal_path = run_dir / f"{base}_normal.png"
            normal_from_luma(img, args.normal_strength).save(normal_path, "PNG")

        sidecar = {
            "preset": job["preset"],
            "seed": job["seed"],
            "prompt": job["prompt"],
            "negative_prompt": job["negative"],
            "steps": job["steps"],
            "cfg": job["cfg"],
            "size": args.size,
            "model": job["model"],
            "vae": job["vae"],
            "seamless_patch": patch_info,
            "seam_score": seam,
            "normal_map": normal_path.name if normal_path else None,
            "normal_strength": args.normal_strength if args.normal else None,
            "generation_seconds": round(secs, 2),
            "created": _dt.datetime.now().isoformat(timespec="seconds"),
        }
        with open(run_dir / f"{base}.json", "w", encoding="utf-8") as f:
            json.dump(sidecar, f, indent=2, ensure_ascii=False)

        seam_txt = f" seam={seam['max']:.2f}" if seam else ""
        print(f"[texgen] {base}: {secs:.1f}s steps={job['steps']} cfg={job['cfg']}{seam_txt}", flush=True)
        sheet_items.append((f"{job['preset']} s{job['seed']}" + (f" seam {seam['max']:.2f}" if seam else ""), img.resize((512, 512), Image.LANCZOS)))
        torch.cuda.empty_cache()

    contact_sheet(sheet_items, run_dir / "contact_sheet.png")
    print(f"[texgen] done. contact sheet: {run_dir / 'contact_sheet.png'}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
