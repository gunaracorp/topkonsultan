/**
 * src/lib/oracle/council-router.ts — Penugasan Dewan untuk Oracle Gen-3.
 * ----------------------------------------------------------------------------
 * Mencetak skor relevansi seluruh 46 Dewan Pakar terhadap pertanyaan, lalu
 * memilih 3-4 dewan teratas sebagai panel deliberasi.
 *
 * Skor = gabungan:
 *   1. BM25-lite atas kosakata dewan (nama, blurb, mastery, capabilities) —
 *      dibangun otomatis dari COUNCIL_PROFILES + COUNCILS.
 *   2. BOOST kurasi: kata kunci domain yang selaras dengan keahlian dewan
 *      (dipetakan manual untuk kualitas routing, mis. "pajak" → Global Macro).
 */

import { COUNCILS } from "@/data/content";
import { COUNCIL_PROFILES } from "@/data/council-profiles";
import { slugify } from "@/data/extended-types";
import { tokenize } from "./retriever";

export interface RoutedCouncil {
  name: string;
  slug: string;
  chair: string;
  chairTitle: string;
  seat: string;
  category: string;
  blurb: string;
  mastery: string;
  capabilities: string[];
  score: number;
}

interface CouncilVocab {
  name: string;
  category: string;
  blurb: string;
  chair: string;
  chairTitle: string;
  seat: string;
  mastery: string;
  capabilities: string[];
  /** bobot term → w (idf-lite dihitung saat build) */
  vocab: Map<string, number>;
}

/* ------------------------- Boost kurasi per dewan -------------------------- */
/** Kata kunci domain pertanyaan → dewan yang paling menyentuhnya. */
const DOMAIN_BOOSTS: Record<string, string[]> = {
  "Quantum Strategy": ["strategi", "kompetitor", "persaingan", "masa depan", "ekspansi", "menang", "growth"],
  "Organizational Alchemy": ["organisasi", "struktur", "manajemen", "tim", "hr", "sdm", "budaya", "produktivitas", "restrukturisasi"],
  "M&A & Consolidation": ["merger", "akuisisi", "ma", "beli perusahaan", "menjual saham", "konsolidasi", "due diligence", "sinergi"],
  "Market Creation": ["pasar", "kategori", "branding", "posisi", "pelanggan", "produk baru", "marketing", "nike", "kompetisi pasar"],
  "Crisis Command": ["krisis", "gagal", "bangkrut", "macet", "sanctions", "sanksi", "darurat", "penyelamatan", "putus kontrak"],
  "Legacy & Succession": ["suksesi", "warisan", "keluarga", "generasi", "holding", "trust", "dinasti", "pensiun"],
  "Peak Performance": ["kinerja", "performa", "motivasi", "energi", "disiplin", "tim kuat", "leadership", "kepemimpinan"],
  "Future Foresight": ["tren", "forecast", "proyeksi", "2030", "masa depan", "disrupsi", "signal"],
  "Artificial General Intelligence": ["ai", "kecerdasan buatan", "machine learning", "otomatisasi ai", "llm", "chatbot", "generative"],
  "Quantum Computing": ["quantum", "komputasi kuantum", "kriptografi", "kalkulasi berat"],
  "Cyber Defense": ["keamanan siber", "hacking", "data bocor", "ransomware", "keamanan data", "siber", "serangan"],
  "Cloud & Edge Architecture": ["cloud", "infrastruktur", "server", "aplikasi", "saas", "devops", "skalabilitas"],
  "Robotics & Automation": ["robot", "otomasi", "otomatisasi", "pabrik", "mesin", "efficiency"],
  "Digital Trust & Blockchain": ["blockchain", "crypto", "token", "web3", "kepercayaan digital", "kyc"],
  "Data Intelligence": ["data", "analitik", "dashboard", "insight data", "statistik", "metrics", "big data"],
  "Immersive Realities": ["vr", "ar", "metaverse", "3d", "virtual"],
  "Advanced Materials": ["material", "komposit", "manufaktur", "produksi barang"],
  "Energy & Fusion": ["energi", "listrik", "solar", "battery", "minyak", "gas", "kelistrikan"],
  "Aerospace & Orbital": ["dirgantara", "aviasi", "satelit", "luar angkasa", "penerbangan"],
  Biotechnology: ["bioteknologi", "farmasi", "kesehatan produk", "enzyme", "genetika"],
  Nanotechnology: ["nano", "material nano", "presisi kecil"],
  "Climate Engineering": ["iklim", "carbon", "karbon", "esg", "keberlanjutan", "emisi", "hijau"],
  "Space Resources": ["ruang angkasa", "sumber daya", "asteroid", "mining luar angkasa"],
  "Deep Ocean Systems": ["laut", "maritim", "kapal", "pelabuhan", "kelautan"],
  "Global Macro": ["ekonomi", "inflasi", "suku bunga", "makro", "resesi", "kur", "valuta", "pajak", "regulasi makro", "biaya"],
  "Sovereign Wealth": ["dana", "swf", "kekayaan negara", "investasi besar", "bumn"],
  "Private Capital": ["modal", "vc", "pe", "pendanaan", "investor", "series a", "funding", "galang modal", "valuasi", "valuation"],
  "Actuarial Science": ["risiko", "aktuarial", "asuransi", "premi", "probabilitas", "pensiun"],
  "Forensic Audit": ["audit", "fraud", "penipuan", "kecurangan", "forensic", "penggelapan", "keuangan kacau"],
  "Wealth Architecture": ["kekayaan", "aset", "portofolio", "diversifikasi", "kaya", "finansial"],
  "Geopolitical Risk": ["geopolitik", "ekspor", "impor", "perang", "bea", "tarif", "sanksi internasional", "dagang luar negeri"],
  Geopolitics: ["negara", "pemerintah", "hubungan internasional", "ASEAN"],
  "Constitutional Design": ["hukum", "konstitusi", "regulasi", "undang-undang", "kebijakan hukum"],
  "Public Policy": ["pemerintah", "kebijakan", "perizinan", "regulasi", "izin", "legislasi", "birokrasi", "instansi", "kementerian"],
  "Megacity Planning": ["kota", "urban", "properti", "gedung", "lokasi usaha", "tata kota", "mall", "ruang"],
  "Education Systems": ["pendidikan", "sekolah", "kursus", "pelatihan", "akademik"],
  "Food & Agriculture": ["pangan", "pertanian", "makanan", "restoran", "f&b", "kuliner", "hasil tani", "kopi", "susu", "minuman", "cafe", "beverage", "kedai", "pangan olahan"],
  "Ethics & Philosophy": ["etika", "moral", "keputusan sulit", "filosofi", "nilai"],
  "Culture & Anthropology": ["budaya", "masyarakat", "komunitas", "adat", "perilaku konsumen"],
  "Longevity Medicine": ["kesehatan", "medis", "klinik", "umur panjang", "apotek"],
  Neuroscience: ["otak", "neuro", "kognitif", "perilaku", "keputusan konsumen"],
  "Precision Nutrition": ["nutrisi", "gizi", "makanan sehat", "diet"],
  "Peak Psychology": ["psikologi", "mental", "burnout", "stres", "kepala"],
  "Human Performance": ["capaian manusia", "atlet", "stamina", "potensi"],
  "Creative Intelligence": ["kreativitas", "desain", "ide", "inovasi", "konten"],
  "Arts & Aesthetics": ["seni", "estetika", "visual", "merek visual"],
};

