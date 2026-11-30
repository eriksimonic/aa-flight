# 43 — Local image-generation textures (SDXL in Docker)

**Status:** tooling landed (tg1). Integration into the terrain bake is **pending — see tg2**.

## What it is and why

A small, fully local texture generator that produces **seamless, tileable, top-down (nadir)
ground textures** for field and landuse classes: ripe wheat, ploughed soil, vineyards, karst
grassland, and so on. The images are meant to be baked into the terrain detail layer later, in
place of the flat or procedural ground colours used for fields today.

- Model: **Stable Diffusion XL base 1.0** through Hugging Face `diffusers`, fp16 (about 7 GB of
  weights). Fits in 16 GB of VRAM.
- No cloud API. Once the model is cached, generation works offline.
- Runs in a Docker container, so the Python and CUDA stack is pinned and the host stays clean.
- Tileability comes from switching every `Conv2d` in the UNet and VAE to `padding_mode="circular"`,
  then checking the wrap seam with a numeric score.

Files:

| Path | Purpose |
| --- | --- |
| `tools/texgen/Dockerfile` | PyTorch CUDA 12.4 runtime base + pinned diffusers stack |
| `tools/texgen/docker-compose.yml` | GPU, user mapping, bind mounts (HF cache, outputs, presets read-only) |
| `tools/texgen/generate.py` | CLI: generation, seamless patch, seam score, normal map, sidecars, contact sheet |
| `tools/texgen/presets.json` | Prompt library (12 classes), model id, VAE id, shared negative prompt, defaults |
| `tools/texgen/README.md` | Short pointer to this document |
| `scripts/texgen.sh` | Host wrapper: builds the image if needed, then runs `generate.py` on the GPU |

## Prerequisites

1. **NVIDIA driver** with CUDA 12.4+ support. The development host runs driver 595 with an RTX 4070 Ti SUPER (16 GB).
2. **Docker** (Compose v2, `docker compose`).
3. **NVIDIA Container Toolkit**, so containers can see the GPU.

Check the GPU is visible from Docker:

```bash
docker run --rm --gpus all nvidia/cuda:12.4.1-base-ubuntu22.04 nvidia-smi
```

