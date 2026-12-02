/**
 * src/lib/oracle/retriever.ts — Retriever BM25 untuk Oracle Gen-3 (RAG).
 * ----------------------------------------------------------------------------
 * BM25 klasik (k1/b standar) di atas korpus statis knowledge.ts.
 * - Tokenizer sadar-bahasa: ASCII + angka, stopwords Indonesia & Inggris.
 * - Dokumen mendapat boost kecil bila term muncul di title/tag (field-weighted).
 * - Indeks dibangun sekali per proses (lazy singleton) — 0 jaringan, 0 I/O.
 */

import { oracleCorpus, type OracleDoc } from "./knowledge";

/* ------------------------------- Tokenizer -------------------------------- */

const STOPWORDS = new Set([
  // Indonesia
  "yang","dan","di","ke","dari","untuk","dengan","pada","adalah","itu","ini","atau",
  "juga","akan","tidak","bukan","ada","oleh","sebagai","karena","agar","bila","jika",
  "dalam","saya","kami","kita","anda","mereka","bagaimana","apa","apakah","bisa",
  "harus","perlu","boleh","sudah","belum","masih","hanya","lebih","paling","sangat",
  "setelah","sebelum","antara","terhadap","tentang","secara","selama",
  "melalui","sampai","hingga","bahwa","yaitu","yakni","sedangkan","maka","namun",
  "tetapi","adapun","misal","contoh","seperti","tepat","nya","kah","lah","pun",
  "gimana","kenapa","cara","aja","saja","dong","ya","biar","supaya","saat","mulai",
  "mau","ingin","pakai","pake","mana","kapan","siapa","seberapa","berapa",
  "bulan","hari","minggu","tahun","besok","nanti","terakhir","selanjutnya",
  // Inggris (pertanyaan bilingual)
  "the","a","an","of","to","in","for","on","is","are","with","and","or","what",
  "how","when","which","that","this","it","be","can","should","need","must","do",
  "does","i","we","you","they","my","our","your","their","at","by","from","as",
  "if","then","than","so","but","not","about","into","over","after","before",
]);

/**
 * Stemmer ringan bahasa Indonesia — konsisten diterapkan pada KEDUA sisi
 * (pertanyaan & indeks/kosakata) sehingga pencocokan tetap harmonis:
 * partikel/kepemilikan (nya, ku, mu, lah, kah, tah, pun) lalu derivasi umum
 * (kan, an). Satu sufiks per token, sisa minimal 3 huruf.
 */
const STRIP_SUFFIXES = ["nyalah", "nya", "ku", "mu", "lah", "kah", "tah", "pun", "kan", "an"] as const;

function stemId(token: string): string {
  for (const suf of STRIP_SUFFIXES) {
    if (token.length - suf.length >= 3 && token.endsWith(suf)) {
      return token.slice(0, token.length - suf.length);
    }
  }
  return token;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && t.length <= 40 && !STOPWORDS.has(t))
    .map(stemId);
}

/* ------------------------------ Struktur indeks ---------------------------- */

interface IndexedDoc {
  doc: OracleDoc;
  /** frekuensi term pada body dokumen */
  tf: Map<string, number>;
  /** panjang dokumen dalam term */
  len: number;
  /** term di title/tags (untuk field boost) */
  fieldTerms: Set<string>;
}

interface Bm25Index {
  docs: IndexedDoc[];
  /** docFreq: term → jumlah dokumen yang memuatnya */
  df: Map<string, number>;
  avgLen: number;
}

const K1 = 1.4;
const B = 0.72;
/** Bobot tambahan bila term juga ada di title/tags. */
const FIELD_BOOST = 1.6;

let indexPromise: Bm25Index | null = null;

function buildIndex(): Bm25Index {
  const corpus = oracleCorpus();
  const docs: IndexedDoc[] = corpus.map((doc) => {
    const tf = new Map<string, number>();
    const body = tokenize(
      `${doc.tags.join(" ")} ${doc.title} ${doc.content}`
    );
    for (const t of body) tf.set(t, (tf.get(t) ?? 0) + 1);
    const fieldTerms = new Set(tokenize(`${doc.title} ${doc.tags.join(" ")}`));
    return { doc, tf, len: body.length, fieldTerms };
  });

  const df = new Map<string, number>();
  for (const d of docs) {
    for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const avgLen = docs.length
    ? docs.reduce((n, d) => n + d.len, 0) / docs.length
    : 1;

  return { docs, df, avgLen };
}

function getIndex(): Bm25Index {
  if (!indexPromise) indexPromise = buildIndex();
  return indexPromise;
}

/* --------------------------------- Scoring --------------------------------- */

export interface RetrievedChunk {
  doc: OracleDoc;
  score: number;
  /** potongan konten paling relevan (untuk tampilan sitasi). */
  snippet: string;
}

function idf(index: Bm25Index, term: string): number {
  const n = index.docs.length;
  const df = index.df.get(term) ?? 0;
  // BM25+ variant clamp: log((n - df + 0.5) / (df + 0.5) + 1)
  return Math.log((n - df + 0.5) / (df + 0.5) + 1);
}

function snippetFor(doc: OracleDoc, terms: string[]): string {
  const sentences = doc.content.split(/(?<=[.!?])\s+/);
  let best = sentences[0] ?? doc.content;
  let bestScore = -1;
  const termSet = new Set(terms);
  for (const s of sentences) {
    const toks = tokenize(s);
    const score = toks.reduce((acc, t) => acc + (termSet.has(t) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best.length > 260 ? `${best.slice(0, 257)}…` : best;
}

/** Ambil K dokumen paling relevan untuk sebuah query. */
export function retrieve(query: string, topK = 6): RetrievedChunk[] {
  const index = getIndex();
  const queryTerms = [...new Set(tokenize(query))];
  if (queryTerms.length === 0 || index.docs.length === 0) return [];

  const scored: RetrievedChunk[] = index.docs.map((entry) => {
    let score = 0;
    for (const term of queryTerms) {
      const f = entry.tf.get(term);
      if (!f) continue;
      const tfNorm =
        (f * (K1 + 1)) /
        (f + K1 * (1 - B + B * (entry.len / index.avgLen)));
      const fieldFactor = entry.fieldTerms.has(term) ? FIELD_BOOST : 1;
      score += idf(index, term) * tfNorm * fieldFactor;
    }
    return {
      doc: entry.doc,
      score,
      snippet: snippetFor(entry.doc, queryTerms),
    };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

/** Nilai relevansi maksimum — untuk mengukur kualitas retrieval (meta). */
export function retrievalConfidence(chunks: RetrievedChunk[]): number {
  if (chunks.length === 0) return 0;
  const top = chunks[0].score;
  // Skala kira-kira: >8 kuat, 3-8 sedang, <3 lemah.
  return Math.max(0, Math.min(1, top / 8));
}