/** Palung default: bila tidak ada yang relevan, panel strategi umum. */
const DEFAULT_PANEL = ["Quantum Strategy", "Global Macro", "Market Creation"];

let vocabCache: CouncilVocab[] | null = null;

function buildVocab(): CouncilVocab[] {
  const docs = COUNCIL_PROFILES;
  const blurbs = new Map(COUNCILS.map((c) => [c.name, c] as const));

  return docs.map((p) => {
    const raw = [
      p.name,
      p.chairTitle,
      p.mastery,
      ...(p.capabilities ?? []),
      blurbs.get(p.name)?.blurb ?? "",
      ...(DOMAIN_BOOSTS[p.name] ?? []),
    ].join(" ");
    const vocab = new Map<string, number>();
    for (const t of tokenize(raw)) {
      const w = DOMAIN_BOOSTS[p.name]?.includes(t) ? 2.4 : 1;
      vocab.set(t, (vocab.get(t) ?? 0) + w);
    }
    // bobot term di NAMA dewan lebih tinggi
    for (const t of tokenize(p.name)) vocab.set(t, (vocab.get(t) ?? 1) + 1.5);
    return {
      name: p.name,
      category: blurbs.get(p.name)?.category ?? "Dewan Pakar",
      blurb: blurbs.get(p.name)?.blurb ?? "",
      chair: p.chair,
      chairTitle: p.chairTitle,
      seat: p.seat,
      mastery: p.mastery,
      capabilities: p.capabilities ?? [],
      vocab,
    } satisfies CouncilVocab;
  });
}

function getVocab(): CouncilVocab[] {
  if (!vocabCache) return buildVocab();
  return vocabCache;
}

/** Skor kecocokan pertanyaan terhadap satu dewan (BM25-lite). */
function scoreCouncil(questionTokens: string[], c: CouncilVocab): number {
  if (questionTokens.length === 0) return 0;
  const maxIdf = Math.log(1 + 46 / 4); // 46 dewan
  let score = 0;
  for (const t of questionTokens) {
    const w = c.vocab.get(t);
    if (!w) continue;
    const df = 2; // term dalam dewan kira-kira langka → idf tinggi tapi dibatasi
    const idf = Math.min(maxIdf, Math.log(1 + 46 / df));
    score += idf * w;
  }
  return score / Math.sqrt(questionTokens.length); // normalisasi panjang pertanyaan
}

/**
 * Pilih panel dewan untuk sebuah pertanyaan.
 * @param question pertanyaan pengguna (plain text)
 * @param k jumlah dewan (default 4, maksimal 5)
 */
export function routeCouncils(question: string, k = 4): RoutedCouncil[] {
  const vocab = getVocab();
  const tokens = tokenize(question);
  const scored = vocab
    .map((c) => ({ c, score: scoreCouncil(tokens, c) }))
    .sort((a, b) => b.score - a.score);

  const topK = Math.min(Math.max(k, 3), 5);
  const POSITIVE = 0.5;

  // Hanya dewan dengan sinyal nyata; sisanya diisi panel strategi default
  // agar deliberasi selalu berkelas dan tidak ada dewan skor nol.
  const chosen: { c: CouncilVocab; score: number }[] = [];
  for (const s of scored) {
    if (chosen.length >= topK) break;
    if (s.score > POSITIVE) chosen.push(s);
  }
  for (const name of DEFAULT_PANEL) {
    if (chosen.length >= Math.min(topK, 3)) break;
    const found = scored.find((s) => s.c.name === name);
    if (found && !chosen.some((s) => s.c.name === name)) chosen.push(found);
  }

  return chosen.map(({ c, score }) => ({
    name: c.name,
    slug: slugify(c.name),
    chair: c.chair,
    chairTitle: c.chairTitle,
    seat: c.seat,
    category: c.category,
    blurb: c.blurb,
    mastery: c.mastery,
    capabilities: c.capabilities,
    score: Number(score.toFixed(3)),
  }));
}