If that prints the GPU table, you are done. If it fails, see [Troubleshooting](#troubleshooting).

## First build and first run

```bash
scripts/texgen.sh --list                                   # no GPU needed; prints presets
scripts/texgen.sh --preset wheat_field_ripe --seeds 2      # builds the image on first run
```

What to expect the first time:

- **Image build:** the PyTorch base image is several GB to download, plus the pip layer. Takes
  several minutes. Check the actual size with `docker image ls falcon-texgen`.
- **Model download:** about 7 GB of SDXL fp16 weights plus about 0.3 GB for the fp16-safe VAE,
  written to the HF cache. This happens once; later runs reuse the cache.
- **Generation:** on an RTX 4070 Ti SUPER, measured ~8.3 s per 1024² image at 30 steps (first run also downloads SDXL, ~10 min model load; later runs load from the cache). The
  measured per-image times are recorded in the sidecar JSON files (`generation_seconds`).

Measured numbers for this machine are recorded in `.temp/tasks/tg1.report.md` when that report
exists.

## Usage

All outputs land under `.temp/texgen/out/<timestamp>_<preset>/` (see [Where outputs go](#where-outputs-go)).

```bash
# List presets with their positive prompts
scripts/texgen.sh --list

# Four seeds of one class, with a normal map and seam scores
scripts/texgen.sh --preset vineyard_rows --seeds 4 --normal --check-seams

# Every preset, two seeds each (24 images, one contact sheet)
scripts/texgen.sh --preset all --seeds 2

# Quick draft at lower resolution, fewer steps
scripts/texgen.sh --preset karst_grassland --seeds 2 --size 768 --steps 20

# Lower VRAM use (slower): offload idle sub-models to system RAM
scripts/texgen.sh --preset maize_field --seeds 1 --cpu-offload
```

Options (see `scripts/texgen.sh --help` for the full list):

| Flag | Default | Meaning |
| --- | --- | --- |
| `--preset NAME\|all` | (required) | Preset from `presets.json`, or every preset |
| `--seeds N` | 2 | Images per preset. Seeds come from the preset's list, first N |
| `--size PX` | 1024 | Square output size, multiple of 64, at least 256 |
| `--steps N` | per preset (30–35) | Diffusion steps |
| `--cfg X` | per preset (6.0–7.0) | Classifier-free guidance scale |
| `--normal` | off | Also write `<base>_normal.png` (OpenGL convention) |
| `--normal-strength X` | 2.0 | Slope strength for the normal map |
| `--check-seams` | off | Compute the seam score and store it in the sidecar |
| `--cpu-offload` | off | `enable_model_cpu_offload()`, for low VRAM |
| `--model ID` | from presets.json | Override the model id |
| `--out DIR` | `$TEXGEN_OUT` (`/out` in the container) | Output root |

### Output files per image

For `--preset vineyard_rows --seeds 2 --normal --check-seams`, the run folder contains:

```
vineyard_rows_s11.png          1024² albedo (sRGB)
vineyard_rows_s11_512.png      512² downsample
vineyard_rows_s11_normal.png   normal map (only with --normal)
vineyard_rows_s11.json         sidecar: prompt, negative prompt, seed, steps, cfg, model, VAE,
                               seamless patch counts, seam score, timing, timestamp
vineyard_rows_s22.*            same set for the second seed
contact_sheet.png              all results in one sheet
```

The sidecar records everything needed to reproduce the image: the same preset, seed, steps,
cfg, model and VAE give the same output on the same software stack.

## Reviewing the results: the contact sheet

`contact_sheet.png` shows each result as two panels side by side:

- **Left:** the raw 512² image.
- **Right:** the same image in a 2×2 tiling. Seams show up as lines or colour steps across the
  centre cross.

Each cell is labelled with the preset, seed and seam score. Judge each result on:

1. **Top-down?** There should be no horizon, no perspective, no visible sky, and no cast shadows.
2. **Tileable?** In the 2×2 panel, there should be no visible seam line along the centre cross
   or a change of tone at the edges.
3. **Natural colours?** Muted greens, browns and ochres, not neon or oversaturated.
4. **Right scale?** Plant or stone size should match the "covering N m × N m" hint in the prompt.
   Regenerate with a different hint if the texture reads as a close-up or as a wide field.

## Seam score

`--check-seams` rolls the image by half its width and half its height, so the wrap seam sits in
the centre. It then compares the difference across that seam with the average difference between
neighbouring pixels in the image.

- **About 1.0:** the seam differs from ordinary texture detail by the same amount as neighbouring
  pixels do. The seam is invisible.
- **1.0–1.5:** acceptable. Check the 2×2 panel by eye.
- **Above about 1.5:** a visible seam. Regenerate with another seed, or check the prompt for a
  horizon or a large single object near the edge.

The sidecar stores `seam_score` as `{x, y, max}`. `max` is the worse of the two axes and is the
number shown on the contact sheet.

The score is a numeric check and not a substitute for looking at the 2×2 panel. A noisy texture
can score near 1.0 even when a large-scale gradient is visible.

## Where outputs go

- **Outputs:** `$TEXGEN_OUT` (default `<repo>/.temp/texgen/out`), one folder per run, named
  `<YYYYmmdd-HHMMSS>_<preset|all>`.
- **HF cache:** `$TEXGEN_HF_CACHE` (default `<repo>/.temp/texgen/hf_cache`). Holds the SDXL weights
  and the VAE, about 7.5 GB.
- Both folders are under the gitignored `.temp/`. Nothing is written to `/tmp`.
- To keep the model and outputs across worktree cleanup, point both variables at a directory
  outside the worktree:

  ```bash
  export TEXGEN_HF_CACHE=/home/erik/Documents/falcon-infinite/.temp/texgen/hf_cache
  export TEXGEN_OUT=/home/erik/Documents/falcon-infinite/.temp/texgen/out
  ```

The container runs as your host uid and gid (`HOST_UID`/`HOST_GID`, set by the wrapper), so the
output files are owned by you and not by root. The wrapper creates the bind-mount folders itself
for the same reason: if Docker creates a missing bind-mount source, it makes it root-owned.

## Assessing tiles: Texture Lab

A dev-only page at `/__texlab/` on the Vite dev server (`npm run dev`, then open
`http://localhost:5173/__texlab/`). It reads `<texgen out>/<run>/` directly, so no copy step is needed.
Out dir: `$TEXLAB_DIR` if set, else `<repo>/.temp/texgen/out`, else the main checkout's
`.temp/texgen/out` when running from a git worktree. Not included in `npm run build`.

- **Runs / tiles (left):** pick a run and filter by preset. Thumbnails show the rating colour.
- **Seam:** 3×3 tiling with magenta tile edges, plus `seam_score` (≤1.2 seamless, ≤1.5 borderline).
- **Scale:** tiles repeated at a chosen camera distance (fov 60, 1080 px). Shows texel size and
  the distance at which one texel equals one screen pixel. Use it to spot visible repetition.
- **Compare:** the game's ortho tile (1:1 texel scale, native gutter cropped) next to this tile repeated
  at the same metres-per-texel. Falls back to `vipava_ortho_hd.jpg` if the tile is missing.
- **Meta:** the JSON sidecar, prompt and negative prompt.
- **Rating:** Keep / Maybe / Reject (keys 1/2/3), with an optional note. Saved atomically to
  `<out>/ratings.json`. Keys: ←/→ move between tiles.
- **Open in game preview:** copies `node scripts/dev/falcon.mjs texlab_preview '{"file":"<run>/<name>","cls":"<class>"}'`.
  The class defaults to the landuse class the preset maps to (`orchard`, `vineyard`, `scrub`, `rock`,
  `farmland` or `meadow`). `texlab_preview` is not implemented yet; the command is a placeholder.

Server code: `mcp/texlab.mjs` (routes `/__texlab/api/runs`, `/__texlab/file/<run>/<name>`,
`POST /__texlab/api/rate`). Tests: `tests/texlab_test.mjs`.

## Adding a preset

Edit `tools/texgen/presets.json`. No rebuild is needed, because the file is bind-mounted into the
container.

```json
"my_class": {
  "positive": "description of the ground, covering 20 m x 20 m",
  "negative_extra": "things to avoid for this class",
  "steps": 30,
  "cfg": 6.0,
  "seeds": [11, 22, 33, 44]
}
```

- `positive` is combined with the shared `style_suffix`. Only the subject goes in `positive`.
- `negative_extra` is appended to the shared `negative` list.
- `negative` (instead of `negative_extra`) replaces the shared list entirely. Use it rarely.
- `steps`, `cfg` and `seeds` override the `defaults` block.
- Run `scripts/texgen.sh --list` to confirm the preset is picked up.

## Prompting tips for nadir, tileable ground

- **Name the viewpoint first, then the subject.** The shared suffix already says "top-down nadir
  aerial photo, orthographic". Keep the subject short and concrete: a crop, a surface, a stone
  type.
- **Say what fills the frame.** "Covering the whole frame", "dense", "uniform" and "evenly spaced"
  help the model fill the edges. Without them, you often get a centred object on a plain ground.
- **Avoid single objects and focal points.** A lone tree, a path or a building will not tile.
- **Use rows and repetition for crops.** Rows of vines or maize tile well when they run evenly
  across the frame. Phrases like "running across the image" help.
- **Keep prompts short.** SDXL's text encoders read about 77 tokens. Anything longer is silently
  truncated, so the tail of the style suffix can disappear. Check the sidecar `prompt` if a result
  ignores a late instruction.
- **Avoid "grid" in negative prompts** for orchards and vineyards. It removes the regular pattern
  that makes them read as crops.
- **Moderate CFG works best.** 5.5–7.0 keeps colours natural. Higher values produce oversaturated
  results and hard edges.

## Enhancing real imagery (img2img) and free prompts

Two extra modes sit beside the preset txt2img runs.

- **Free prompt:** `scripts/texgen.sh --prompt "<text>" --name <label> --seeds 2`. Runs
  txt2img with your own positive prompt (the style suffix and negative prompt still apply).
  `--preset` and `--prompt` are mutually exclusive.
- **Enhance a real crop (img2img):** `scripts/texgen.sh --from-image /in/<crop>.png --prompt "<text>" --strength 0.25,0.4 --seeds 2`.
  The input is a square PNG placed in `TEXGEN_IN` (default `.temp/texgen/in`, mounted read-only at
  `/in`). `--strength` is a comma list in 0.05–0.95 (default 0.35). Low values keep the real
  structure; high values follow the prompt more. Each run writes `source.png` alongside the outputs.

**Cutting a crop from the real ortho:** `scripts/texgen_crop.py` stitches the native ortho tiles
(`public/media/ortho_tiles`, 8.33 m/px) into a square at a world position, with
`--x/--z` or `--place <name>` (from `vipava_places.json`), `--size-m` and `--px`. It writes a PNG and
a `.json` sidecar (tiles used, native m/px, upscale factor). It is PIL-only and uses the tiles, not
the HD JPG (about 9.8 m/px), so it keeps more detail. Check the mapping with a known town first:
`--place Ljubljana --size-m 1500` shows the city grid and the river loop.

**Defaults for img2img:**

- Tiling is **off** by default (`--tile` turns it on). Seamless wrap is for tileable txt2img
  textures; a real crop is not meant to tile.
- **Colour match** is on by default. It transfers the Lab mean and standard deviation of the source
  crop onto the output (`--no-color-match` turns it off), so the generated colours stay close to
  the real imagery.
- The sidecar records `mode`, `source_image`, `strength`, `effective_steps` (`int(steps*strength)`)
  and `color_match`.

**Presets added:** `karst_limestone_outcrop` (bare pale limestone with bedding joints) and
`karst_scree_slope` (loose angular rock fragments with sparse shrub tufts). Both use cfg 6.5.

**Resolution limit:** the native ortho is 8.33 m/px. A 150 m crop is only about 18 px, which is
upscaled about 57× to 1024 px. img2img then invents most of the detail. A 600 m crop is about 72 px
(about 10× upscale). Larger crops carry more real structure but cover more ground than one
texture. Expect the enhance mode to mostly re-texture the colour and layout, not add accurate
rock detail. Plan the strength accordingly (higher strength needed for small crops).

## Integration — see tg2

**Pending.** The generated textures are not yet baked into the terrain detail layer. The planned
integration (task tg2 or tg3) will:

- map each landuse class to a preset;
- decide the world-space scale (the "covering N m" hint);
- decide how the albedo and normal maps are sampled and blended with the existing procedural
  ground.

Until then, nothing in `src/` or `theaters/` reads these outputs.

## Swapping models

The model id is a config value (`presets.json` → `"model"`, or `--model` on the command line). The
VAE id is `"vae"`.

| Model | Notes |
| --- | --- |
| `stabilityai/stable-diffusion-xl-base-1.0` (default) | Good trade-off: about 7 GB, fits 16 GB, 30 steps, CFG 6. Pipeline is `StableDiffusionXLPipeline`. |
| FLUX.1-schnell | Better prompt following and detail, fewer steps (about 4). Needs a different pipeline class (`FluxPipeline`), about 24 GB unquantised, so it needs offload or quantisation on this card. Not wired up. |
| Other SDXL fine-tunes | Work through the same pipeline. Check the license and that the repo has an fp16 variant. |

Switching to a non-SDXL model means changing the pipeline class in `generate.py` (`load_pipeline`).
The circular padding patch applies to any `diffusers` model whose UNet and VAE use `Conv2d`. FLUX
uses transformer blocks and needs its own patch.

## Troubleshooting

**Out of memory (CUDA OOM during generation or VAE decode)**

1. Lower the size: `--size 768` (or `--size 512` for a quick check).
2. Add `--cpu-offload`. It is slower, but cuts peak VRAM a lot.
3. Close other GPU programs (games, the dev server with a browser on the GPU).
4. Check `nvidia-smi` for other processes holding VRAM.

**`permission denied` or root-owned files in `.temp/texgen/`**

- The wrapper passes your uid and gid. If you ran `docker compose` directly, export `HOST_UID=$(id -u)`
  and `HOST_GID=$(id -g)` first.
- Root-owned files already exist: `sudo chown -R "$USER" .temp/texgen`, then rerun.

**`could not select device driver "nvidia" with capabilities: [[gpu]]`**

- The NVIDIA Container Toolkit is missing or not registered with Docker. Install it, then run
  `sudo nvidia-ctk runtime configure --runtime=docker` and restart Docker.
- If you use CDI instead of the legacy runtime, `gpus: all` may not work. Use the CDI device
  directly, for example `docker run --device nvidia.com/gpu=all ...`. Check that CDI specs exist
  under `/etc/cdi/` (`sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`).

**`nvidia-smi` works on the host but not in the container**

- Run the check in [Prerequisites](#prerequisites). If it fails, the toolkit is the problem, not
  this project.

**Model download stalls or fails**

- Re-run the same command. Hugging Face resumes partial downloads from the HF cache.
- Check that `$TEXGEN_HF_CACHE` is writable and has about 8 GB free.

**Black or NaN images**

- The fp16-safe VAE is already the default. If you change `vae`, use an fp16-safe VAE.
