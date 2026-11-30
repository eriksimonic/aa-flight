# tools/texgen — local seamless ground textures

Local SDXL texture generator running in Docker on the GPU. Produces tileable, top-down ground
textures for field and landuse classes.

Full documentation: [docs/features/43-local-texture-generation.md](../../docs/features/43-local-texture-generation.md)

Quick start (from the repo root):

```bash
scripts/texgen.sh --list
scripts/texgen.sh --preset wheat_field_ripe --seeds 2
```

Outputs go to `.temp/texgen/out/` (override with `TEXGEN_OUT`). The model cache goes to
`.temp/texgen/hf_cache/` (override with `TEXGEN_HF_CACHE`).
