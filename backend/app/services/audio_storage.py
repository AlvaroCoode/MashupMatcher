import hashlib
from pathlib import Path
from fastapi import UploadFile, HTTPException, status
from app.config import settings


def validate_and_save_audio(file: UploadFile) -> dict:
    filename = (file.filename or "").lower()
    if not filename.endswith(settings.allowed_extensions):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Formato no soportado. Usa archivos MP3 o WAV.",
        )

    max_bytes = settings.max_upload_mb * 1024 * 1024
    hasher = hashlib.sha256()
    chunks: list[bytes] = []
    total_size = 0

    while True:
        chunk = file.file.read(1024 * 1024)
        if not chunk:
            break
        total_size += len(chunk)
        if total_size > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"El archivo supera el límite de {settings.max_upload_mb} MB.",
            )
        hasher.update(chunk)
        chunks.append(chunk)

    sha256_hash = hasher.hexdigest()
    ext = Path(filename).suffix
    storage_path = Path(settings.storage_dir)
    storage_path.mkdir(parents=True, exist_ok=True)
    dest_file = storage_path / f"{sha256_hash}{ext}"

    cached = dest_file.exists()
    if not cached:
        with open(dest_file, "wb") as out:
            out.write(b"".join(chunks))

    return {
        "sha256": sha256_hash,
        "filename": file.filename,
        "size_bytes": total_size,
        "cached": cached,
        "path": str(dest_file),
    }