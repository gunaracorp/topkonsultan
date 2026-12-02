"use client";

/**
 * Halaman Oracle Generasi 3 (#/oracle) — konsol deliberasi multi-agen.
 * ----------------------------------------------------------------------------
 * Fitur:
 * - Gerbang VVIP (kode akses, sesi sessionStorage — satu kunci dengan #/vvip).
 * - Statistik mesin live dari GET /api/oracle (46 dewan, korpus RAG, engine).
 * - Konsol deliberasi: POST /api/oracle mode "deliberate" (SSE) → tahapan
 *   RETRIEVE → ROUTE → DELIBERATE → SYNTHESIZE dirender real-time, lengkap
 *   dengan sitasi [S#], kartu dewan, vonis final, dan meta deliberasi.
 * - Grid 46 Dewan Pakar: dewan yang berjaya di deliberasi terakhir di-highlight.
 */

import { motion } from "framer-motion";
import {
  BrainCircuit,
  Clock,
  Compass,
  Crown,
  Database,
  Gem,
  Layers,
  Lock,
  LogOut,
  MessageCircle,
  Send,
  Sparkles,
  Users,
  Zap,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { BRAND } from "@/data/brand";
import { COUNCILS, ORACLE_PROMPTS } from "@/data/content";
import { slugify } from "@/data/extended-types";
import { useI18n } from "@/lib/i18n";
import { Link } from "@/lib/router";

const STORAGE_KEY = "topkonsultan_vvip_code";

/* --------------------------------- Tipe API -------------------------------- */

type StageKey = "retrieve" | "route" | "deliberate" | "synthesize";

interface SourceInfo {
  s: number;
  id: string;
  title: string;
  category: string;
  agency?: string;
  score: number;
  snippet: string;
}

interface RoutingInfo {
  name: string;
  slug: string;
  chair: string;
  seat: string;
  category: string;
  blurb: string;
  score: number;
}

interface CouncilInfo {
  name: string;
  slug: string;
  chair: string;
  chairTitle: string;
  seat: string;
  category: string;
  blurb: string;
  score: number;
  analysis: string;
  latencyMs: number;
  degraded: boolean;
}

interface MetaInfo {
  mode: string;
  engine: string;
  model: string;
  lang?: string;
  councilsEngaged: number;
  councilTotal: number;
  chunksUsed: number;
  confidence: number;
  durationMs: number;
}

type EngineEvent =
  | { type: "stage"; stage: StageKey; message: string }
  | { type: "sources"; sources: SourceInfo[]; confidence: number }
  | { type: "routing"; councils: RoutingInfo[] }
  | { type: "council"; analysis: CouncilInfo }
  | { type: "answer"; reply: string; degraded: boolean }
  | { type: "done"; meta: MetaInfo };

interface Run {
  question: string;
  status: "running" | "done" | "error";
  stages: Record<StageKey, string | null>;
  sources: SourceInfo[];
  confidence: number;
  routing: RoutingInfo[] | null;
  councils: CouncilInfo[];
  answer: string | null;
  answerDegraded: boolean;
  meta: MetaInfo | null;
}

interface EngineStats {
  ai: string;
  councils: { total: number; names: string[] };
  rag: { docs: number; words: number; algorithm: string };
  pipeline: string[];
}

function emptyRun(question: string): Run {
  return {
    question,
    status: "running",
    stages: { retrieve: null, route: null, deliberate: null, synthesize: null },
    sources: [],
    confidence: 0,
    routing: null,
    councils: [],
    answer: null,
    answerDegraded: false,
    meta: null,
  };
}

const STAGE_LABELS: { key: StageKey; label: string }[] = [
  { key: "retrieve", label: "RETRIEVE — korpus pengetahuan" },
  { key: "route", label: "ROUTE — penugasan dewan" },
  { key: "deliberate", label: "DELIBERATE — analisis paralel" },
  { key: "synthesize", label: "SYNTHESIZE — vonis final" },
];

/* ------------------------------- Komponen kecil ---------------------------- */

function StatChip({
  Icon,
  label,
  value,
}: {
  Icon: typeof Zap;
  label: string;
  value: string;
}) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-4 py-1.5 text-[11.5px] font-medium text-zinc-300">
      <Icon className="h-3.5 w-3.5 text-violet-300" aria-hidden="true" />
      {label}
      <span className="font-bold text-white">{value}</span>
    </span>
  );
}

