"use client";

import { useEffect, useRef, useState } from "react";

const API_BASE = "http://localhost:8000";
const STEM_NAMES = ["vocals", "drums", "bass", "other"] as const;
type StemName = (typeof STEM_NAMES)[number];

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

interface StemStatusResponse {
  sha256: string;
  status: "not_started" | "queued" | "processing" | "ready" | "failed";
  stems: Partial<Record<StemName, string>>;
  error: string | null;
}

interface StemDeckProps {
  title: string;
  sha256: string;
  bpm: number;
  estimatedBars: number;
  stems: Partial<Record<StemName, string>>;
}

function StemMultiTrackDeck({ title, sha256, bpm, estimatedBars, stems }: StemDeckProps) {
  const audioCtxRef = useRef<AudioContext | null>(null);
  const buffersRef = useRef<Partial<Record<StemName, AudioBuffer>>>({});
  const gainsRef = useRef<Partial<Record<StemName, GainNode>>>({});
  const sourcesRef = useRef<Partial<Record<StemName, AudioBufferSourceNode>>>({});
  const startOffsetRef = useRef<number>(0);
  const startContextTimeRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  const [loadingBuffers, setLoadingBuffers] = useState(false);
  const [deckError, setDeckError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const [volumes, setVolumes] = useState<Record<StemName, number>>({
    vocals: 1,
    drums: 1,
    bass: 1,
    other: 1,
  });
  const [muted, setMuted] = useState<Record<StemName, boolean>>({
    vocals: false,
    drums: false,
    bass: false,
    other: false,
  });
  const [solo, setSolo] = useState<Record<StemName, boolean>>({
    vocals: false,
    drums: false,
    bass: false,
    other: false,
  });

  const anySolo = STEM_NAMES.some((s) => solo[s]);

  function stopSourcesOnly() {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    for (const stem of STEM_NAMES) {
      const src = sourcesRef.current[stem];
      if (src) {
        try {
          src.onended = null;
          src.stop();
          src.disconnect();
        } catch {
          // Ignorar si ya estaba detenido
        }
        delete sourcesRef.current[stem];
      }
    }
  }

  function applyGains() {
    for (const stem of STEM_NAMES) {
      const gainNode = gainsRef.current[stem];
      if (!gainNode) continue;
      const audible = !muted[stem] && (!anySolo || solo[stem]);
      gainNode.gain.value = audible ? volumes[stem] : 0;
    }
  }

  useEffect(() => {
    applyGains();
  }, [volumes, muted, solo, anySolo]);

  useEffect(() => {
    let cancelled = false;

    async function loadAllStems() {
      stopSourcesOnly();
      setIsPlaying(false);
      setCurrentTime(0);
      startOffsetRef.current = 0;
      buffersRef.current = {};
      setDeckError(null);
      setLoadingBuffers(true);

      try {
        const AudioContextCtor =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = audioCtxRef.current ?? new AudioContextCtor();
        audioCtxRef.current = ctx;

        gainsRef.current = {};
        let maxDur = 0;

        for (const stem of STEM_NAMES) {
          const urlPath = stems[stem];
          if (!urlPath) continue;

          const fullUrl = urlPath.startsWith("http") ? urlPath : `${API_BASE}${urlPath}`;
          const res = await fetch(fullUrl);
          if (!res.ok) {
            throw new Error(`No se pudo descargar el stem '${stem}'`);
          }
          const arrBuf = await res.arrayBuffer();
          const audioBuf = await ctx.decodeAudioData(arrBuf);
          if (cancelled) return;

          buffersRef.current[stem] = audioBuf;
          if (audioBuf.duration > maxDur) maxDur = audioBuf.duration;

          const gain = ctx.createGain();
          gain.connect(ctx.destination);
          gainsRef.current[stem] = gain;
        }

        if (!cancelled) {
          setDuration(maxDur);
          applyGains();
        }
      } catch (err) {
        if (!cancelled) {
          setDeckError(err instanceof Error ? err.message : "Error cargando los stems en audio");
        }
      } finally {
        if (!cancelled) setLoadingBuffers(false);
      }
    }

    loadAllStems();

    return () => {
      cancelled = true;
      stopSourcesOnly();
    };
  }, [sha256, stems]);

  useEffect(() => {
    return () => {
      stopSourcesOnly();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  function updatePlayheadLoop() {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

    const elapsed = startOffsetRef.current + (ctx.currentTime - startContextTimeRef.current);
    if (elapsed >= duration && duration > 0) {
      stopSourcesOnly();
      startOffsetRef.current = 0;
      setCurrentTime(0);
      setIsPlaying(false);
      return;
    }

    setCurrentTime(Math.min(elapsed, duration));
    rafRef.current = requestAnimationFrame(updatePlayheadLoop);
  }

  async function handlePlay() {
    const ctx = audioCtxRef.current;
    if (!ctx || loadingBuffers || duration <= 0) return;

    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    stopSourcesOnly();
    applyGains();

    const offset = Math.min(startOffsetRef.current, Math.max(0, duration - 0.05));
    startContextTimeRef.current = ctx.currentTime;
    startOffsetRef.current = offset;

    for (const stem of STEM_NAMES) {
      const buf = buffersRef.current[stem];
      const gain = gainsRef.current[stem];
      if (!buf || !gain) continue;

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(gain);
      src.start(0, offset);
      sourcesRef.current[stem] = src;
    }

    setIsPlaying(true);
    rafRef.current = requestAnimationFrame(updatePlayheadLoop);
  }

  function handlePause() {
    const ctx = audioCtxRef.current;
    if (ctx && isPlaying) {
      const elapsed = startOffsetRef.current + (ctx.currentTime - startContextTimeRef.current);
      startOffsetRef.current = Math.min(elapsed, duration);
      setCurrentTime(startOffsetRef.current);
    }
    stopSourcesOnly();
    setIsPlaying(false);
  }

  function handleSeek(nextSec: number) {
    const clamped = Math.max(0, Math.min(nextSec, duration || 0));
    startOffsetRef.current = clamped;
    setCurrentTime(clamped);

    if (isPlaying) {
      handlePause();
      setTimeout(() => {
        handlePlay();
      }, 0);
    }
  }

  function toggleMute(stem: StemName) {
    setMuted((prev) => ({ ...prev, [stem]: !prev[stem] }));
  }

  function toggleSolo(stem: StemName) {
    setSolo((prev) => ({ ...prev, [stem]: !prev[stem] }));
  }

  function changeVolume(stem: StemName, val: number) {
    setVolumes((prev) => ({ ...prev, [stem]: val }));
  }

  const secondsPerBar = bpm > 0 ? (60 / bpm) * 4 : 2;
  const totalBars = estimatedBars > 0 ? estimatedBars : Math.max(1, Math.floor(duration / secondsPerBar));

  return (
    <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px dashed #ccc" }}>
      <h3>Multipista — {title}</h3>
      {loadingBuffers && <p>Cargando y decodificando stems en el navegador...</p>}
      {deckError && <p style={{ color: "crimson" }}>{deckError}</p>}

      {!loadingBuffers && duration > 0 && (
        <>
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 10 }}>
            <button
              onClick={isPlaying ? handlePause : handlePlay}
              style={{ padding: "6px 14px", cursor: "pointer" }}
            >
              {isPlaying ? "Pausa" : "Play"}
            </button>
            <button
              onClick={() => handleSeek(0)}
              style={{ padding: "6px 10px", cursor: "pointer" }}
            >
              Reiniciar
            </button>
            <span style={{ fontSize: 13 }}>
              {currentTime.toFixed(1)}s / {duration.toFixed(1)}s · {bpm} BPM (~{totalBars} compases)
            </span>
          </div>

          {/* Línea de tiempo + marcas de compás (beatgrid aproximado) */}
          <div style={{ marginBottom: 14 }}>
            <input
              type="range"
              min={0}
              max={duration}
              step={0.05}
              value={currentTime}
              onChange={(e) => handleSeek(parseFloat(e.target.value))}
              style={{ width: "100%", cursor: "pointer" }}
            />
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 11,
                color: "#666",
                marginTop: 2,
              }}
            >
              <span>Compás 1</span>
              <span>Compás {Math.max(2, Math.round(totalBars / 2))}</span>
              <span>~Compás {totalBars}</span>
            </div>
          </div>

          {/* Controles por stem */}
          <div style={{ display: "grid", gap: 8 }}>
            {STEM_NAMES.map((stem) => {
              const isMuted = muted[stem];
              const isSolo = solo[stem];
              const isAudible = !isMuted && (!anySolo || isSolo);

              return (
                <div
                  key={stem}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "8px 10px",
                    border: "1px solid #e2e2e2",
                    borderRadius: 6,
                    opacity: isAudible ? 1 : 0.55,
                  }}
                >
                  <strong style={{ width: 68, textTransform: "capitalize" }}>{stem}</strong>

                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => toggleMute(stem)}
                      style={{
                        padding: "3px 8px",
                        cursor: "pointer",
                        fontWeight: isMuted ? "bold" : "normal",
                      }}
                    >
                      {isMuted ? "Muted" : "Mute"}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleSolo(stem)}
                      style={{
                        padding: "3px 8px",
                        cursor: "pointer",
                        fontWeight: isSolo ? "bold" : "normal",
                      }}
                    >
                      Solo
                    </button>
                  </div>

                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                    Vol
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={volumes[stem]}
                      onChange={(e) => changeVolume(stem, parseFloat(e.target.value))}
                      style={{ width: 85, cursor: "pointer" }}
                    />
                    <span>{Math.round(volumes[stem] * 100)}%</span>
                  </label>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export default function HomePage() {
  const [trackA, setTrackA] = useState<UploadResult | null>(null);
  const [trackB, setTrackB] = useState<UploadResult | null>(null);
  const [matchData, setMatchData] = useState<MatchResponse | null>(null);
  const [loadingSlot, setLoadingSlot] = useState<"A" | "B" | null>(null);
  const [analyzingMatch, setAnalyzingMatch] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [stemStatusA, setStemStatusA] = useState<StemStatusResponse | null>(null);
  const [stemStatusB, setStemStatusB] = useState<StemStatusResponse | null>(null);

  async function handleUpload(slot: "A" | "B", file: File | undefined) {
    if (!file) return;
    setError(null);
    setMatchData(null);
    setLoadingSlot(slot);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch(`${API_BASE}/api/tracks/upload`, {
        method: "POST",
        body: formData,
      });

      const data: UploadResult = await res.json();
      if (!res.ok) {
        throw new Error((data as unknown as { detail?: string }).detail || "Error al subir y analizar el tema");
      }

      if (slot === "A") {
        setTrackA(data);
        setStemStatusA(null);
      } else {
        setTrackB(data);
        setStemStatusB(null);
      }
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
      const res = await fetch(`${API_BASE}/api/match/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sha256_a: trackA.sha256,
          sha256_b: trackB.sha256,
        }),
      });

      const data: MatchResponse = await res.json();
      if (!res.ok) {
        throw new Error((data as unknown as { detail?: string }).detail || "No se pudo calcular el match");
      }

      setMatchData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al calcular el match");
    } finally {
      setAnalyzingMatch(false);
    }
  }

  async function startStemSeparation(slot: "A" | "B", sha256: string) {
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/stems/separate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sha256 }),
      });

      const data: StemStatusResponse = await res.json();
      if (!res.ok) {
        throw new Error((data as unknown as { detail?: string }).detail || "No se pudo iniciar la separación de stems");
      }

      if (slot === "A") setStemStatusA(data);
      else setStemStatusB(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al solicitar separación de stems");
    }
  }

  useEffect(() => {
    const activeSha =
      stemStatusA && (stemStatusA.status === "queued" || stemStatusA.status === "processing")
        ? stemStatusA.sha256
        : null;
    if (!activeSha) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/stems/${activeSha}/status`);
        if (!res.ok) return;
        const data: StemStatusResponse = await res.json();
        setStemStatusA(data);
      } catch {
        // Reintentar en el siguiente ciclo
      }
    }, 2500);

    return () => clearInterval(timer);
  }, [stemStatusA]);

  useEffect(() => {
    const activeSha =
      stemStatusB && (stemStatusB.status === "queued" || stemStatusB.status === "processing")
        ? stemStatusB.sha256
        : null;
    if (!activeSha) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/stems/${activeSha}/status`);
        if (!res.ok) return;
        const data: StemStatusResponse = await res.json();
        setStemStatusB(data);
      } catch {
        // Reintentar en el siguiente ciclo
      }
    }, 2500);

    return () => clearInterval(timer);
  }, [stemStatusB]);

  return (
    <main style={{ maxWidth: 960, margin: "40px auto", padding: 24, fontFamily: "sans-serif" }}>
      <h1>MashupMatcher — Fase 1 y Fase 2: Match + Stems Multipista</h1>
      <p>Sube dos temas (MP3, WAV o FLAC) para comprobar compatibilidad y separar sus stems (vocals, drums, bass, other).</p>

      {error && <p style={{ color: "crimson" }}>{error}</p>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginTop: 24 }}>
        {/* TEMA A */}
        <section style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16 }}>
          <h2>Tema A</h2>
          <input
            type="file"
            accept=".mp3,.wav,.flac,audio/*"
            onChange={(e) => handleUpload("A", e.target.files?.[0])}
          />
          {loadingSlot === "A" && <p>Analizando Tema A...</p>}
          {trackA?.analysis && (
            <>
              <ul style={{ marginTop: 12, paddingLeft: 18 }}>
                <li><strong>BPM:</strong> {trackA.analysis.bpm}</li>
                <li><strong>Tonalidad:</strong> {trackA.analysis.key} ({trackA.analysis.camelot})</li>
                <li><strong>Compases aprox.:</strong> {trackA.analysis.estimated_bars}</li>
              </ul>

              <button
                type="button"
                onClick={() => startStemSeparation("A", trackA.sha256)}
                disabled={stemStatusA?.status === "queued" || stemStatusA?.status === "processing"}
                style={{ marginTop: 8, padding: "8px 14px", cursor: "pointer" }}
              >
                {stemStatusA?.status === "queued" || stemStatusA?.status === "processing"
                  ? `Separando stems (${stemStatusA.status})...`
                  : "Separar stems Tema A"}
              </button>

              {stemStatusA && (
                <p style={{ fontSize: 13, marginTop: 8 }}>
                  <strong>Estado stems A:</strong> {stemStatusA.status}
                  {stemStatusA.error ? ` — ${stemStatusA.error}` : ""}
                </p>
              )}

              {stemStatusA?.status === "ready" && (
                <StemMultiTrackDeck
                  title={trackA.filename}
                  sha256={trackA.sha256}
                  bpm={trackA.analysis.bpm}
                  estimatedBars={trackA.analysis.estimated_bars}
                  stems={stemStatusA.stems}
                />
              )}
            </>
          )}
        </section>

        {/* TEMA B */}
        <section style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16 }}>
          <h2>Tema B</h2>
          <input
            type="file"
            accept=".mp3,.wav,.flac,audio/*"
            onChange={(e) => handleUpload("B", e.target.files?.[0])}
          />
          {loadingSlot === "B" && <p>Analizando Tema B...</p>}
          {trackB?.analysis && (
            <>
              <ul style={{ marginTop: 12, paddingLeft: 18 }}>
                <li><strong>BPM:</strong> {trackB.analysis.bpm}</li>
                <li><strong>Tonalidad:</strong> {trackB.analysis.key} ({trackB.analysis.camelot})</li>
                <li><strong>Compases aprox.:</strong> {trackB.analysis.estimated_bars}</li>
              </ul>

              <button
                type="button"
                onClick={() => startStemSeparation("B", trackB.sha256)}
                disabled={stemStatusB?.status === "queued" || stemStatusB?.status === "processing"}
                style={{ marginTop: 8, padding: "8px 14px", cursor: "pointer" }}
              >
                {stemStatusB?.status === "queued" || stemStatusB?.status === "processing"
                  ? `Separando stems (${stemStatusB.status})...`
                  : "Separar stems Tema B"}
              </button>

              {stemStatusB && (
                <p style={{ fontSize: 13, marginTop: 8 }}>
                  <strong>Estado stems B:</strong> {stemStatusB.status}
                  {stemStatusB.error ? ` — ${stemStatusB.error}` : ""}
                </p>
              )}

              {stemStatusB?.status === "ready" && (
                <StemMultiTrackDeck
                  title={trackB.filename}
                  sha256={trackB.sha256}
                  bpm={trackB.analysis.bpm}
                  estimatedBars={trackB.analysis.estimated_bars}
                  stems={stemStatusB.stems}
                />
              )}
            </>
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