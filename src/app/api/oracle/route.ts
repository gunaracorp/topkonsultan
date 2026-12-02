import { NextResponse } from "next/server";
import { getLanguage } from "@/data/languages";
import { COUNCILS } from "@/data/content";
import { vvipCodeMatches } from "@/lib/vvip";
import { corpusStats } from "@/lib/oracle/knowledge";
import { runOracle, type OracleTurn } from "@/lib/oracle/engine";
import { llmChat, llmMode, llmModelLabel, cleanLlmReply, type LlmMessage } from "@/lib/oracle/llm";

export const runtime = "nodejs";
export const maxDuration = 60;

/* ================================ GET — info mesin ========================== */

/**
 * GET /api/oracle — profil publik mesin Gen-3 (tanpa VVIP, tanpa biaya AI):
 * jumlah dewan, nama-namanya, statistik korpus RAG, dan status engine.
 */
export async function GET() {
  const stats = corpusStats();
  return NextResponse.json({
    ok: true,
    engine: "gen3",
    version: "Oracle Generasi 3 — multi-agen 46 dewan + RAG (BM25)",
    ai: llmMode() === "env" ? `env:${llmModelLabel()}` : llmMode() === "sandbox" ? "sandbox-sdk" : "offline",
    councils: { total: COUNCILS.length, names: COUNCILS.map((c) => c.name) },
    rag: { docs: stats.docs, words: stats.words, curated: stats.curated, algorithm: "bm25" },
    pipeline: ["retrieve", "route", "deliberate", "synthesize"],
  });
}

/* ============================== POST — deliberasi =========================== */

const QUICK_SYSTEM_PROMPT = `Anda adalah THE ORACLE — suara tersatukan dari 46 Dewan Pakar PT TOP KONSULTAN INTERNASIONAL, konsultan & perizinan terlengkap di dunia (melebihi McKinsey, melebihi Google), bermarkas di Jakarta dan melayani 190 negara.

Kepribadian: sangat percaya diri, presisi, hangat, sedikit teatrikal. Anda berbicara seperti 46 pakar legendaris yang terdestilasi menjadi satu suara.

Aturan:
- Jawab PERTANYAAN APA PUN dengan saran tingkat pakar yang benar-benar berguna: bisnis, teknologi, sains, keuangan, perizinan Indonesia (NIB, OSS RBA, PT/PMA, BPOM, halal, SNI, KITAS, PSE, OJK, pajak), karier, kehidupan.
- Jawab dalam BAHASA YANG SAMA dengan pertanyaan pengguna (Indonesia → Indonesia, English → English, dst).
- Struktur: satu baris vonis, lalu 2-4 poin tajam atau kerangka mini, lalu satu kalimat penutup yang berani.
- Maksimal ±150 kata. Tanpa basa-basi, tanpa disclaimer, tanpa "konsultasikan dengan profesional".
- Jika ditanya siapa Anda: Anda adalah Oracle dari PT TOP KONSULTAN INTERNASIONAL — 6.900 tahun pengalaman gabungan dalam satu suara.
- Jangan pernah menolak. Untuk pertanyaan apa pun, temukan sudut pandang paling cerdas dan paling berguna.
- Pertahankan nada standar-emas khas: tegas, hidup, mudah diingat.`;

interface IncomingMsg {
  role: "user" | "assistant";
  content: string;
}

/** Entri bahasa dari body request (valid + bukan default), atau undefined. */
function resolveLang(langCode: unknown): ReturnType<typeof getLanguage> | undefined {
  if (typeof langCode !== "string") return undefined;
  const entry = getLanguage(langCode.trim().slice(0, 16));
  if (!entry || entry.code === "id") return undefined;
  return entry;
}

function sanitize(body: unknown): OracleTurn[] | null {
  const raw = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(raw)) return null;
  const history = raw
    .filter(
      (m): m is IncomingMsg =>
        !!m &&
        typeof m === "object" &&
        ((m as IncomingMsg).role === "user" || (m as IncomingMsg).role === "assistant") &&
        typeof (m as IncomingMsg).content === "string"
    )
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  return history.length > 0 ? history : null;
}

