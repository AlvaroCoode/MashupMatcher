import json
from pathlib import Path
import uuid
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
import redis

from app.config import settings
from app.services.audio_storage import validate_and_save_audio
from app.services.audio_analyzer import analyze_audio_file
from app.services.match_engine import calculate_match

app = FastAPI(title=settings.app_name)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

redis_client = redis.Redis.from_url(settings.redis_url, decode_responses=True)
VALID_STEMS = ("vocals", "drums", "bass", "other")


class MatchRequest(BaseModel):
    sha256_a: str
    sha256_b: str


class StemSeparateRequest(BaseModel):
    sha256: str


def _find_file_by_sha256(sha256: str) -> Path:
    storage_path = Path(settings.storage_dir)
    for ext in settings.allowed_extensions:
        candidate = storage_path / f"{sha256}{ext}"
        if candidate.exists():
            return candidate
    raise HTTPException(status_code=404, detail=f"No se encontró el archivo para sha256={sha256}")


def _stems_dir_for_hash(sha256: str) -> Path:
    return Path(settings.stems_dir) / sha256


def _get_ready_stems(sha256: str) -> dict[str, str]:
    out_dir = _stems_dir_for_hash(sha256)
    stems: dict[str, str] = {}
    for stem in VALID_STEMS:
        stem_file = out_dir / f"{stem}.wav"
        if stem_file.exists() and stem_file.stat().st_size > 0:
            stems[stem] = f"/api/stems/{sha256}/{stem}"
    return stems


@app.get("/health")
def health():
    return {"status": "ok", "service": settings.app_name}


@app.post("/api/tracks/upload")
def upload_track(file: UploadFile = File(...)):
    saved = validate_and_save_audio(file)
    job_id = str(uuid.uuid4())
    analysis = analyze_audio_file(saved["path"])

    return {
        "job_id": job_id,
        "sha256": saved["sha256"],
        "filename": saved["filename"],
        "cached": saved["cached"],
        "status": "analyzed",
        "analysis": analysis,
    }


@app.post("/api/match/analyze")
def analyze_match(payload: MatchRequest):
    file_a = _find_file_by_sha256(payload.sha256_a)
    file_b = _find_file_by_sha256(payload.sha256_b)

    analysis_a = analyze_audio_file(str(file_a))
    analysis_b = analyze_audio_file(str(file_b))
    match_report = calculate_match(analysis_a, analysis_b)

    return {
        "track_a": analysis_a,
        "track_b": analysis_b,
        "match": match_report,
    }


@app.post("/api/stems/separate")
def request_stem_separation(payload: StemSeparateRequest):
    audio_file = _find_file_by_sha256(payload.sha256)
    ready_stems = _get_ready_stems(payload.sha256)

    if len(ready_stems) == len(VALID_STEMS):
        return {
            "sha256": payload.sha256,
            "status": "ready",
            "cached": True,
            "stems": ready_stems,
        }

    status_key = f"mashup:stems:{payload.sha256}"
    existing_raw = redis_client.get(status_key)
    if existing_raw:
        existing = json.loads(existing_raw)
        if existing.get("status") in ("queued", "processing"):
            return {
                "sha256": payload.sha256,
                "status": existing["status"],
                "cached": False,
                "stems": {},
            }

    job_id = str(uuid.uuid4())
    queued_payload = {
        "sha256": payload.sha256,
        "status": "queued",
        "model": settings.demucs_model,
        "stems": {},
        "error": None,
    }
    redis_client.set(status_key, json.dumps(queued_payload))

    redis_client.rpush(
        "mashup:stems_queue",
        json.dumps({
            "job_id": job_id,
            "sha256": payload.sha256,
            "path": str(audio_file),
        }),
    )

    return {
        "job_id": job_id,
        "sha256": payload.sha256,
        "status": "queued",
        "cached": False,
        "stems": {},
    }


@app.get("/api/stems/{sha256}/status")
def get_stem_status(sha256: str):
    ready_stems = _get_ready_stems(sha256)
    if len(ready_stems) == len(VALID_STEMS):
        return {
            "sha256": sha256,
            "status": "ready",
            "stems": ready_stems,
            "error": None,
        }

    raw = redis_client.get(f"mashup:stems:{sha256}")
    if not raw:
        return {
            "sha256": sha256,
            "status": "not_started",
            "stems": {},
            "error": None,
        }

    data = json.loads(raw)
    return {
        "sha256": sha256,
        "status": data.get("status", "queued"),
        "stems": ready_stems if data.get("status") == "ready" else {},
        "error": data.get("error"),
    }


@app.get("/api/stems/{sha256}/{stem_name}")
def serve_stem_audio(sha256: str, stem_name: str):
    if stem_name not in VALID_STEMS:
        raise HTTPException(status_code=400, detail=f"Stem no válido: {stem_name}")

    stem_path = _stems_dir_for_hash(sha256) / f"{stem_name}.wav"
    if not stem_path.exists():
        raise HTTPException(status_code=404, detail=f"El stem '{stem_name}' aún no está disponible.")

    return FileResponse(
        path=str(stem_path),
        media_type="audio/wav",
        filename=f"{sha256[:12]}_{stem_name}.wav",
    )