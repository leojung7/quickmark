"""QuickMark reference inference service. No trained model is bundled.
Install: pip install fastapi uvicorn python-multipart pillow
Set QUICKMARK_MODEL_PLUGIN to an importable Python module exposing predict(image: PIL.Image)->dict.
Run: uvicorn app:app --host 127.0.0.1 --port 8000 (from server directory).
Deploy behind HTTPS, authentication, request limits and an explicit CORS allowlist.
"""
import importlib
import io
import os
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image, UnidentifiedImageError

app = FastAPI(title="QuickMark model adapter", version="0.1")
origins = [x.strip() for x in os.getenv("QUICKMARK_ALLOWED_ORIGINS", "").split(",") if x.strip()]
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["POST"], allow_headers=["Content-Type"])
MAX_IMAGE_BYTES = 25 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 16_000_000

@app.post("/analyze")
async def analyze(image: UploadFile = File(...)):
    plugin_name = os.getenv("QUICKMARK_MODEL_PLUGIN", "").strip()
    if not plugin_name:
        raise HTTPException(503, "No validated model configured. Set QUICKMARK_MODEL_PLUGIN.")
    payload = await image.read(MAX_IMAGE_BYTES + 1)
    if len(payload) > MAX_IMAGE_BYTES:
        raise HTTPException(413, "Image exceeds 25 MB")
    try:
        source = Image.open(io.BytesIO(payload))
        if source.format not in ("PNG", "JPEG", "WEBP"):
            raise HTTPException(415, "Only PNG, JPEG and WebP are accepted")
        source.verify()
        source = Image.open(io.BytesIO(payload))
        source.load()
        if source.width * source.height > 16_000_000:
            raise HTTPException(413, "Image exceeds 16 megapixels")
        rgb = source.convert("RGB")
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(422, "Invalid or unsupported image")
    # Plugin contract: {label: ai|human|uncertain, score: confidence for label}.
    # eval_holdout.py expects ai_probability: P(AI); adapters must map
    # label=ai -> score, label=human -> 1-score, uncertain -> abstain.
    try:
        plugin = importlib.import_module(plugin_name)
        result = plugin.predict(rgb)
    except Exception:
        raise HTTPException(503, "Model inference unavailable")
    if not isinstance(result, dict) or result.get("label") not in ("ai", "human", "uncertain"):
        raise HTTPException(502, "Invalid model output")
    score = result.get("score")
    if not isinstance(score, (float, int)) or isinstance(score, bool) or not 0 <= score <= 1:
        raise HTTPException(502, "Invalid model confidence")
    return result
