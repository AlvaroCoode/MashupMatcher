from pathlib import Path
import uuid
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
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


class MatchRequest(BaseModel):
    sha256_a: str
    sha256_b: str


def _find_file_by_sha256(sha256: str) -> Path:
    storage_path = Path(settings.storage_dir)
    for ext in settings.allowed_extensions:
        candidate = storage_path / f"{sha256}{ext}"
        if candidate.exists():
            return candidate
    raise HTTPException(status_code=404, detail=f"No se encontró el archivo para sha256={sha256}")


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