/**
 * src/lib/oracle/knowledge.ts — Korpus Pengetahuan Oracle Gen-3 (RAG).
 * ----------------------------------------------------------------------------
 * Sumber pengetahuan yang diindeks untuk Retrieval-Augmented Generation:
 *   1. Katalog PERIZINAN (36 izin)  — data situs itu sendiri (single source of truth).
 *   2. Kategori + jasa populer dari katalog 500 JASA.
 *   3. Dokumen kurasi regulasi Indonesia + pengetahuan produk TOP.
 *
 * Semua dokumen bersifat deterministik (tidak ada I/O, tidak ada jaringan) —
 * indeks BM25 dibangun sekali per proses di retriever.ts.
 *
 * Akurasi: dokumen kurasi hanya memuat fakta umum yang mapan (nama UU/PP,
 * mekanisme, urutan proses) dengan penanda "umumnya/bervariasi" untuk angka;
 * tidak ada angka biaya atau nomor SK yang dikarang.
 */

import { PERIZINAN, PERIZINAN_CATEGORIES } from "@/data/perizinan";
import { JASA_CATEGORIES, JASA_ITEMS } from "@/data/jasa";

export interface OracleDoc {
  /** ID stabil untuk sitasi, mis. "reg:oss-rba" / "izin:pendirian-pt". */
  id: string;
  title: string;
  category: string;
  agency?: string;
  tags: string[];
  content: string;
}

/** Gabungkan field data situs yang bisa berupa string | string[] dengan aman. */
function joinText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(". ");
  }
  return "";
}

/* ============================ 1. KATALOG PERIZINAN ========================== */

function perizinanDocs(): OracleDoc[] {
  const catName = (id: string): string =>
    PERIZINAN_CATEGORIES.find((c) => c.id === id)?.name ?? "Perizinan";

  return PERIZINAN.map((p) => {
    const req = joinText(p.requirements);
    const proc = joinText(p.process);
    const parts = [
      joinText(p.description),
      req ? `Syarat umum: ${req}` : "",
      proc ? `Alur proses: ${proc}` : "",
      p.timeline ? `Estimasi waktu (bervariasi per kasus): ${p.timeline}.` : "",
      p.validity ? `Masa berlaku: ${p.validity}.` : "",
      p.agency ? `Instansi terkait: ${p.agency}.` : "",
    ].filter((s) => s.trim().length > 0);

    return {
      id: `izin:${p.slug}`,
      title: p.name,
      category: catName(p.categoryId),
      agency: p.agency,
      tags: [
        ...p.slug.split("-"),
        ...(p.enName ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean),
      ],
      content: parts.join(" "),
    } satisfies OracleDoc;
  });
}

/* ============================== 2. KATALOG JASA ============================= */

function jasaCategoryDocs(): OracleDoc[] {
  return JASA_CATEGORIES.map((c) => ({
    id: `jasa-cat:${c.id}`,
    title: `Layanan ${c.name}`,
    category: "Layanan TOP",
    tags: c.id.split("-").concat("jasa", "layanan"),
    content: `${c.name}${c.enName ? ` (${c.enName})` : ""}. ${c.intro ?? ""}`.trim(),
  }));
}

function jasaPopularDocs(limit: number): OracleDoc[] {
  const popular = JASA_ITEMS.filter((j) => j.populer).slice(0, limit);
  return popular.map((j) => ({
    id: `jasa:${j.slug}`,
    title: j.title,
    category: "Layanan TOP",
    agency: j.agency,
    tags: [
      ...j.slug.split("-"),
      ...(Array.isArray(j.keywords) ? j.keywords : joinText(j.keywords).split(", ")),
    ],
    content: `${j.title}. ${joinText(j.desc)} ${
      j.timeline ? `Estimasi waktu: ${joinText(j.timeline)}.` : ""
    } ${j.agency ? `Instansi: ${joinText(j.agency)}.` : ""}`.trim(),
  }));
}

/* ======================= 3. DOKUMEN KURASI REGULASI ======================== */