function SourceChip({ s }: { s: SourceInfo }) {
  return (
    <span
      className="inline-flex max-w-full items-baseline gap-1.5 rounded-lg border border-amber-400/20 bg-amber-400/5 px-2.5 py-1 text-[11px] text-amber-200/90"
      title={s.snippet}
    >
      <span className="font-mono font-bold text-amber-300">[S{s.s}]</span>
      <span className="truncate">{s.title}</span>
      <span className="shrink-0 text-[10px] text-amber-200/50">{s.score.toFixed(1)}</span>
    </span>
  );
}

function StageLine({ run }: { run: Run }) {
  return (
    <ol className="space-y-1.5" aria-label="Tahap deliberasi">
      {STAGE_LABELS.map(({ key, label }) => {
        const msg = run.stages[key];
        const active = msg !== null;
        return (
          <li
            key={key}
            className={`flex items-start gap-2.5 text-[12px] ${
              active ? "text-zinc-300" : "text-zinc-600"
            }`}
          >
            <span
              className={`mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full ${
                active ? "bg-violet-500/30 ring-1 ring-violet-400" : "bg-zinc-800"
              }`}
              aria-hidden="true"
            >
              {active && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-violet-300" />}
            </span>
            <span>
              <span className="font-semibold tracking-wide">{label}</span>
              {msg && active && <span className="text-zinc-400"> — {msg}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function CouncilResult({ c }: { c: CouncilInfo }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      className="rounded-2xl border border-white/10 bg-white/[0.03] p-4"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="font-display text-[13px] font-bold tracking-wide text-white">
          {c.name}
        </span>
        {c.score > 0 && (
          <span className="rounded-full bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-300">
            skor {c.score.toFixed(2)}
          </span>
        )}
        <span className="inline-flex items-center gap-1 text-[10.5px] text-zinc-500">
          <Clock className="h-3 w-3" aria-hidden="true" />
          {(c.latencyMs / 1000).toFixed(1)}s
        </span>
        {c.degraded && (
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
            mode RAG
          </span>
        )}
      </div>
      <p className="mt-0.5 text-[11px] text-zinc-500">
        {c.chair} — {c.chairTitle} · kursi {c.seat}
      </p>
      <p className="mt-2 whitespace-pre-wrap text-[12.5px] leading-relaxed text-zinc-300">
        {c.analysis}
      </p>
    </motion.div>
  );
}

/** Render vonis final: garis "VONIS/TINDAKAN/DASAR" mendapat warna peran. */
function AnswerBody({ text }: { text: string }): ReactNode {
  return (
    <div className="space-y-1.5">
      {text.split("\n").map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} className="h-1" />;
        let cls = "text-zinc-300";
        if (/^VONIS/i.test(t)) cls = "font-bold text-violet-200";
        else if (/^TINDAKAN/i.test(t)) cls = "font-bold text-emerald-300";
        else if (/^DASAR/i.test(t)) cls = "font-bold text-amber-300";
        else if (/^\[\d+\]|^\d+\./.test(t)) cls = "text-zinc-300 pl-3";
        return (
          <p key={i} className={`text-[13.5px] leading-relaxed ${cls}`}>
            {t}
          </p>
        );
      })}
    </div>
  );
}

/* --------------------------------- Halaman --------------------------------- */

type Phase = "checking" | "locked" | "unlocked";

export default function OraclePage() {
  const { lang } = useI18n();
  const [phase, setPhase] = useState<Phase>("checking");
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [stats, setStats] = useState<EngineStats | null>(null);

  const [runs, setRuns] = useState<Run[]>([]);
  const [input, setInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  /* Auto-scroll konsol ke bawah setiap kali hasil deliberasi bertambah. */
  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      requestAnimationFrame(() => el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }));
    }
  }, [runs]);

  /* Statistik mesin — publik, tanpa VVIP. */
  useEffect(() => {
    fetch("/api/oracle")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setStats((d as EngineStats | null) ?? null))
      .catch(() => undefined);
  }, []);

  /* Gerbang VVIP — sama dengan halaman #/vvip. */
  useEffect(() => {
    const saved = window.sessionStorage.getItem(STORAGE_KEY);
    if (!saved) {
      setPhase("locked");
      return;
    }
    fetch("/api/vvip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: saved }),
    })
      .then((r) => setPhase(r.ok ? "unlocked" : "locked"))
      .catch(() => setPhase("locked"));
  }, []);

  const patchRun = useCallback((fn: (r: Run) => Run) => {
    setRuns((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      next[next.length - 1] = fn(next[next.length - 1]);
      return next;
    });
  }, []);

  const handleEvent = useCallback(
    (evt: EngineEvent) => {
      patchRun((r) => {
        const next: Run = { ...r };
        switch (evt.type) {
          case "stage":
            next.stages = { ...next.stages, [evt.stage]: evt.message };
            break;
          case "sources":
            next.sources = evt.sources;
            next.confidence = evt.confidence;
            break;
          case "routing":
            next.routing = evt.councils;
            break;
          case "council":
            next.councils = [...next.councils, evt.analysis];
            break;
          case "answer":
            next.answer = evt.reply;
            next.answerDegraded = evt.degraded;
            break;
          case "done":
            next.meta = evt.meta;
            next.status = "done";
            break;
        }
        return next;
      });
    },
    [patchRun]
  );

  async function deliberate(question: string, savedCode: string) {
    const run: Run = emptyRun(question);
    setRuns((prev) => [...prev, run]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/oracle", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vvip-code": savedCode,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: question }],
          lang,
          mode: "deliberate",
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        patchRun((r) => ({ ...r, status: "error" }));
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith("data:")) continue;
          try {
            handleEvent(JSON.parse(line.slice(5).trim()) as EngineEvent);
          } catch {
            /* potongan rusak — lewati */
          }
        }
      }
      patchRun((r) => (r.status === "running" ? { ...r, status: "done" } : r));
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        patchRun((r) => ({ ...r, status: "error" }));
      }
    } finally {
      abortRef.current = null;
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const saved = window.sessionStorage.getItem(STORAGE_KEY) ?? "";
    const q = input.trim();
    if (!q || runs.some((r) => r.status === "running")) return;
    setInput("");
    void deliberate(q, saved);
  }

  async function verifyGate(candidate: string) {
    setVerifying(true);
    setGateError(null);
    try {
      const res = await fetch("/api/vvip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: candidate }),
      });
      if (res.ok) {
        window.sessionStorage.setItem(STORAGE_KEY, candidate.trim());
        setPhase("unlocked");
        return;
      }
      window.sessionStorage.removeItem(STORAGE_KEY);
      setGateError(
        res.status === 403
          ? "Kode akses tidak dikenal. Pastikan Anda memakai kode terbaru dari tim TOP."
          : "Masukkan kode akses VVIP Anda terlebih dahulu."
      );
    } catch {
      setGateError("Sinyal terputus. Periksa koneksi lalu coba sekali lagi.");
    } finally {
      setVerifying(false);
    }
  }

  function lockSession() {
    window.sessionStorage.removeItem(STORAGE_KEY);
    setPhase("locked");
    setCode("");
  }

  const activeCouncils = runs.length
    ? new Set(runs[runs.length - 1].routing?.map((c) => c.name) ?? [])
    : new Set<string>();
  const latest = runs.length ? runs[runs.length - 1] : null;

  /* ── Gerbang ────────────────────────────────────────────────────────────── */
  if (phase !== "unlocked") {
    return (
      <section className="noise-overlay relative overflow-hidden bg-zinc-950 text-white">
        <div
          className="pointer-events-none absolute -top-40 left-1/2 h-[26rem] w-[46rem] -translate-x-1/2 rounded-full bg-violet-600/25 blur-[130px]"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-24 -right-16 h-80 w-80 rounded-full bg-indigo-600/20 blur-[110px]"
          aria-hidden="true"
        />
        <div className="relative mx-auto flex min-h-[100svh] w-full max-w-3xl flex-col items-center px-5 pb-24 pt-36 sm:pt-40">
          <motion.div
            initial={{ opacity: 0, y: 22 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            className="my-auto flex w-full flex-col items-center text-center"
          >
            <span className="inline-flex items-center gap-2.5 rounded-full border border-violet-400/30 bg-violet-500/10 px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-violet-300">
              <Gem className="h-3.5 w-3.5" aria-hidden="true" />
              Oracle Generasi 3 — Multi-Agen
            </span>

            <h1 className="mt-7 font-display text-5xl font-black leading-[1.05] tracking-tight sm:text-6xl">
              <span className="bg-gradient-to-r from-violet-300 via-indigo-300 to-blue-300 bg-clip-text text-transparent">
                46 Dewan Berdeliberasi
              </span>
            </h1>
            <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-zinc-400">
              Satu pertanyaan, empat tahap: korpus regulasi diambil, dewan paling
              relevan ditugaskan, analisis paralel bersitasi, vonis disatukan
              Oracle Prime. Eksklusif Member VVIP.
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <StatChip Icon={Users} label="Dewan Pakar" value={stats ? `${stats.councils.total}` : "46"} />
              <StatChip Icon={Database} label="Dokumen RAG" value={stats ? `${stats.rag.docs}` : "…"} />
              <StatChip Icon={Layers} label="Tahap" value="4" />
            </div>

            {phase === "checking" ? (
              <p className="mt-12 text-[13px] text-zinc-500">Memeriksa sesi…</p>
            ) : (
              <motion.div
                initial={false}
                className="mt-10 w-full max-w-md rounded-3xl border border-white/10 bg-white/[0.04] p-7 backdrop-blur-xl"
              >
                <div className="flex flex-col items-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-500 shadow-[0_14px_44px_-10px_rgba(139,92,246,0.55)]">
                    <Lock className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <h2 className="mt-4 font-display text-lg font-bold tracking-wide">
                    Masukkan Kode Akses VVIP
                  </h2>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-zinc-500">
                    Kode dibagikan personal oleh tim TOP melalui WhatsApp resmi.
                    Sesi berakhir otomatis saat tab ditutup.
                  </p>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (code.trim() && !verifying) void verifyGate(code);
                  }}
                  className="mt-6 space-y-3"
                >
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="TOP-VVIP-XXXX"
                    aria-label="Kode akses VVIP"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-12 w-full rounded-xl border border-white/10 bg-zinc-900/80 px-4 text-center font-mono text-sm font-semibold uppercase tracking-[0.25em] text-white placeholder:tracking-[0.2em] placeholder:text-zinc-600 outline-none transition-all focus:border-violet-400/60 focus:ring-2 focus:ring-violet-500/25"
                  />
                  <button
                    type="submit"
                    disabled={!code.trim() || verifying}
                    className="shine inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-violet-600 via-indigo-500 to-blue-600 px-7 text-sm font-bold text-white shadow-[0_14px_44px_-10px_rgba(139,92,246,0.5)] transition-transform duration-300 hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {verifying ? (
                      "Memverifikasi…"
                    ) : (
                      <>
                        <BrainCircuit className="h-4 w-4" aria-hidden="true" />
                        Buka Mesin Oracle
                      </>
                    )}
                  </button>
                  {gateError && (
                    <p role="alert" className="text-center text-[12.5px] font-medium text-red-400">
                      {gateError}
                    </p>
                  )}
                </form>
              </motion.div>
            )}

            <p className="mt-8 text-[12.5px] text-zinc-500">
              Belum menjadi Member VVIP?{" "}
              <a
                href={BRAND.whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-semibold text-violet-300 transition-colors hover:text-violet-200"
              >
                <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                Ajukan kandidatur via WhatsApp
              </a>
            </p>
          </motion.div>
        </div>
      </section>
    );
  }

  /* ── Konsol deliberasi ──────────────────────────────────────────────────── */
  return (
    <section className="noise-overlay relative overflow-hidden bg-zinc-950 text-white">
      <div
        className="pointer-events-none absolute -top-40 left-1/2 h-[26rem] w-[46rem] -translate-x-1/2 rounded-full bg-violet-600/20 blur-[130px]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute top-1/3 -left-24 h-64 w-64 rounded-full bg-indigo-600/15 blur-[100px]"
        aria-hidden="true"
      />

      <div className="relative mx-auto w-full max-w-5xl px-4 pb-20 pt-32 sm:px-6 sm:pt-36">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-2.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.3em] text-emerald-300">
              <Crown className="h-3.5 w-3.5" aria-hidden="true" />
              Akses VVIP Aktif
            </span>
            <h1 className="mt-5 font-display text-4xl font-black tracking-tight sm:text-5xl">
              Oracle{" "}
              <span className="bg-gradient-to-r from-violet-300 via-indigo-300 to-blue-300 bg-clip-text text-transparent">
                Generasi 3
              </span>
            </h1>
            <p className="mt-3 max-w-2xl text-[14px] leading-relaxed text-zinc-400">
              Multi-agen 46 Dewan Pakar + RAG. Setiap jawaban melalui empat tahap
              deliberasi ter-struktur — bukan satu mesin, tetapi parlemen pakar.
            </p>
          </div>
          <button
            type="button"
            onClick={lockSession}
            className="inline-flex items-center gap-2 rounded-full border border-white/10 px-4 py-2 text-[12px] font-semibold text-zinc-400 transition-colors hover:border-red-400/40 hover:text-red-300"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Keluar sesi
          </button>
        </div>

        {/* Statistik mesin */}
        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <StatChip Icon={Users} label="Dewan" value={stats ? `${stats.councils.total}` : "46"} />
          <StatChip Icon={Database} label="Dokumen RAG" value={stats ? `${stats.rag.docs}` : "…"} />
          <StatChip Icon={Zap} label="Engine" value={stats?.ai ?? "…"} />
          <StatChip Icon={Layers} label="Pipeline" value={stats ? `${stats.pipeline.length} tahap` : "4 tahap"} />
        </div>

        {/* Konsol */}
        <div className="glass gold-ring mt-8 rounded-3xl">
          {/* Area hasil */}
          <div
            ref={scrollRef}
            className="custom-scrollbar max-h-[62svh] min-h-[320px] space-y-6 overflow-y-auto p-5 sm:p-6"
          >
            {runs.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center py-10 text-center">
                <BrainCircuit className="h-10 w-10 text-violet-400/70" aria-hidden="true" />
                <p className="mt-4 max-w-md text-[13.5px] leading-relaxed text-zinc-400">
                  Sampaikan pertanyaan Anda — korpus regulasi diambil, panel dewan
                  dirakit, deliberasi paralel bersitasi berjalan, dan Oracle Prime
                  menjatuhkan vonis final.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {ORACLE_PROMPTS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setInput(p)}
                      className="rounded-full border border-violet-300/30 bg-violet-500/10 px-3 py-1.5 text-left text-[11px] font-medium text-violet-200/90 transition-colors hover:bg-violet-500/20"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {runs.map((run, idx) => (
              <div key={idx} className="space-y-4">
                {/* Pertanyaan */}
                <div className="ml-auto max-w-[85%] rounded-2xl rounded-tr-sm bg-violet-600 px-4 py-2.5 text-[13px] font-medium leading-relaxed text-white">
                  {run.question}
                </div>

                {/* Tahapan */}
                <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
                  <StageLine run={run} />
                  {run.sources.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {run.sources.map((s) => (
                        <SourceChip key={`${s.id}-${idx}`} s={s} />
                      ))}
                    </div>
                  )}
                </div>

                {/* Panel routing */}
                {run.routing && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {run.routing.map((c) => (
                      <div
                        key={`${c.slug}-${idx}`}
                        className="rounded-xl border border-violet-400/20 bg-violet-500/[0.06] px-3.5 py-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-bold text-violet-200">{c.name}</span>
                          {c.score > 0 && (
                            <span className="font-mono text-[10px] text-violet-300/70">
                              {c.score.toFixed(2)}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[10.5px] text-zinc-500">
                          {c.chair} · {c.seat}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Analisis dewan */}
                {run.councils.map((c, ci) => (
                  <CouncilResult key={`${c.slug}-${idx}-${ci}`} c={c} />
                ))}

                {/* Vonis final */}
                {run.answer && (
                  <motion.div
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
                    className="rounded-2xl border border-violet-400/25 bg-gradient-to-br from-violet-600/10 to-indigo-600/10 p-5"
                  >
                    <div className="flex items-center gap-2.5">
                      <Sparkles className="h-4 w-4 text-violet-300" aria-hidden="true" />
                      <span className="font-display text-[12px] font-bold tracking-[0.25em] text-violet-200">
                        VONIS ORACLE PRIME
                      </span>
                      {run.answerDegraded && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                          mode RAG-only
                        </span>
                      )}
                    </div>
                    <div className="mt-3">
                      <AnswerBody text={run.answer} />
                    </div>
                    {run.meta && (
                      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-white/10 pt-3 text-[10.5px] text-zinc-500">
                        <span>
                          <Compass className="mr-1 inline h-3 w-3" aria-hidden="true" />
                          {run.meta.councilsEngaged}/{run.meta.councilTotal} dewan
                        </span>
                        <span>
                          <Database className="mr-1 inline h-3 w-3" aria-hidden="true" />
                          {run.meta.chunksUsed} dokumen · keyakinan {run.meta.confidence}
                        </span>
                        <span>
                          <Clock className="mr-1 inline h-3 w-3" aria-hidden="true" />
                          {(run.meta.durationMs / 1000).toFixed(1)}s · {run.meta.engine}
                        </span>
                      </div>
                    )}
                  </motion.div>
                )}

                {run.status === "error" && (
                  <p role="alert" className="text-[12.5px] font-medium text-red-400">
                    Deliberasi terputus. Coba sampaikan pertanyaan sekali lagi.
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={onSubmit}
            className="flex items-center gap-2 border-t border-white/10 p-3.5"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Tanyakan apa saja — izin, strategi, pajak, ekspansi…"
              aria-label="Pertanyaan Anda untuk 46 Dewan"
              className="h-11 flex-1 rounded-xl border border-white/10 bg-zinc-900/70 px-4 text-sm text-white placeholder:text-zinc-500 outline-none transition-all focus:border-violet-400/60 focus:ring-2 focus:ring-violet-500/25"
            />
            <button
              type="submit"
              disabled={!input.trim() || !!runs.find((r) => r.status === "running")}
              aria-label="Kirim ke panel dewan"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-r from-violet-600 to-indigo-500 text-white transition-all hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>

        {/* Grid 46 dewan */}
        <div className="mt-14">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="font-display text-2xl font-black tracking-tight">
              Parlemen 46 Dewan
            </h2>
            <Link
              to="/councils"
              className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-violet-300 transition-colors hover:text-violet-200"
            >
              Lihat profil lengkap tiap dewan
            </Link>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {COUNCILS.map((c) => {
              const active = activeCouncils.has(c.name);
              return (
                <Link
                  key={c.name}
                  to={`/councils/${slugify(c.name)}`}
                  className={`group rounded-2xl border p-4 transition-all ${
                    active
                      ? "border-violet-400/50 bg-violet-500/10 shadow-[0_10px_40px_-12px_rgba(139,92,246,0.4)]"
                      : "border-white/10 bg-white/[0.02] hover:border-violet-400/30"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                        active ? "bg-violet-500/25 text-violet-200" : "bg-white/5 text-violet-300/80"
                      }`}
                    >
                      <c.icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-bold text-white">{c.name}</p>
                      <p className="truncate text-[10.5px] text-zinc-500">{c.category}</p>
                    </div>
                    {active && (
                      <span className="ml-auto shrink-0 rounded-full bg-violet-500/30 px-2 py-0.5 text-[9.5px] font-bold text-violet-200">
                        AKTIF
                      </span>
                    )}
                  </div>
                  <p className="mt-2.5 line-clamp-2 text-[11.5px] leading-relaxed text-zinc-400">
                    {c.blurb}
                  </p>
                </Link>
              );
            })}
          </div>
        </div>

        {/* CTA */}
        <div className="mt-14 rounded-3xl border border-white/10 bg-white/[0.03] p-7 text-center">
          <h3 className="font-display text-xl font-bold">
            Butuh vonis yang ditandatangani manusia?
          </h3>
          <p className="mx-auto mt-2 max-w-lg text-[13px] leading-relaxed text-zinc-400">
            Deliberasi Oracle adalah peta jalan. Eksekusi perizinan tetap ditangani
            tim pakar TOP — brief gratis, biaya tetap tertulis, pantau semuanya di
            Portal Klien.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Link
              to="/booking"
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-500 px-6 py-3 text-[13px] font-bold text-white transition-transform hover:scale-[1.02] active:scale-95"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Jadwalkan Sesi
            </Link>
            <a
              href={BRAND.whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-6 py-3 text-[13px] font-bold text-zinc-200 transition-colors hover:border-emerald-400/40 hover:text-emerald-300"
            >
              <MessageCircle className="h-4 w-4" aria-hidden="true" />
              WhatsApp Tim TOP
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
