import librosa
import numpy as np

PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Mapeo estándar (pitch_class_index, mode) -> código Camelot
# mode: 1 = mayor (B), 0 = menor (A)
CAMELOT_MAP: dict[tuple[int, int], str] = {
    (0, 1): "8B",  (0, 0): "5A",
    (1, 1): "3B",  (1, 0): "12A",
    (2, 1): "10B", (2, 0): "7A",
    (3, 1): "5B",  (3, 0): "2A",
    (4, 1): "12B", (4, 0): "9A",
    (5, 1): "7B",  (5, 0): "4A",
    (6, 1): "2B",  (6, 0): "11A",
    (7, 1): "9B",  (7, 0): "6A",
    (8, 1): "4B",  (8, 0): "1A",
    (9, 1): "11B", (9, 0): "8A",
    (10, 1): "6B", (10, 0): "3A",
    (11, 1): "1B", (11, 0): "10A",
}

# Perfiles Krumhansl-Schmuckler para estimar mayor/menor
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def _normalize(vec: np.ndarray) -> np.ndarray:
    norm = np.linalg.norm(vec)
    return vec / norm if norm > 0 else vec


MAJOR_NORM = _normalize(MAJOR_PROFILE)
MINOR_NORM = _normalize(MINOR_PROFILE)


def estimate_key_and_camelot(y: np.ndarray, sr: int) -> dict:
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
    chroma_mean = _normalize(np.mean(chroma, axis=1))

    best_score = -1.0
    best_key = (0, 1)

    for root in range(12):
        maj_score = float(np.dot(chroma_mean, np.roll(MAJOR_NORM, root)))
        if maj_score > best_score:
            best_score = maj_score
            best_key = (root, 1)

        min_score = float(np.dot(chroma_mean, np.roll(MINOR_NORM, root)))
        if min_score > best_score:
            best_score = min_score
            best_key = (root, 0)

    root_idx, mode = best_key
    note_name = PITCH_CLASSES[root_idx]
    mode_label = "major" if mode == 1 else "minor"
    camelot = CAMELOT_MAP.get((root_idx, mode), "?")

    return {
        "key": f"{note_name} {'Maj' if mode == 1 else 'Min'}",
        "key_root_idx": root_idx,
        "mode": mode_label,
        "camelot": camelot,
        "confidence": round(max(0.0, min(1.0, (best_score + 1.0) / 2.0)), 2),
    }


def analyze_audio_file(file_path: str) -> dict:
    # Limitamos a los primeros 120s para diagnóstico rápido en Fase 1
    y, sr = librosa.load(file_path, sr=22050, mono=True, duration=120.0)
    duration_sec = float(librosa.get_duration(y=y, sr=sr))

    tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
    bpm = float(np.asarray(tempo).item())
    beat_times = librosa.frames_to_time(beat_frames, sr=sr).tolist()
    downbeat_times = beat_times[::4]  # Estimación simple de compás 4/4
    estimated_bars = len(downbeat_times)

    key_info = estimate_key_and_camelot(y, sr)

    return {
        "bpm": round(bpm, 2),
        "key": key_info["key"],
        "key_root_idx": key_info["key_root_idx"],
        "mode": key_info["mode"],
        "camelot": key_info["camelot"],
        "key_confidence": key_info["confidence"],
        "duration_sec": round(duration_sec, 2),
        "beats_count": len(beat_times),
        "estimated_bars": estimated_bars,
        "first_downbeat_sec": round(downbeat_times[0], 3) if downbeat_times else 0.0,
    }