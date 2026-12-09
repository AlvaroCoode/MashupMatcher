import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import redis

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
STEMS_DIR = Path(os.getenv("STEMS_DIR", "./storage/stems"))
DEMUCS_MODEL = os.getenv("DEMUCS_MODEL", "htdemucs")
STEM_NAMES = ("vocals", "drums", "bass", "other")

r = redis.Redis.from_url(REDIS_URL, decode_responses=True)


def _status_key(sha256: str) -> str:
    return f"mashup:stems:{sha256}"


def _stem_output_dir(sha256: str) -> Path:
    return STEMS_DIR / sha256


def _existing_stems(sha256: str) -> dict[str, str]:
    out_dir = _stem_output_dir(sha256)
    found: dict[str, str] = {}
    for stem in STEM_NAMES:
        wav_path = out_dir / f"{stem}.wav"
        if wav_path.exists() and wav_path.stat().st_size > 0:
            found[stem] = str(wav_path)
    return found


def _set_status(
    sha256: str,
    status: str,
    stems: dict[str, str] | None = None,
    error: str | None = None,
) -> None:
    payload = {
        "sha256": sha256,
        "status": status,
        "model": DEMUCS_MODEL,
        "stems": stems or {},
        "error": error,
    }
    r.set(_status_key(sha256), json.dumps(payload))


def run_demucs_separation(audio_path: Path, sha256: str) -> dict[str, str]:
    final_dir = _stem_output_dir(sha256)
    final_dir.mkdir(parents=True, exist_ok=True)

    temp_raw_dir = final_dir / "_raw_demucs"
    if temp_raw_dir.exists():
        shutil.rmtree(temp_raw_dir)
    temp_raw_dir.mkdir(parents=True, exist_ok=True)

    # Evita libtorchcodec en Windows leyendo con soundfile/ffmpeg y guardando .wav con soundfile.
    demucs_runner_code = (
        "import os, subprocess, sys, tempfile, soundfile as sf, torch, torchaudio as ta\n"
        "from demucs import separate\n"
        "def _sf_load(uri, *_args, **_kwargs):\n"
        "    path = str(uri)\n"
        "    try:\n"
        "        data, sr = sf.read(path, dtype='float32', always_2d=True)\n"
        "        tensor = torch.from_numpy(data.T.copy())\n"
        "        return tensor, int(sr)\n"
        "    except Exception:\n"
        "        with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tmp:\n"
        "            tmp_wav = tmp.name\n"
        "        try:\n"
        "            subprocess.run(['ffmpeg', '-y', '-i', path, tmp_wav], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)\n"
        "            data, sr = sf.read(tmp_wav, dtype='float32', always_2d=True)\n"
        "            tensor = torch.from_numpy(data.T.copy())\n"
        "            return tensor, int(sr)\n"
        "        finally:\n"
        "            if os.path.exists(tmp_wav):\n"
        "                os.remove(tmp_wav)\n"
        "def _sf_save(uri, src, sample_rate, channels_first=True, **_kwargs):\n"
        "    path = str(uri)\n"
        "    if path.lower().endswith('.wav'):\n"
        "        arr = src.detach().cpu().numpy()\n"
        "        if channels_first and arr.ndim == 2:\n"
        "            arr = arr.T\n"
        "        sf.write(path, arr, int(sample_rate))\n"
        "        return\n"
        "    raise RuntimeError(f'Formato no soportado: {path}')\n"
        "ta.load = _sf_load\n"
        "ta.save = _sf_save\n"
        "sys.argv = ['demucs', '-n', sys.argv[1], '-d', 'cuda', '-o', sys.argv[2], sys.argv[3]]\n"
        "separate.main()\n"
    )

    cmd = [
        sys.executable,
        "-c",
        demucs_runner_code,
        DEMUCS_MODEL,
        str(temp_raw_dir),
        str(audio_path),
    ]

    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        details = (result.stderr or "").strip() or (result.stdout or "").strip() or "sin salida de error"
        raise RuntimeError(f"Demucs falló (código {result.returncode}): {details}")

    # Demucs guarda los stems en <temp_raw_dir>/<model>/<track_stem_name>/<stem>.wav
    model_folder = temp_raw_dir / DEMUCS_MODEL
    track_folders = [p for p in model_folder.iterdir() if p.is_dir()] if model_folder.exists() else []
    if not track_folders:
        raise RuntimeError("No se encontró la carpeta de salida generada por Demucs.")

    source_track_dir = track_folders[0]
    stems_map: dict[str, str] = {}

    for stem in STEM_NAMES:
        src_wav = source_track_dir / f"{stem}.wav"
        if not src_wav.exists():
            raise RuntimeError(f"Falta el stem '{stem}.wav' en la salida de Demucs.")
        dst_wav = final_dir / f"{stem}.wav"
        shutil.move(str(src_wav), str(dst_wav))
        stems_map[stem] = str(dst_wav)

    shutil.rmtree(temp_raw_dir, ignore_errors=True)
    return stems_map


def process_job(job: dict) -> None:
    sha256 = job["sha256"]
    audio_path = Path(job["path"])

    # Caché por hash SHA-256: si los 4 stems ya existen en disco, no reejecutamos Demucs
    cached_stems = _existing_stems(sha256)
    if len(cached_stems) == len(STEM_NAMES):
        _set_status(sha256, "ready", stems=cached_stems)
        print(f"[cache-hit] sha256={sha256} stems listos")
        return

    _set_status(sha256, "processing")
    print(f"[processing] sha256={sha256} modelo={DEMUCS_MODEL} archivo={audio_path}")

    if not audio_path.exists():
        _set_status(sha256, "failed", error=f"Archivo de audio no encontrado: {audio_path}")
        return

    try:
        stems_map = run_demucs_separation(audio_path, sha256)
        _set_status(sha256, "ready", stems=stems_map)
        print(f"[ready] sha256={sha256} separación completada")
    except Exception as exc:
        _set_status(sha256, "failed", error=str(exc))
        print(f"[failed] sha256={sha256} error={exc}")


def run() -> None:
    STEMS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"MashupMatcher Demucs worker escuchando en 'mashup:stems_queue' (modelo={DEMUCS_MODEL})...")
    while True:
        item = r.blpop("mashup:stems_queue", timeout=5)
        if not item:
            continue
        _, raw_payload = item
        job = json.loads(raw_payload)
        process_job(job)


if __name__ == "__main__":
    run()