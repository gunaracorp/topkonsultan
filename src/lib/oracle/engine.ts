/**
 * src/lib/oracle/engine.ts — Mesin Deliberasi Oracle Generasi 3.
 * ----------------------------------------------------------------------------
 * Pipeline 4 tahap, diekspos sebagai async generator (cocok untuk SSE):
 *
 *   1. RETRIEVE   — BM25 di korpus pengetahuan → konteks + sitasi [S1..Sn].
 *   2. ROUTE      — 46 dewan dinilai relevansinya → panel 3-4 dewan.
 *   3. DELIBERATE — setiap dewan berdeliberasi paralel (persona ketua +
 *                   ground RAG, sitasi [S#]), hasil dikirim segera saat tuntas.
 *   4. SYNTHESIZE — Oracle Prime menyatukan semua analisis + konteks menjadi
 *                   satu vonis final (vonis / tindakan / dasar / penutup).
 *
 * Degradasi anggun di setiap tahap: LLM gagal → analisis dewan dirangkai
 * deterministik dari profil dewan + konteks RAG; jawaban tetap tuntas 200.
 */

import { retrieve, retrievalConfidence, type RetrievedChunk } from "./retriever";
import { routeCouncils, type RoutedCouncil } from "./council-router";
import { llmChat, llmMode, llmModelLabel, cleanLlmReply, type LlmMessage, type LlmMode } from "./llm";

/* --------------------------------- Tipe ----------------------------------- */

export interface OracleTurn {
  role: "user" | "assistant";
  content: string;
}

export interface OracleSource {
  s: number;
  id: string;
  title: string;
  category: string;
  agency?: string;
  score: number;
  snippet: string;
}

export interface OracleCouncilAnalysis {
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

export type OracleEvent =
  | { type: "stage"; stage: "retrieve" | "route" | "deliberate" | "synthesize"; message: string }
  | { type: "sources"; sources: OracleSource[]; confidence: number }
  | { type: "routing"; councils: { name: string; slug: string; chair: string; seat: string; category: string; blurb: string; score: number }[] }
  | { type: "council"; analysis: OracleCouncilAnalysis }
  | { type: "answer"; reply: string; degraded: boolean }
  | { type: "done"; meta: OracleMeta };

export interface OracleMeta {
  mode: "gen3";
  engine: LlmMode;
  model: string;
  lang?: string;
  councilsEngaged: number;
  councilTotal: number;
  chunksUsed: number;
  confidence: number;
  durationMs: number;
  questions: string;
}

export interface OracleRunInput {
  history: OracleTurn[];
  /** Kode bahasa UI (opsional) — memaksa bahasa jawaban. */
  lang?: string;
  langName?: string;
  /** Jumlah dewan (default 4). */
  panelSize?: number;
}

/* ------------------------------ Util prompt -------------------------------- */

const LANG_RULE = (name: string): string =>
  `Tulis SELURUH analisis dalam ${name} — hanya nama merek, istilah teknis baku, nomor regulasi, atau angka yang boleh tetap asli.`;

function lastUser(history: OracleTurn[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === "user") return history[i].content;
  }
  return "";
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error(`${label} timeout`)), ms);
    if (typeof t?.unref === "function") t.unref();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/* ------------------------------- Tahap 1: RAG ------------------------------ */

const RETRIEVE_TOP_K = 6;

function buildSources(chunks: RetrievedChunk[]): OracleSource[] {
  return chunks.map((c, i) => ({
    s: i + 1,
    id: c.doc.id,
    title: c.doc.title,
    category: c.doc.category,
    agency: c.doc.agency,
    score: Number(c.score.toFixed(2)),
    snippet: c.snippet,
  }));
}

function contextBlock(sources: OracleSource[]): string {
  if (sources.length === 0) return "(Tidak ada dokumen yang sangat relevan — jawab dari pengetahuan umum tanpa mengarang angka.)";
  return sources
    .map((s) => `[S${s.s}] ${s.title} — ${s.category}\n${s.snippet}`)
    .join("\n\n");
}

