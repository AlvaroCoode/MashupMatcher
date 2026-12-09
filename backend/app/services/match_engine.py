def _parse_camelot(code: str) -> tuple[int, str] | None:
    if not code or len(code) < 2:
        return None
    letter = code[-1].upper()
    if letter not in ("A", "B"):
        return None
    try:
        num = int(code[:-1])
    except ValueError:
        return None
    if not (1 <= num <= 12):
        return None
    return num, letter


def _camelot_distance(code_a: str, code_b: str) -> tuple[int, str]:
    parsed_a = _parse_camelot(code_a)
    parsed_b = _parse_camelot(code_b)
    if not parsed_a or not parsed_b:
        return 6, "Tonalidad no identificada"

    num_a, let_a = parsed_a
    num_b, let_b = parsed_b

    if num_a == num_b and let_a == let_b:
        return 0, "Misma tonalidad (match directo)"
    if num_a == num_b and let_a != let_b:
        return 1, "Relativa mayor/menor (cambio suave)"

    # Distancia circular en rueda Camelot (1..12)
    diff_num = min(abs(num_a - num_b), 12 - abs(num_a - num_b))
    if diff_num == 1 and let_a == let_b:
        return 1, "Paso adyacente en rueda Camelot (+1/-1)"
    if diff_num == 2 and let_a == let_b:
        return 2, "Salto energético en Camelot (+2/-2)"

    return min(6, diff_num + (1 if let_a != let_b else 0)), "Choque armónico (conviene ajustar semitonos)"


def _suggest_semitone_shift(root_a: int, root_b: int) -> int:
    # Cuántos semitonos mover B para acercar su raíz a la de A (-6 a +6)
    diff = (root_a - root_b) % 12
    if diff > 6:
        diff -= 12
    return diff


def calculate_match(track_a: dict, track_b: dict) -> dict:
    bpm_a = float(track_a["bpm"])
    bpm_b = float(track_b["bpm"])

    # Evaluamos tempo directo y doble/mitad tempo (ej. 90 BPM vs 180 BPM)
    candidates = [
        ("1x", bpm_b),
        ("2x", bpm_b * 2.0),
        ("0.5x", bpm_b * 0.5),
    ]

    best_mode, effective_bpm_b = min(
        candidates,
        key=lambda item: abs(bpm_a - item[1]),
    )

    bpm_diff = round(effective_bpm_b - bpm_a, 2)
    abs_bpm_diff = abs(bpm_diff)
    tempo_adjust_pct = round(((bpm_a - effective_bpm_b) / effective_bpm_b) * 100, 2) if effective_bpm_b else 0.0

    # Puntuación de tempo (0 a 50 puntos)
    if abs_bpm_diff <= 2:
        tempo_score = 50
    elif abs_bpm_diff <= 6:
        tempo_score = 40
    elif abs_bpm_diff <= 12:
        tempo_score = 25
    else:
        tempo_score = 10

    # Puntuación armónica (0 a 50 puntos)
    cam_dist, cam_reason = _camelot_distance(track_a["camelot"], track_b["camelot"])
    harmonic_scores = {0: 50, 1: 42, 2: 30}
    harmonic_score = harmonic_scores.get(cam_dist, 12)

    total_score = min(100, tempo_score + harmonic_score)

    if total_score >= 80:
        verdict = "Excelente match"
    elif total_score >= 55:
        verdict = "Match viable con ajustes"
    else:
        verdict = "Requiere ajuste notable"

    semitone_shift = _suggest_semitone_shift(track_a["key_root_idx"], track_b["key_root_idx"])

    suggestions: list[str] = []
    if best_mode != "1x":
        suggestions.append(f"Tema B detectado a {bpm_b} BPM; encaja en relación {best_mode} ({round(effective_bpm_b, 2)} BPM).")
    if abs(tempo_adjust_pct) > 0.3:
        sign = "+" if tempo_adjust_pct > 0 else ""
        suggestions.append(f"Ajusta el tempo del Tema B en {sign}{tempo_adjust_pct}% para igualar los {bpm_a} BPM del Tema A.")
    else:
        suggestions.append("El tempo ya está prácticamente igualado.")

    if cam_dist > 1 and semitone_shift != 0:
        s_sign = "+" if semitone_shift > 0 else ""
        suggestions.append(f"Prueba transponer el Tema B {s_sign}{semitone_shift} semitonos para acercarlo a la tonalidad del Tema A.")
    else:
        suggestions.append(cam_reason + ".")

    return {
        "score": total_score,
        "verdict": verdict,
        "bpm_diff": bpm_diff,
        "tempo_relation": best_mode,
        "suggested_tempo_change_pct": tempo_adjust_pct,
        "suggested_semitone_shift": semitone_shift,
        "harmonic_note": cam_reason,
        "suggestions": suggestions,
    }