const CURATED: OracleDoc[] = [
  {
    id: "reg:oss-rba-nib",
    title: "OSS-RBA & Nomor Induk Berusaha (NIB)",
    category: "Regulasi Perizinan",
    agency: "BKPM / OSS",
    tags: ["nib", "oss", "oss-rba", "perizinan berusaha", "bkpm", "perizinan tunggal"],
    content:
      "Perizinan berusaha Indonesia berbasis risiko (OSS-RBA) diatur antara lain PP No. 5 Tahun 2021 dan UU Cipta Kerja. NIB adalah identitas tunggal wajib bagi setiap pelaku usaha (PT, CV, perorangan, PMA) dan sekaligus berlaku sebagai APL (Angka Pengenal Impor) untuk kegiatan impor tertentu. Alur umum: buat akun di OSS (akun dikonfirmasi Kemenkeu/BJM), isi profil dan KBLI, lalu NIB terbit umumnya dalam hitungan menit sampai hari kerja setelah data lengkap dan terverifikasi. Risiko usaha (rendah/menengah rendah/menengah tinggi/tinggi) menentukan persyaratan lanjutan: sertifikat standar, verifikasi, atau perizinan khusus.",
  },
  {
    id: "reg:pendirian-pt",
    title: "Pendirian PT — Notaris, AHU, NPWP Badan",
    category: "Regulasi Perizinan",
    agency: "Kemenkumham (AHU)",
    tags: ["pt", "pendirian pt", "akta", "notaris", "ahu", "sk kemenkumham", "badan hukum"],
    content:
      "Pendirian Perseroan Terbatas mengikuti UU No. 40 Tahun 2007: akta pendirian di hadapan notaris, pengesahan badan hukum (SK) via sistem AHU Kemenkumham, lalu NPWP badan. Dokumen umum: KTP & NPWP pendiri/pengurus, alamat domisili usaha, rencana kegiatan usaha (KBLI). Bila dokumen lengkap, proses umumnya 3-7 hari kerja sampai SK terbit. PT wajib laporan tahunan (LO-LK) dan apabila memenuhi kriteria wajib audit laporan keuangan oleh akuntan publik.",
  },
  {
    id: "reg:pt-pma",
    title: "PT PMA — Penanaman Modal Asing & Modal Minimum",
    category: "Regulasi Perizinan",
    agency: "BKPM / OSS",
    tags: ["pma", "penanaman modal asing", "asing", "foreign investment", "bkpm", "modal"],
    content:
      "Penanaman modal asing berbadan PT PMA diatur UU No. 25 Tahun 2007 jo. UU Cipta Kerja dan Perpres bidang penanaman modal (Perpres 10/2021 jo. 14/2022). Syarat struktural yang mapan: modal diimplementasikan minimal Rp 10 miliar di luar tanah dan bangunan per lokasi untuk setiap KBLI 5 digit dengan PMA; kepemilikan asing mengikuti daftar sektor yang terbuka/terbatas/tertutup. PMA wajib mengajukan LKPM berkala melalui OSS. Saham pemegang asing harus dipegang langsung atau melalui pemegang saham yang sahamnya ditahan asing.",
  },
  {
    id: "reg:kbli",
    title: "KBLI — Klasifikasi Lapangan Usaha Indonesia",
    category: "Regulasi Perizinan",
    agency: "BPS / OSS",
    tags: ["kbli", "klasifikasi usaha", "kbli 2020", "lapangan usaha"],
    content:
      "KBLI (Klasifikasi Baku Lapangan Usaha Indonesia, edisi 2020) adalah kode 5 digit untuk setiap jenis kegiatan usaha; digunakan pada NIB, perizinan turunan, dan administrasi pajak. Satu badan usaha dapat memuat lebih dari satu KBLI selama sesuai tujuan; kegiatan utama menentukan persyaratan perizinan turunan. Kesalahan memilih KBLI adalah penyebab umum perizinan turunan ditolak — pilih KBLI yang paling akurat menggambarkan aktivitas utama, bukan yang paling mudah terbit.",
  },
  {
    id: "reg:kitas-imk",
    title: "KITAS & Izin Bekerja WNA (IMK)",
    category: "Regulasi Perizinan",
    agency: "Imigrasi & Kemnaker",
    tags: ["kitas", "wna", "tenaga kerja asing", "imk", "imta", "vitas", "izin tinggal"],
    content:
      "WNA yang bekerja di Indonesia memerlukan izin tenaga kerja asing (mekanisme IMK di bawah Kemnaker) dan izin tinggal terbatas (KITAS) dari Imigrasi; UU No. 6 Tahun 2011 tentang Keimigrasian. Untuk direksi/komisaris PT PMA tersedia mekanisme izin tinggal untuk bekerja sebagai pengurus. Alur umum: perusahaan menjadi sponsor, pengajuan dari luar negeri (VITAS) atau dalam negeri, lalu Kartu Izin Tinggal dan STM. Durasi KITAS mengikuti kontrak kerja, umumnya 6-12 bulan dan dapat diperpanjang. Kompetensi tertentu dapat menuntut kemitraan dengan tenaga kerja Indonesia (transfer pengetahuan).",
  },
  {
    id: "reg:pajak-npwp",
    title: "Pajak Badan: NPWP, SPT, PPh & PPN",
    category: "Regulasi Perizinan",
    agency: "Kemenkeu (DJP)",
    tags: ["pajak", "npwp", "spt", "pph badan", "ppn", "coretax", "nik", "tarif pajak"],
    content:
      "Sejak sistem Coretax (mulai 2025), NPWP badan menggunakan 16 digit dan untuk individu mengikuti NIK (UU HPP). Tarif yang mapan: PPh Badan 22%; PPN 11% sejak April 2022, dengan 12% sejak 1 Januari 2025 hanya untuk penyerahan barang mewah — tarif umum barang/jasa tetap efektif 11% dengan mekanisme kredit pajak. PT wajib SPT Tahunan Badan (batas 4 bulan setelah tahun buku) dan SPT Masa bulanan (PPN, PPh 21/26, PPh 23/4(2), PPh 15). Keterlambatan dikenakan sanksi administratif. Laporan transaksi pihak berelasi wajib bila memenuhi ambang transaksi.",
  },
  {
    id: "reg:bpom-izin-edar",
    title: "BPOM — Izin Edar Pangan Olahan (MD), Kosmetik & Obat",
    category: "Regulasi Perizinan",
    agency: "BPOM",
    tags: ["bpom", "izin edar", "md", "cpmb", "kosmetik", "obat", "pangan olahan", "pirt"],
    content:
      "Produk yang diedarkan wajib memiliki izin edar BPOM: nomor MD untuk pangan olahan industri, notifikasi kosmetik, izin edar obat, serta PIRT untuk pangan industri rumah tangga berisiko rendah. Alur umum: legalitas badan usaha, fasilitas produksi memenuhi CPMB/CPPOB (dipemeriksa BPOM), registrasi produk dengan komposisi & label sesuai, baru nomor izin edar terbit per produk. Durasi bervariasi dari beberapa minggu (kosmetik) sampai bulan-bulan (obat). Label wajib memuat nomor izin, komposisi, dan informasi sesuai regulasi pelabelan.",
  },
  {
    id: "reg:halal-bpjph",
    title: "Sertifikasi Halal — BPJPH & JPH",
    category: "Regulasi Perizinan",
    agency: "BPJPH (Kemenag)",
    tags: ["halal", "bpjph", "sihalal", "lppom", "produk halal", "wajib halal"],
    content:
      "Sertifikasi produk halal diatur UU No. 33 Tahun 2014 tentang Jaminan Produk Halal (jo. UU Cipta Kerja) dan dikelola BPJPH: pengajuan via SIHALAL, pemrosesan oleh PPH (pendekatan self-declare untuk produk berisiko rendah dengan bimbingan auditor) atau audit LPH seperti LPPOM untuk produk lain. Wajib halal diimplementasikan bertahap untuk produk yang diedarkan di Indonesia. Sertifikat halal berlaku 4 tahun. Label halal Indonesia wajib dicantumkan pada produk bersertifikat.",
  },
  {
    id: "reg:sni-bsn",
    title: "SNI — Standar Nasional Indonesia & SPPT SNI",
    category: "Regulasi Perizinan",
    agency: "BSN / LSPro",
    tags: ["sni", "bsn", "standar", "sppt sni", "sni wajib", "lspro"],
    content:
      "SNI disahkan BSN; untuk produk dengan SNI wajib, produksi harus memenuhi standar dan mengantongi SPPT SNI (Sertifikat Penggunaan Tanda SNI) dari LSPro terakreditasi KAN: uji laboratorium per standar, audit pabrik, penunjukan penandaan. SPPT berlaku 4 tahun dan dapat diperpanjang dengan audit ulang. Produk impor dalam kategori wajib SNI memenuhi syarat yang sama (LSPro, audit pabrik di negara asal). Daftar SNI wajib berkembang melalui peraturan per sektor.",
  },
  {
    id: "reg:pse-komdigi",
    title: "PSE Komdigi — Pendaftaran Sistem Elektronik",
    category: "Regulasi Perizinan",
    agency: "Komdigi",
    tags: ["pse", "komdigi", "kominfo", "sistem elektronik", "aplikasi", "e-commerce", "pse lngr"],
    content:
      "Penyelenggara Sistem Elektronik (PSE) wajib mendaftar sesuai UU ITE dan PP 71/2019: PSE Domestik untuk entitas Indonesia, PSE Lingkup Layanan Publik untuk entitas luar negeri yang melayani Indonesia. Registrasi via PSE Dashboard Komdigi; setelah pemenuhan dokumen, surat tanda pendaftaran diterbitkan. PSE wajib memenuhi kewajiban perlindungan data pengguna, kehadiran kontak resmi di Indonesia (PSE luar negeri), dan kerja sama penanganan konten. Tanda pendaftaran dapat dibekukan bila melanggar kewajiban.",
  },
  {
    id: "reg:merek-hki",
    title: "Merek & HKI — DJKI Kemenkumham",
    category: "Regulasi Perizinan",
    agency: "DJKI (Kemenkumham)",
    tags: ["merek", "trademark", "hki", "djki", "hak cipta", "paten", "desain industri"],
    content:
      "Pendaftaran merek diatur UU No. 20 Tahun 2016 via DJKI Kemenkumham: pemeriksaan formilitas, pengumuman, lalu pemeriksaan substantif (umumnya sampai 150 hari kerja bila tidak ada keberatan) dan sertifikat terbit; masa perlindungan 10 tahun sejak pendaftaran dan dapat diperpanjang. Sistem first-to-file: daftarkan merek sebelum branding berkembang agar tidak diklaim pihak lain. Hak cipta lahir otomatis saat karya dibuat (pendaftaran opsional), paten & desain industri diperiksa substansi dengan masa perlindungan berbeda.",
  },
  {
    id: "reg:bpjs",
    title: "BPJS Ketenagakerjaan & Kesehatan untuk Badan Usaha",
    category: "Regulasi Perizinan",
    agency: "BPJS",
    tags: ["bpjs", "jkk", "jkm", "jht", "jp", "jkn", "kesehatan", "karyawan"],
    content:
      "Badan usaha dengan NIB otomatis terekam sebagai APL (Anggota Peserta Luar) di BPJS Ketenagakerjaan. Kewajiban program: JKK (kecelakaan kerja) & JKM (kematian) dibiayai pemberi kerja, JHT & JP dibagi pemberi kerja dan pekerja; JKN-KIS via BPJS Kesehatan wajib bagi seluruh penduduk termasuk karyawan. Tarif mengikuti peraturan terkini (ketentuan program 2020 telah diganti Pasal 7 UU 3/2024). Kepatuhan BPJS sering menjadi syarat dokumen tender dan perizinan turunan tertentu.",
  },
  {
    id: "reg:amdal",
    title: "AMDAL / UKL-UPL — Persetujuan Lingkungan",
    category: "Regulasi Perizinan",
    agency: "KLH / Pemda",
    tags: ["amdal", "ukl upl", "lingkungan", "persetujuan lingkungan", "peralatan"],
    content:
      "Persetujuan Lingkungan Hidup diatur UU Cipta Kerja jo. PP 22/2021: usaha berisiko menengah tinggi/tinggi wajib UKL-UPL atau AMDAL (peralatan) tergantung dampak. Proses via sistem Amdalnet: formulir kerangka acuan, dokumen lingkungan, forum teknis, persetujuan — persetujuan lingkungan menjadi prasyarat perizinan berusaha di OSS. Penanggung jawab usaha wajib melaksanakan RKL-RPL (AMDAL) atau UKL-UPL dan melaporkannya berkala ke pengelola lingkungan hidup.",
  },
  {
    id: "reg:ekspor-impor",
    title: "Ekspor-Impor: API, HS Code, PEB/BC",
    category: "Regulasi Perizinan",
    agency: "Kemendag & Bea Cukai",
    tags: ["ekspor", "impor", "api-u", "api-p", "hs code", "peb", "bcl", "bea cukai", "lartas"],
    content:
      "Pelaku ekspor-impor memerlukan API-U (umum) atau API-P (produsen) yang kini terintegrasi di OSS sebagai bagian NIB, dengan aktifasi via Kemendag. Setiap barang diklasifikasi HS Code untuk tarif bea masuk dan PEB/BC sebagai dokumen keluar-masuk. Barang tertentu (tergantung HS) menuntut Lartas: izin/L-S pengawasan Kemendag, larangan & pembatasan dari kementerian teknis, atau pengawasan Bea Cukai. Pelaku baru umumnya memulai NIB + API, lalu menentukan Lartas berdasarkan HS Code komoditas.",
  },
  {
    id: "reg:slf-gedung",
    title: "SLF — Sertifikat Laik Fungsi Gedung (SIMBG)",
    category: "Regulasi Perizinan",
    agency: "Pemda / SIMBG",
    tags: ["slf", "gedung", "simbg", "laik fungsi", "bangunan", "pbg"],
    content:
      "Gedung yang beroperasi wajib mengantongi PBG (Persetujuan Bangunan Gedung) saat pembangunan dan SLF (Sertifikat Laik Fungsi) untuk pengoperasian; diurus via SIMBG oleh pemilik. SLF memeriksa aspek keselamatan struktur, utilitas, dan pengelolaan; berlaku 5 tahun dan wajib diperpanjang. SLF sering dipersyaratkan untuk izin usaha tertentu (hotel, restoran, pabrik) dan legalitas sewa kantor/gudang. Penilaian teknis oleh Tim Teknis sesuai peraturan daerah.",
  },
  {
    id: "reg:ojk",
    title: "Sektor Keuangan — Perizinan OJK",
    category: "Regulasi Perizinan",
    agency: "OJK",
    tags: ["ojk", "keuangan", "p2p", "asuransi", "multifinance", "sekuritas", "fintech"],
    content:
      "Kegiatan di sektor jasa keuangan (perbankan, asuransi, multifinance, sekuritas, fintech lending, dll.) memerlukan izin usaha dari OJK di bawah UU 4/2023 (P2SK) dan peraturan OJK per sektor — prosesnya bukan via OSS, tetapi pengajuan langsung dengan persyaratan modal, tata kelola, dan kepemilikan asing yang ketat. Aktivitas menghimpun dana tanpa izin OJK dapat menjadi tindak pidana. Kegiatan yang hanya mendukung keuangan (mis. edukasi, agregator informasi) umumnya tidak memerlukan izin OJK namun wajib mematuhi PDP dan aturan perlindungan konsumen.",
  },
  {
    id: "reg:uu-pdp",
    title: "UU PDP — Perlindungan Data Pribadi (UU 27/2022)",
    category: "Regulasi Perizinan",
    agency: "Komdigi",
    tags: ["pdp", "data pribadi", "privasi", "dpo", "keamanan data", "pelanggaran data"],
    content:
      "UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi mengatur pengendali & prosesor data: dasar pemrosesan, hak subjek (akses, hapus, tarik persetujuan), kewajiban keamanan, notifikasi kegagalan pelindungan data dalam 3x24 jam, dan penunjukan DPO bila wajib. Sanksi administratif hingga 2% pendapatan tahunan serta tuntutan pidana tertentu. Kepatuhan praktis: pemetaan data, dasar legal, kontrak prosesor, kebijakan retensi, dan rencana respons insiden — relevan untuk semua bisnis digital termasuk e-commerce dan aplikasi.",
  },
  {
    id: "top:timeline",
    title: "Cara Kerja TOP — Timeline 6 Tahap Penanganan",
    category: "Pengetahuan Produk TOP",
    agency: "PT TOP KONSULTAN INTERNASIONAL",
    tags: ["timeline", "tahap", "proses", "cara kerja", "nda", "penawaran"],
    content:
      "Setiap penanganan di TOP berjalan dalam 6 tahap: (1) Brief & NDA — kebutuhan dipahami, kerahasiaan dijamin; (2) Penawaran — lingkup dan biaya tetap tertulis, tanpa kejutan; (3) Perizinan & Dokumen — pengurusan oleh tim pakar; (4) Verifikasi Dokumen — pengecekan keabsahan sebelum diserahkan; (5) Penyerahan — dokumen asli diserahkan dengan kronologis; (6) Dukungan Pasca-Serah — konsultasi lanjutan. Klien memantau semuanya real-time di Portal Klien (#/portal) dengan nomor tiket TOP-XXXXXX dan email.",
  },
  {
    id: "top:portal",
    title: "Portal Klien TOP — Tiket, Dokumen & Kabar Email",
    category: "Pengetahuan Produk TOP",
    agency: "PT TOP KONSULTAN INTERNASIONAL",
    tags: ["portal", "tiket", "dokumen", "unggah", "notifikasi email", "kabar"],
    content:
      "Portal Klien (#/portal) menghasilkan tiket TOP-XXXXXX dari brief kontak dan dapat dimasuki kapan pun dengan nomor tiket + email tanpa kata sandi (sesi aman 7 hari). Fitur: timeline 6 tahap, unggah dokumen per kasus (maksimal 4 MB per berkas: PDF, gambar, Office, ZIP) dengan status verifikasi officer (pending/terverifikasi/ditolak beserta catatan), checklist dokumen otomatis tercentang saat berkas terverifikasi, kartu Kabar Email berisi riwayat notifikasi (tiket terbit, tahap berubah, dokumen, invoice) beserta status pengiriman, dan invoice online.",
  },
  {
    id: "top:pembayaran",
    title: "Pembayaran TOP — QRIS Resmi & Invoice Online",
    category: "Pengetahuan Produk TOP",
    agency: "PT TOP KONSULTAN INTERNASIONAL",
    tags: ["qris", "pembayaran", "nmid", "invoice", "bayar", "transfer"],
    content:
      "Pembayaran jasa TOP menggunakan QRIS resmi ber-NMID ID1026629416698 (halaman #/payment): satu kode terima semua aplikasi pembayaran bank & e-wallet Indonesia. QR hanya untuk transaksi usaha PT TOP KONSULTAN INTERNASIONAL — tidak perlu transfer ke rekening pribadi; konfirmasi pembayaran otomatis terisi via WhatsApp resmi +62 813-1651-6524. Invoice online (#/invoice) diterbitkan per kasus dengan nomor, nominal dalam mata uang kesepakatan, dan ekuivalen Rupiah; status lunas tercatat di portal klien.",
  },
  {
    id: "top:oracle",
    title: "Oracle Generasi 3 — Multi-Agen 46 Dewan + RAG",
    category: "Pengetahuan Produk TOP",
    agency: "PT TOP KONSULTAN INTERNASIONAL",
    tags: ["oracle", "46 dewan", "rag", "ai", "generasi 3", "vvip"],
    content:
      "Oracle adalah mesin konsultasi kecerdasan TOP: pertanyaan dijawab melalui 4 tahap — (1) RETRIEVE: dokumen regulasi & layanan paling relevan diambil dari korpus pengetahuan (BM25); (2) ROUTE: pertanyaan ditugaskan ke 3-4 dewan paling relevan dari 46 Dewan Pakar; (3) DELIBERATE: setiap dewan beranalisis dengan persona ketuanya dan ter-ground pada konteks RAG dengan sitasi [S#]; (4) SYNTHESIZE: Oracle Prime menyatukan seluruh analisis menjadi satu vonis final berstruktur (vonis, tindakan, dasar, penutup). Akses eksklusif Member VVIP via kode akses di #/oracle atau #/vvip.",
  },
  {
    id: "top:kalkulator",
    title: "Kalkulator Biaya Izin TOP",
    category: "Pengetahuan Produk TOP",
    agency: "PT TOP KONSULTAN INTERNASIONAL",
    tags: ["kalkulator", "biaya", "estimasi", "harga", "izin"],
    content:
      "Kalkulator Biaya Izin (#/kalkulator) menghitung estimasi biaya pengurusan perizinan berdasarkan jenis izin, badan usaha, dan kebutuhan tambahan. Hasilnya estimasi transparan untuk perencanaan anggaran — biaya final selalu ditegaskan tertulis dalam penawaran resmi (biaya tetap, tanpa kejutan) setelah brief. Kombinasi ideal: hitung dulu di kalkulator, kirim brief, terima penawaran resmi, dan pantau eksekusi di Portal Klien.",
  },
];

/* ============================== AGREGASI KORPUS ============================= */

const JASA_POPULAR_LIMIT = 48;

let cache: OracleDoc[] | null = null;

/** Korpus penuh (deterministik & di-cache per proses). */
export function oracleCorpus(): OracleDoc[] {
  if (cache) return cache;
  const docs = [
    ...CURATED,
    ...perizinanDocs(),
    ...jasaCategoryDocs(),
    ...jasaPopularDocs(JASA_POPULAR_LIMIT),
  ].filter((d) => d.content.trim().length > 0);
  cache = docs;
  return docs;
}

export function corpusStats(): { docs: number; words: number; curated: number } {
  const docs = oracleCorpus();
  const words = docs.reduce((n, d) => n + d.content.split(/\s+/).length, 0);
  return { docs: docs.length, words, curated: CURATED.length };
}