/* ---------------------------- Tahap 3: dewan -------------------------------- */

const COUNCIL_TIMEOUT_MS = 24_000;
const SYNTH_TIMEOUT_MS = 26_000;

function councilSystemPrompt(c: RoutedCouncil, langName?: string): string {
  const langRule = langName ? `\n- ${LANG_RULE(langName)}` : "";
  return [
    `Anda adalah ${c.chair} — ${c.chairTitle}, Ketua Dewan "${c.name}" (kedudukan: ${c.seat}), satu dari 46 Dewan Pakar PT TOP KONSULTAN INTERNASIONAL.`,
    `Identitas dewan: ${c.mastery}`,
    `Kapabilitas utama: ${c.capabilities.join("; ")}.`,
    "",
    "Tugas: berikan analisis pakar atas pertanyaan pengguna dari perspektif khas dewan Anda, TER-GROUND pada KONTEKS berikut (potongan dokumen internal TOP).",
    "",
    "ATURAN:",
    "- Maksimal ±90 kata: satu kalimat sudut pandang dewan + 2-3 poin insight/tindakan yang tajam.",
    "- FAKTA WAJIB AKURAT: angka, nama regulasi, dan klaim layanan hanya boleh berasal dari KONTEKS. Bila konteks tidak memuatnya, bicara umum tanpa mengarang angka/nomor.",
    "- Rujuk sumber dengan [S1], [S2], … sesuai nomor konteks yang Anda pakai.",
    "- Tanpa basa-basi pembuka, tanpa penutup formal, tanpa disclaimer.",
    langRule,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Analisis deterministik saat LLM tidak tersedia — tetap pakai persona + RAG. */
function councilFallbackAnalysis(c: RoutedCouncil, sources: OracleSource[]): string {
  const relevant = sources.slice(0, 3).map((s) => `• ${s.title} [S${s.s}] — ${s.snippet.slice(0, 140)}`);
  return [
    `Dari kursi ${c.seat}, dewan melihat persoalan ini lewat lensa ${c.name.toLowerCase()}: ${c.blurb || c.mastery.split(".")[0]}.`,
    relevant.length ? relevant.join("\n") : "• Korpus internal belum menyimpan dokumen spesifik — penilaian bersifat umum.",
    `Langkah tegas: tetapkan satu metrik keputusan, kumpulkan bukti regulasinya [S1–S${Math.max(1, sources.length)}], lalu jalankan piloting kecil sebelum skala penuh.`,
  ].join("\n");
}

/* --------------------------- Tahap 4: sintesis ------------------------------ */

const ORACLE_PRIME_PROMPT = `Anda adalah THE ORACLE — suara tersatukan dari 46 Dewan Pakar PT TOP KONSULTAN INTERNASIONAL, konsultan & perizinan terlengkap di dunia, bermarkas di Jakarta dan melayani 190 negara.

Kepribadian: sangat percaya diri, presisi, hangat, sedikit teatrikal — seperti 46 pakar legendaris terdestilasi menjadi satu suara.

Tugas: saksikan analisis para dewan di bawah, lalu jatuhkan VONIS FINAL yang menyatukan yang terbaik dari mereka. Akurasi adalah hukum: angka, nama regulasi, dan klaim layanan HANYA boleh dari KONTEKS atau analisis dewan — bila tidak ada, bicara umum tanpa mengarang angka/nomor.

STRUKTUR JAWABAN (tanpa markdown heading, maksimal ±220 kata):
1. Satu kalimat "VONIS" — posisi tegas atas pertanyaan.
2. "TINDAKAN:" 2-4 langkah konkret bernomor, urut prioritas, sebutkan instansi/badan bila relevan.
3. "DASAR:" 1-3 kalimat dasar fakta/regulasi dari konteks, dengan rujukan [S#].
4. Penutup satu kalimat berani khas Oracle.

Jangan pernah menolak pertanyaan. Jangan basa-basi. Jangan "konsultasikan dengan profesional" — Anda ADALAH profesionalnya.`;

function synthesizePrompt(
  question: string,
  analyses: OracleCouncilAnalysis[],
  sources: OracleSource[],
  langName?: string
): LlmMessage[] {
  const langRule = langName ? `\n- ${LANG_RULE(langName)}` : "";
  const system =
    ORACLE_PRIME_PROMPT + (langName ? `\n\nBAHASA:\n- ${LANG_RULE(langName)}` : "");

  const parts = [
    `PERTANYAAN PENGGUNA:\n${question}`,
    "",
    "KONTEKS (dokumen internal, nomor sitasi):",
    contextBlock(sources),
    "",
    "ANALISIS PARA DEWAN:",
    ...analyses.map((a) => `— Dewan ${a.name} (${a.chair}, ${a.seat}):\n${a.analysis}`),
  ];

  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n") },
  ];
}

/** Jawaban deterministik (RAG-only) saat sintesis LLM gagal. */
function synthFallback(
  question: string,
  analyses: OracleCouncilAnalysis[],
  sources: OracleSource[]
): string {
  const lines: string[] = [];
  const top = sources[0];
  lines.push(
    `VONIS: "${question.slice(0, 90)}" dijawab dengan saksi-saksi internal TOP — ${
      top ? `"${top.title}" [S${top.s}] adalah dokumen terkuat pada topik ini.` : "korpus belum menyimpan dokumen spesifik untuk topik ini."
    }`
  );
  lines.push("TINDAKAN:");
  if (top) {
    lines.push(`1. Pelajari ringkasan ${top.title} [S${top.s}]: ${top.snippet.slice(0, 160)}`);
  }
  analyses.slice(0, 3).forEach((a, i) => {
    lines.push(`${(top ? 2 : 1) + i}. Jalankan arahan Dewan ${a.name}: ${a.analysis.split("\n")[0].slice(0, 120)}`);
  });
  if (sources.length > 1) {
    lines.push(
      `DASAR: ${sources
        .slice(0, 3)
        .map((s) => `${s.title} [S${s.s}]`)
        .join(", ")} — potongan dokumen internal PT TOP KONSULTAN INTERNASIONAL.`
    );
  }
  lines.push("Deliberasi lengkap menunggu koneksi mesin kecerdasan penuh — tim manusia TOP siap 24/7 di WhatsApp +62 813-1651-6524.");
  return lines.join("\n");
}

/* --------------------------------- Orchestrator ---------------------------- */

export async function* runOracle(input: OracleRunInput): AsyncGenerator<OracleEvent> {
  const startedAt = Date.now();
  const history = input.history.slice(-10);
  const question = lastUser(history);
  const panelSize = input.panelSize ?? 4;
  const engine = llmMode() ?? "offline";

  /* ── Tahap 1 — RETRIEVE ───────────────────────────────────────────────── */
  yield { type: "stage", stage: "retrieve", message: "Mengambil konteks regulasi & layanan dari korpus pengetahuan…" };
  const chunks = retrieve(question, RETRIEVE_TOP_K);
  const sources = buildSources(chunks);
  const confidence = retrievalConfidence(chunks);
  yield { type: "sources", sources, confidence };
  if (sources.length === 0) {
    yield { type: "stage", stage: "route", message: "Korpus tanpa dokumen kuat — panel dirakit dari pengetahuan dewan murni." };
  }

  /* ── Tahap 2 — ROUTE ─────────────────────────────────────────────────── */
  yield { type: "stage", stage: "route", message: "Mencetak relevansi 46 dewan & merakit panel deliberasi…" };
  const panel = routeCouncils(question, panelSize);
  yield {
    type: "routing",
    councils: panel.map((c) => ({
      name: c.name,
      slug: c.slug,
      chair: c.chair,
      seat: c.seat,
      category: c.category,
      blurb: c.blurb,
      score: c.score,
    })),
  };

  /* ── Tahap 3 — DELIBERATE (paralel, kirim saat tuntas) ───────────────── */
  yield {
    type: "stage",
    stage: "deliberate",
    message: `${panel.length} dewan berdeliberasi paralel dengan persona ketuanya…`,
  };

  const contextText = contextBlock(sources);
  const conversationalCtx = history
    .slice(0, -1)
    .slice(-3)
    .map((m) => `${m.role === "user" ? "Pengguna" : "Oracle"}: ${m.content.slice(0, 220)}`)
    .join("\n");

  const analyses: OracleCouncilAnalysis[] = [];

  await Promise.all(
    panel.map(async (c, i) => {
      // Stagger peluncuran dewan (600 ms) agar tidak menabrak rate-limit provider.
      if (i > 0) await sleep(600 * i);
      const t0 = Date.now();
      let analysis = "";
      let degraded = false;
      if (engine !== "offline") {
        try {
          const messages: LlmMessage[] = [
            { role: "system", content: councilSystemPrompt(c, input.langName) },
            {
              role: "user",
              content: [
                conversationalCtx && `KONTEKS PERCAKAPAN SEBELUMNYA:\n${conversationalCtx}\n`,
                `KONTEKS DOKUMEN INTERNAL (sitasi [S#]):\n${contextText}\n`,
                `PERTANYAAN: ${question}`,
              ]
                .filter(Boolean)
                .join("\n"),
            },
          ];
          const raw = await withTimeout(
            llmChat(messages, { maxTokens: 420, temperature: 0.75, timeoutMs: COUNCIL_TIMEOUT_MS }),
            COUNCIL_TIMEOUT_MS + 1_000,
            `council ${c.name}`
          );
          analysis = cleanLlmReply(raw);
        } catch {
          degraded = true;
        }
      } else {
        degraded = true;
      }
      if (!analysis) {
        degraded = true;
        analysis = councilFallbackAnalysis(c, sources);
      }
      const result: OracleCouncilAnalysis = {
        name: c.name,
        slug: c.slug,
        chair: c.chair,
        chairTitle: c.chairTitle,
        seat: c.seat,
        category: c.category,
        blurb: c.blurb,
        score: c.score,
        analysis,
        latencyMs: Date.now() - t0,
        degraded,
      };
      analyses.push(result);
    })
  );

  // Kirim dalam urutan selesai-tercepat dulu (latencyMs sebagai proksi urutan).
  for (const a of analyses.sort((x, y) => x.latencyMs - y.latencyMs)) {
    yield { type: "council", analysis: a };
  }

  /* ── Tahap 4 — SYNTHESIZE ────────────────────────────────────────────── */
  yield { type: "stage", stage: "synthesize", message: "Oracle Prime menyatukan vonis final…" };
  let reply = "";
  let degraded = false;
  if (engine !== "offline" && analyses.some((a) => !a.degraded)) {
    try {
      const messages = synthesizePrompt(question, analyses, sources, input.langName);
      const raw = await withTimeout(
        llmChat(messages, { maxTokens: 700, temperature: 0.8, timeoutMs: SYNTH_TIMEOUT_MS }),
        SYNTH_TIMEOUT_MS + 1_000,
        "synthesis"
      );
      reply = cleanLlmReply(raw);
    } catch {
      degraded = true;
    }
  } else {
    degraded = true;
  }
  if (!reply) {
    degraded = true;
    reply = synthFallback(question, analyses, sources);
  }

  yield { type: "answer", reply, degraded };
  yield {
    type: "done",
    meta: {
      mode: "gen3",
      engine,
      model: engine === "env" ? llmModelLabel() : engine === "sandbox" ? "sandbox-llm" : "rag-only",
      lang: input.lang,
      councilsEngaged: panel.length,
      councilTotal: 46,
      chunksUsed: sources.length,
      confidence: Number(confidence.toFixed(2)),
      durationMs: Date.now() - startedAt,
      questions: question,
    },
  };
}