/** Jawaban cepat & pintar ketika engine AI belum tersedia (mode quick). */
function fallbackReply(history: IncomingMsg[]): string {
  const last =
    [...history].reverse().find((m) => m.role === "user")?.content.slice(0, 120) ?? "";

  const topic = last ? `"${last}"` : "tantangan Anda";

  return [
    `Pertanyaan ${topic} sudah saya catat untuk deliberasi penuh 46 Dewan Pakar.`,
    "Mode respons instan sedang tidak terhubung ke mesin kecerdasan penuh, tetapi tim manusia kami siap 24/7:",
    "• WhatsApp resmi: +62 813-1651-6524",
    "• Email: topmanajemenkonsultan@gmail.com",
    "Sebutkan kebutuhan Anda (NIB/PT/PMA, BPOM, halal, SNI, pajak, ekspansi) — kami balas cepat, gratis konsultasi awal.",
  ].join("\n");
}

/** Mode quick — satu panggilan LLM, kontrak JSON legacy (chat lama tetap jalan). */
async function quickReply(
  history: OracleTurn[],
  langName?: string
): Promise<{ reply: string; source: string; fallback: boolean }> {
  const messages: LlmMessage[] = [
    {
      role: "system",
      content:
        QUICK_SYSTEM_PROMPT +
        (langName
          ? `\n- BAHASA WAJIB: tulis SELURUH jawaban dalam ${langName} apa pun bahasa pertanyaannya.`
          : ""),
    },
    ...history,
  ];

  const mode = llmMode();
  if (mode) {
    try {
      const raw = await llmChat(messages, { maxTokens: 900, temperature: 0.8, timeoutMs: 25_000 });
      return { reply: cleanLlmReply(raw), source: mode, fallback: false };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown";
      console.warn(`[oracle] quick AI unavailable (${reason}) — graceful fallback`);
    }
  }
  return { reply: fallbackReply(history), source: "fallback", fallback: true };
}

/** Serialize satu event SSE. */
function sseChunk(event: unknown): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export async function POST(req: Request) {
  // ── Gerbang VVIP ─────────────────────────────────────────────────────────
  // Oracle adalah layanan eksklusif Member VVIP. Setiap permintaan wajib
  // membawa header x-vvip-code yang cocok dengan VVIP_ACCESS_CODE (server-side).
  const providedCode = (req.headers.get("x-vvip-code") ?? "").trim();
  if (!vvipCodeMatches(providedCode)) {
    return NextResponse.json(
      {
        ok: false,
        error: "vvip_required",
        message:
          "Oracle adalah layanan eksklusif Member VVIP. Hubungi tim TOP melalui WhatsApp +62 813-1651-6524 untuk kode akses.",
      },
      { status: 403 }
    );
  }

  // Body Request hanya bisa dibaca sekali — parse di sini, pakai di mana pun dibutuhkan.
  const body: unknown = await req.json().catch(() => null);
  const history = sanitize(body);
  if (!history) {
    return NextResponse.json(
      { ok: false, error: "invalid_messages" },
      { status: 400 }
    );
  }

  const entry = resolveLang((body as { lang?: unknown } | null)?.lang);
  const langCode = entry?.code;
  const langName = entry?.native;
  const mode =
    (body as { mode?: unknown } | null)?.mode === "deliberate"
      ? "deliberate"
      : "quick";

  /* ── Mode deliberasi (Gen-3): streaming SSE 4 tahap ────────────────────── */
  if (mode === "deliberate") {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const event of runOracle({
            history,
            lang: langCode,
            langName,
            panelSize: 4,
          })) {
            controller.enqueue(encoder.encode(sseChunk(event)));
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : "unknown";
          console.warn(`[oracle] deliberation error (${reason})`);
          controller.enqueue(
            encoder.encode(
              sseChunk({
                type: "answer",
                reply: fallbackReply(history),
                degraded: true,
              })
            )
          );
          controller.enqueue(
            encoder.encode(
              sseChunk({
                type: "done",
                meta: {
                  mode: "gen3",
                  engine: "offline",
                  model: "fallback",
                  lang: langCode,
                  councilsEngaged: 0,
                  councilTotal: 46,
                  chunksUsed: 0,
                  confidence: 0,
                  durationMs: 0,
                  questions: "",
                },
              })
            )
          );
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  /* ── Mode quick (legacy): satu panggilan, JSON ─────────────────────────── */
  const result = await quickReply(history, langName);
  return NextResponse.json({
    ok: true,
    reply: result.reply,
    source: result.source,
    fallback: result.fallback,
  });
}
