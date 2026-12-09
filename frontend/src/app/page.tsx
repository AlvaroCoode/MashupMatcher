"use client";
import { useState } from "react";

interface TrackAnalysis {
  bpm: number;
  key: string;
  camelot: string;
  duration_sec: number;
  estimated_bars: number;
}

interface UploadResult {
  job_id: string;
  sha256: string;
  filename: string;
  cached: boolean;
  status: string;
  analysis: TrackAnalysis;
}

interface MatchResponse {
  track_a: TrackAnalysis;
  track_b: TrackAnalysis;
  match: {
    score: number;
    verdict: string;
    bpm_diff: number;
    tempo_relation: string;
    suggested_tempo_change_pct: number;
    suggested_semitone_shift: number;
    harmonic_note: string;
    suggestions: string[];
  };
}

export default function HomePage() {
  const [trackA, setTrackA] = useState<UploadResult | null>(null);
  const [trackB, setTrackB] = useState<UploadResult | null>(null);
  const [matchData, setMatchData] = useState<MatchResponse | null>(null);
  const [loadingSlot, setLoadingSlot] = useState<"A" | "B" | null>(null);
  const [analyzingMatch, setAnalyzingMatch] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleUpload(slot: "A" | "B", file: File | undefined) {
    if (!file) return;
    setError(null);
    setMatchData(null);
    setLoadingSlot(slot);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("http://localhost:8000/api/tracks/upload", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Error al subir y analizar el tema");
      }

      if (slot === "A") setTrackA(data);
      else setTrackB(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error inesperado");
    } finally {
      setLoadingSlot(null);
    }
  }

  async function handleMatch() {
    if (!trackA || !trackB) return;
    setError(null);
    setAnalyzingMatch(true);

    try {
      const res = await fetch("http://localhost:8000/api/match/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sha256_a: trackA.sha256,
          sha256_b: trackB.sha256,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "No se pudo calcular el match");
      }

      setMatchData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al calcular el match");
    } finally {
      setAnalyzingMatch(false);
    }
  }

  return (
    <main style={{ maxWidth: 820, margin: "40px auto", padding: 24, fontFamily: "sans-serif" }}>
      <h1>MashupMatcher — Fase 1: Diagnóstico de Match</h1>
      <p>Sube dos temas (MP3 o WAV) para ver su BPM, tonalidad/Camelot y si encajan juntos.</p>

      {error && <p style={{ color: "crimson" }}>{error}</p>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginTop: 24 }}>
        <section style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16 }}>
          <h2>Tema A</h2>
          <input
            type="file"
            accept=".mp3,.wav,audio/*"
            onChange={(e) => handleUpload("A", e.target.files?.[0])}
          />
          {loadingSlot === "A" && <p>Analizando Tema A...</p>}
          {trackA?.analysis && (
            <ul style={{ marginTop: 12, paddingLeft: 18 }}>
              <li><strong>BPM:</strong> {trackA.analysis.bpm}</li>
              <li><strong>Tonalidad:</strong> {trackA.analysis.key} ({trackA.analysis.camelot})</li>
              <li><strong>Compases aprox.:</strong> {trackA.analysis.estimated_bars}</li>
            </ul>
          )}
        </section>

        <section style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16 }}>
          <h2>Tema B</h2>
          <input
            type="file"
            accept=".mp3,.wav,audio/*"
            onChange={(e) => handleUpload("B", e.target.files?.[0])}
          />
          {loadingSlot === "B" && <p>Analizando Tema B...</p>}
          {trackB?.analysis && (
            <ul style={{ marginTop: 12, paddingLeft: 18 }}>
              <li><strong>BPM:</strong> {trackB.analysis.bpm}</li>
              <li><strong>Tonalidad:</strong> {trackB.analysis.key} ({trackB.analysis.camelot})</li>
              <li><strong>Compases aprox.:</strong> {trackB.analysis.estimated_bars}</li>
            </ul>
          )}
        </section>
      </div>

      <div style={{ marginTop: 24 }}>
        <button
          disabled={!trackA || !trackB || analyzingMatch}
          onClick={handleMatch}
          style={{ padding: "10px 18px", cursor: trackA && trackB ? "pointer" : "not-allowed" }}
        >
          {analyzingMatch ? "Calculando match..." : "Comprobar Match A + B"}
        </button>
      </div>

      {matchData && (
        <section style={{ border: "1px solid #bbb", borderRadius: 8, padding: 20, marginTop: 24 }}>
          <h2>Resultado: {matchData.match.verdict} ({matchData.match.score}/100)</h2>
          <p><strong>Armonía:</strong> {matchData.match.harmonic_note}</p>
          <p>
            <strong>Diferencia de BPM:</strong> {matchData.match.bpm_diff} (relación {matchData.match.tempo_relation})
          </p>
          <h3>Sugerencias prácticas</h3>
          <ul>
            {matchData.match.suggestions.map((tip, idx) => (
              <li key={idx}>{tip}</li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}