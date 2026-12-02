/**
 * src/lib/oracle/llm.ts — Adapter LLM untuk Oracle Gen-3.
 * ----------------------------------------------------------------------------
 * Dua provider, dipilih otomatis:
 *   1. ENV  — endpoint OpenAI-compatible (AI_API_KEY [+ AI_BASE_URL + AI_MODEL])
 *             dipakai di produksi (Vercel) — cocok GLM Z.AI/BigModel.
 *   2. SANDBOX — z-ai-web-dev-sdk (backend only) untuk lingkungan sandbox.
 * Bila keduanya gagal/tak tersedia → engine memakai mode RAG-only offline.
 *
 * Semua panggilan ber-timeout agar deliberasi tetap tuntas dalam batas waktu.
 */

import ZAI from "z-ai-web-dev-sdk";

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmOptions {
  maxTokens?: number;
  temperature?: number;
  /** Batas keras durasi panggilan (ms). */
  timeoutMs?: number;
  /** Jumlah percobaan ulang saat gagal (rate-limit/lonjakan). Default 1. */
  retries?: number;
}

export type LlmMode = "env" | "sandbox" | "offline";

export function llmMode(): Exclude<LlmMode, "offline"> | null {
  return process.env.AI_API_KEY ? "env" : "sandbox";
}

export function llmModelLabel(): string {
  return process.env.AI_MODEL ?? "glm-4.6";
}

/** Panggilan inti dengan retry ringan (rate-limit & lonjakan sesaat). */
export async function llmChat(
  messages: LlmMessage[],
  opts: LlmOptions = {}
): Promise<string> {
  const { maxTokens = 900, temperature = 0.7, timeoutMs = 22_000, retries = 1 } = opts;
  const mode = llmMode();
  if (mode === "env") {
    return envChat(messages, { maxTokens, temperature, timeoutMs, retries });
  }
  return sandboxChat(messages, timeoutMs, retries);
}

/* ------------------------------ Provider ENV ------------------------------- */

async function envChat(
  messages: LlmMessage[],
  { maxTokens, temperature, timeoutMs, retries }: { maxTokens: number; temperature: number; timeoutMs: number; retries: number }
): Promise<string> {
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) throw new Error("AI_API_KEY not configured");

  const baseUrl = (process.env.AI_BASE_URL ?? "https://api.z.ai/api/paas/v4").replace(/\/+$/, "");
  const model = process.env.AI_MODEL ?? "glm-4.6";

  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  // GLM (Z.AI / BigModel): matikan reasoning agar deliberasi cepat & hemat token.
  if (/z\.ai|bigmodel/i.test(baseUrl)) {
    payload.thinking = { type: "disabled" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`provider responded ${res.status}`);
        const data = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (!text) throw new Error("empty reply from provider");
        return text;
      } catch (err) {
        if (attempt >= retries) throw err;
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------------------- Provider SANDBOX ----------------------------- */

async function sandboxChat(messages: LlmMessage[], timeoutMs: number, retries: number): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const zai = await ZAI.create();
      const call = zai.chat.completions.create({
        messages,
        thinking: { type: "disabled" },
      });

      const timeout = new Promise<never>((_, reject) => {
        const t = setTimeout(() => reject(new Error("sandbox llm timeout")), timeoutMs);
        if (typeof t.unref === "function") t.unref();
      });

      const completion = await Promise.race([call, timeout]);
      const text = completion.choices[0]?.message?.content?.trim();
      if (!text) throw new Error("empty_reply");
      return text;
    } catch (err) {
      if (attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
    }
  }
}

/** Bersihkan artefak markdown ringan dari jawaban LLM (konsisten dengan chat lama). */
export function cleanLlmReply(raw: string): string {
  return raw
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/^#{1,4}\s*/gm, "")
    .trim();
}
