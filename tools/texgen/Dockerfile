# Local SDXL ground-texture generator. See docs/features/43-local-texture-generation.md
# Base: PyTorch with CUDA 12.4 runtime + cuDNN 9 (no compiler toolchain needed).
FROM pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/hf_cache \
    HF_HUB_DISABLE_TELEMETRY=1 \
    TEXGEN_OUT=/out

# Pinned for reproducibility; all are pure-Python wheels on top of the base torch.
RUN pip install \
      diffusers==0.31.0 \
      transformers==4.46.3 \
      accelerate==1.1.1 \
      safetensors==0.4.5 \
      pillow \
      numpy

WORKDIR /app
COPY generate.py presets.json /app/

# The compose file bind-mounts presets.json read-only so prompt edits do not
# require a rebuild; the COPY above is the fallback when run without compose.
ENTRYPOINT ["python3", "-u", "/app/generate.py"]
CMD ["--help"]
