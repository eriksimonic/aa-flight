#!/usr/bin/env python3
"""Local ground-texture generator (SDXL base 1.0), text-to-image and img2img.

Two modes:
  txt2img  (default) seamless, top-down (nadir) ground textures from the prompt
           library in presets.json, or from a free prompt (--prompt).
  img2img  (--from-image) enhances a real aerial crop: the source is kept as the
           layout/colour reference and the model re-renders detail at --strength.
           Tiling is off by default in this mode (a real crop is not seamless).

Runs fully offline once the model is cached; no cloud API is used. Intended to run
inside the Docker image built from tools/texgen/Dockerfile (see scripts/texgen.sh and
docs/features/43-local-texture-generation.md).

Outputs per run, under <out>/<YYYYmmdd-HHMMSS>_<name>[_img2img]/:
  <name>_s<seed>[_str<NNN>].png         sRGB albedo at --size (default 1024)
  <name>_s<seed>[_str<NNN>]_512.png     512 downsample
  <name>_s<seed>[_str<NNN>]_normal.png  tangent-space normal map (only with --normal)
  <name>_s<seed>[_str<NNN>].json        sidecar: prompt, seed, steps, model, seam score, timing
  source.png                            img2img only: the square crop that was fed in
  contact_sheet.png                     raw + 2x2-tiled view of every result (seams visible)

Environment:
  TEXGEN_OUT       default output root (container sets /out)
  TEXGEN_IN        img2img input dir, mounted at /in in the container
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
        jobs.extend(_preset_jobs(cfg, name, p["positive"], p, n_seeds,
                                 steps_override, cfg_override, model_id))
    return jobs


def build_free_job(cfg, name, positive, n_seeds, steps_override, cfg_override, model_id):
    """Jobs for a free prompt (--prompt): same style suffix and defaults as presets."""
    return _preset_jobs(cfg, name, positive, {}, n_seeds, steps_override, cfg_override, model_id)


def _preset_jobs(cfg, name, positive, p, n_seeds, steps_override, cfg_override, model_id):
    jobs = []
    d = cfg["defaults"]
    prompt = f"{positive}, {cfg['style_suffix']}"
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
# img2img helpers
# --------------------------------------------------------------------------

def prepare_source(path, size):
    """Load a real aerial crop, centre-crop it to a square and resize to --size."""
    from PIL import Image

    im = Image.open(path).convert("RGB")
    w, h = im.size
    s = min(w, h)
    left, top = (w - s) // 2, (h - s) // 2
    return im.crop((left, top, left + s, top + s)).resize((size, size), Image.LANCZOS)


def parse_strengths(text):
    try:
        vals = [float(x) for x in text.split(",") if x.strip()]
    except ValueError:
        raise SystemExit(f"--strength must be a comma list of numbers, got '{text}'")
    if not vals or any(not 0.05 <= v <= 0.95 for v in vals):
        raise SystemExit("--strength values must be between 0.05 and 0.95")
    return vals


# sRGB <-> CIE Lab (D65), vectorised over HxWx3 float arrays in [0,1] / Lab units.
_RGB2XYZ = None
_XYZ2RGB = None
_WHITE = None


def _init_color_matrices():
    import numpy as np

    global _RGB2XYZ, _XYZ2RGB, _WHITE
    if _RGB2XYZ is None:
        _RGB2XYZ = np.array([[0.4124564, 0.3575761, 0.1804375],
                             [0.2126729, 0.7151522, 0.0721750],
                             [0.0193339, 0.1191920, 0.9503041]])
        _XYZ2RGB = np.linalg.inv(_RGB2XYZ)
        _WHITE = np.array([0.95047, 1.0, 1.08883])


def srgb_to_lab(a):
    import numpy as np

    _init_color_matrices()
    lin = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    xyz = lin @ _RGB2XYZ.T / _WHITE
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16.0 / 116.0)
    L = 116.0 * f[..., 1] - 16.0
    A = 500.0 * (f[..., 0] - f[..., 1])
    B = 200.0 * (f[..., 1] - f[..., 2])
    return np.stack([L, A, B], axis=-1)


def lab_to_srgb(lab):
    import numpy as np

    _init_color_matrices()
    L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]
    fy = (L + 16.0) / 116.0
    fx = fy + A / 500.0
    fz = fy - B / 200.0
    f = np.stack([fx, fy, fz], axis=-1)
    xyz = np.where(f > 0.206897, f ** 3, (f - 16.0 / 116.0) / 7.787) * _WHITE
    lin = np.clip(xyz @ _XYZ2RGB.T, 0.0, 1.0)
    return np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * np.power(lin, 1 / 2.4) - 0.055)


def match_color_lab(img, ref):
    """Per-channel Lab mean/std transfer from ref (the real crop) onto img (the output).

    Keeps the generated detail but pulls the palette back to the real imagery.
    """
    import numpy as np
    from PIL import Image

    a = srgb_to_lab(np.asarray(img.convert("RGB"), dtype=np.float64) / 255.0)
    b = srgb_to_lab(np.asarray(ref.convert("RGB"), dtype=np.float64) / 255.0)
    out = np.empty_like(a)
    for c in range(3):
        ma, sa = a[..., c].mean(), a[..., c].std()
        mb, sb = b[..., c].mean(), b[..., c].std()
        out[..., c] = (a[..., c] - ma) * (sb / max(sa, 1e-6)) + mb
    rgb = lab_to_srgb(out)
    return Image.fromarray(np.clip(rgb * 255.0 + 0.5, 0, 255).astype(np.uint8), "RGB")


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

def load_pipeline(cfg, model_id, cpu_offload, tile=True):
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
    if tile:
        n_unet = make_seamless(pipe.unet)
        n_vae = make_seamless(pipe.vae)
        print(f"[texgen] circular padding on {n_unet} UNet + {n_vae} VAE Conv2d layers", flush=True)
    else:
        n_unet = n_vae = 0
        print("[texgen] tiling off (circular padding not applied)", flush=True)
    if cpu_offload:
        pipe.enable_model_cpu_offload()
    else:
        pipe.to("cuda")
    print(f"[texgen] model ready in {time.time() - t0:.1f}s", flush=True)
    return pipe, {"unet_conv_patched": n_unet, "vae_conv_patched": n_vae}


def generate_one(pipe, job, size, source=None, img2img_pipe=None):
    """txt2img when job['strength'] is None; otherwise img2img from `source`."""
    import torch

    gen = torch.Generator(device="cuda").manual_seed(job["seed"])
    t0 = time.time()
    with torch.inference_mode():
        if job.get("strength") is None:
            img = pipe(
                prompt=job["prompt"],
                negative_prompt=job["negative"],
                num_inference_steps=job["steps"],
                guidance_scale=job["cfg"],
                width=size,
                height=size,
                generator=gen,
            ).images[0]
        else:
            img = img2img_pipe(
                prompt=job["prompt"],
                negative_prompt=job["negative"],
                image=source,
                strength=job["strength"],
                num_inference_steps=job["steps"],
                guidance_scale=job["cfg"],
                generator=gen,
            ).images[0]
    return img.convert("RGB"), time.time() - t0


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main(argv=None):
    from PIL import Image

    ap = argparse.ArgumentParser(description="Seamless ground textures (txt2img) and img2img enhancement with local SDXL.")
    ap.add_argument("--preset", help="preset name from presets.json, or 'all'")
    ap.add_argument("--prompt", help="free prompt (instead of --preset); the aerial style suffix is still appended")
    ap.add_argument("--name", default="free", help="label for a --prompt run (default 'free')")
    ap.add_argument("--from-image", metavar="PATH",
                    help="img2img: enhance this real crop (container path, e.g. /in/crop.png). Centre-cropped to a square.")
    ap.add_argument("--strength", default="0.35",
                    help="img2img denoise strength, comma list e.g. 0.25,0.4 (0.05-0.95, default 0.35)")
    ap.add_argument("--tile", dest="tile", action="store_true", default=None,
                    help="force circular (seamless) padding (default: on for txt2img, off for img2img)")
    ap.add_argument("--no-tile", dest="tile", action="store_false",
                    help="disable circular padding (default for img2img)")
    ap.add_argument("--color-match", dest="color_match", action="store_true", default=None,
                    help="Lab mean/std transfer from the source crop (default on for img2img)")
    ap.add_argument("--no-color-match", dest="color_match", action="store_false",
                    help="keep the generated palette")
    ap.add_argument("--list", action="store_true", help="list presets and exit")
    ap.add_argument("--seeds", type=int, default=2, help="images per preset/strength (default 2)")
    ap.add_argument("--size", type=int, default=1024, help="output size in px, multiple of 64 (default 1024)")
    ap.add_argument("--steps", type=int, help="override diffusion steps (img2img runs ~steps*strength)")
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

    if args.list or (not args.preset and not args.prompt):
        print("Presets:")
        for n in names_all:
            print(f"  {n:20s} {cfg['presets'][n]['positive'][:90]}")
        if args.list:
            return 0
        print("\nUse --preset NAME, --preset all, or --prompt TEXT (see --help).", file=sys.stderr)
        return 2

    if args.preset and args.prompt:
        raise SystemExit("use either --preset or --prompt, not both")
    if args.size < 256 or args.size % 64:
        raise SystemExit("--size must be >= 256 and a multiple of 64")

    src = None
    if args.from_image:
        if not Path(args.from_image).is_file():
            raise SystemExit(f"--from-image: no such file {args.from_image}")
        src = prepare_source(args.from_image, args.size)
    strengths = parse_strengths(args.strength) if src is not None else [None]
    tile = args.tile if args.tile is not None else (src is None)
    color_match = args.color_match if args.color_match is not None else (src is not None)

    model_id = args.model or cfg["model"]
    if args.prompt:
        label = args.name
        jobs = build_free_job(cfg, label, args.prompt, args.seeds, args.steps, args.cfg, model_id)
    else:
        if args.preset == "all":
            names = names_all
        elif args.preset in cfg["presets"]:
            names = [args.preset]
        else:
            print(f"unknown preset '{args.preset}'. Known: {', '.join(names_all)}", file=sys.stderr)
            return 2
        label = args.preset
        jobs = build_jobs(cfg, names, args.seeds, args.steps, args.cfg, model_id)
    if src is not None:
        jobs = [dict(j, strength=s) for j in jobs for s in strengths]
    else:
        jobs = [dict(j, strength=None) for j in jobs]

    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    run_dir = Path(args.out) / f"{stamp}_{label}{'_img2img' if src is not None else ''}"
    run_dir.mkdir(parents=True, exist_ok=True)
    print(f"[texgen] {len(jobs)} image(s) -> {run_dir}", flush=True)

    pipe, patch_info = load_pipeline(cfg, model_id, args.cpu_offload, tile=tile)
    img2img_pipe = None
    sheet_items = []
    if src is not None:
        from diffusers import StableDiffusionXLImg2ImgPipeline

        src.save(run_dir / "source.png", "PNG")
        # from_pipe reuses the already-patched UNet/VAE, so tiling state carries over.
        img2img_pipe = StableDiffusionXLImg2ImgPipeline.from_pipe(pipe)
        sheet_items.append((f"source {Path(args.from_image).name}", src.resize((512, 512), Image.LANCZOS)))
    import torch

    for job in jobs:
        s = job["strength"]
        base = f"{job['preset']}_s{job['seed']}" + (f"_str{round(s * 100):03d}" if s is not None else "")
        img, secs = generate_one(pipe, job, args.size, source=src, img2img_pipe=img2img_pipe)
        if s is not None and color_match:
            img = match_color_lab(img, src)
        img.save(run_dir / f"{base}.png", "PNG")
        img.resize((512, 512), Image.LANCZOS).save(run_dir / f"{base}_512.png", "PNG")

        seam = seam_metrics(img) if args.check_seams else None
        normal_path = None
        if args.normal:
            normal_path = run_dir / f"{base}_normal.png"
            normal_from_luma(img, args.normal_strength).save(normal_path, "PNG")

        sidecar = {
            "mode": "img2img" if s is not None else "txt2img",
            "preset": job["preset"],
            "seed": job["seed"],
            "prompt": job["prompt"],
            "negative_prompt": job["negative"],
            "steps": job["steps"],
            "effective_steps": int(job["steps"] * s) if s is not None else job["steps"],
            "cfg": job["cfg"],
            "strength": s,
            "source_image": args.from_image,
            "color_match": color_match if s is not None else None,
            "tiling": tile,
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
        str_txt = f" strength={s}" if s is not None else ""
        print(f"[texgen] {base}: {secs:.1f}s steps={job['steps']} cfg={job['cfg']}{str_txt}{seam_txt}", flush=True)
        sheet_label = f"{job['preset']} s{job['seed']}" + (f" str{s}" if s is not None else "")
        sheet_items.append((sheet_label + (f" seam {seam['max']:.2f}" if seam else ""), img.resize((512, 512), Image.LANCZOS)))
        torch.cuda.empty_cache()

    contact_sheet(sheet_items, run_dir / "contact_sheet.png")
    print(f"[texgen] done. contact sheet: {run_dir / 'contact_sheet.png'}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
