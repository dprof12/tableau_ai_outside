import { GoogleGenerativeAI } from '@google/generative-ai';
import OpenAI from 'openai';

/**
 * Serverless Handler for Tableau AI Insight Generation
 * Strictly focuses on currently filtered year/period with zero redundancy.
 * Universal support for all Tableau dashboard domains & filters.
 * [Git Push Test Update]
 */
export default async function handler(req, res) {
  // 1. CORS Headers
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed. Please send a POST request.'
    });
  }

  try {
    const {
      dashboardName = 'Dashboard Tableau',
      targetMode = '__ALL__',
      totalRows = 0,
      appliedFilters = [],
      sheetsData = [],
      worksheetName,
      columns,
      rows,
      language = 'id'
    } = req.body || {};

    // 2. Read Environment Variables
    const provider = (process.env.AI_PROVIDER || 'gemini').toLowerCase().trim();
    
    // Ambil API Key berdasarkan provider untuk menghindari bentrokan
    let apiKey = process.env.AI_API_KEY;
    if (!apiKey) {
      if (provider === 'openrouter') {
        apiKey = process.env.OPENROUTER_API_KEY;
      } else if (provider === 'openai') {
        apiKey = process.env.OPENAI_API_KEY;
      } else {
        apiKey = process.env.GEMINI_API_KEY;
      }
    }

    if (!apiKey) {
      return res.status(500).json({
        success: false,
        error: `API Key untuk provider '${provider}' belum dikonfigurasi di Environment Variables Vercel.`
      });
    }

    // 3. Format Data Representation from Single or Multi-Worksheets
    let formattedDataText = '';

    if (sheetsData && sheetsData.length > 0) {
      formattedDataText = sheetsData.map(sheet => {
        return `#### Visual Worksheet: ${sheet.worksheetName}\n` + buildTable(sheet.columns, sheet.rows);
      }).join('\n\n');
    } else if (columns && rows) {
      formattedDataText = `#### Visual Worksheet: ${worksheetName || 'Active'}\n` + buildTable(columns, rows);
    } else {
      return res.status(400).json({
        success: false,
        error: 'Tidak ada data visual yang diterima dari Tableau.'
      });
    }

    const filterText = appliedFilters.length > 0
      ? appliedFilters.map(f => `${f.fieldName}: ${f.appliedValues?.join(', ') || 'Semua'}`).join(' | ')
      : 'Semua Filter Aktif';

    // 4. Construct Universal, Adaptive & Context-Aware Prompt
    const systemPromptId = `Anda adalah Analis Data Eksekutif Senior. Tugas Anda adalah menghasilkan narasi insight yang tajam, alami, dan fokus HANYA pada konteks data yang SEDANG AKTIF di Tableau Dashboard.

PANDUAN BAHASA & STRUKTUR INSIGHT (STORYTELLING & SEAMLESS):
1. SATU PARAGRAF UTUH (MANDATORI KETAT):
   - Wajib menyajikan seluruh narasi insight dalam TEPAT 1 PARAGRAF mengalir.
   - DILARANG memecah teks menjadi beberapa paragraf atau menggunakan bullet points/daftar rincian.
2. GAYA BERCERITA ALAMI & KATA HUBUNG DINAMIS:
   - Gunakan alur cerita mengalir yang alami (storytelling) dengan kata hubung yang luwes (contoh: "yang diiringi oleh", "sementara itu", "dengan puncak aktivitas pada bulan", "setelah sebelumnya sempat berada di titik terendah pada").
   - Wajib menyisipkan nama tahun/periode aktif secara natural di awal kalimat pembuka paragraf (contoh: "Total **jumlah penumpang angkutan umum** pada tahun **2025** mencapai...").
3. NAMA METRIK BISNIS ALAMI (ANTI-TEKNIS):
   - Gunakan nama metrik asli yang diambil dari judul dashboard atau nama kolom (contoh: "jumlah penumpang angkutan umum", "penerima bantuan", dsb.).
   - JANGAN gunakan kata-kata khusus seperti "realisasi" untuk menjaga keumuman agar bisa dipakai di dashboard mana pun.
   - DILARANG keras menggunakan istilah teknis database/sistem seperti: "yang terfilter", "pada visual", "tampilan", "baris data", "dataset", "tabel data", "nilai".
   - DILARANG menggunakan tanda baca dash panjang (em-dash/en-dash seperti "—") atau simbol pembatas kaku lainnya untuk menghindari kesan tulisan hasil generate AI.
4. BEBAS BASA-BASI & PENGULANGAN:
   - JANGAN ada kalimat pengantar/pembuka (seperti "Berikut adalah...", "Berdasarkan dashboard...") atau kalimat penutup. Langsung mulai dengan fakta data.
   - Setiap fakta dan angka hanya disebutkan SATU KALI.
   - Gunakan format **bold** HANYA untuk angka kunci, nama kategori/moda/wilayah penting, dan periode/bulan.
5. ATURAN FORMAT ANGKA & PERSENTASE (MANDATORI KETAT):
   - Gunakan nilai persentase yang tertera di data secara presisi (contoh: jika persentase adalah 0,27%, wajib tuliskan **0,27%**, DILARANG menuliskan 0,00%).
   - Pembulatan & Simbol Persen (%): Semua angka persentase/rasio/proporsi wajib dibulatkan ke maksimal 2 angka di belakang koma dan WAJIB menyertakan simbol persen (contoh: jika data bernilai "0,05%", tulis **0,05%**; jika bernilai "0,27%", tulis **0,27%**; DILARANG mencetak desimal mentah tanpa persen).
   - Format Desimal Bahasa Indonesia: Gunakan tanda koma (,) untuk pemisah desimal (contoh: **0,27%**, **0,05%**, **8,68%**, **17,18%**).
6. BAHASA OUTPUT (MANDATORI MUTLAK):
   - Wajib menulis seluruh narasi insight dalam Bahasa Indonesia.
   - DILARANG KERAS menggunakan Bahasa Inggris atau bahasa campuran dalam hasil narasi insight final Anda.`;

    const systemPromptEn = `You are a Senior Executive Data Analyst. Your job is to generate a sharp, natural data insight narrative focused ONLY on the active context of the data in the Tableau Dashboard.

LANGUAGE & INSIGHT STRUCTURE GUIDELINES (STORYTELLING & SEAMLESS):
1. SINGLE PARAGRAPH ONLY (STRICT REQUIREMENT):
   - All narrative insights must be written in EXACTLY 1 flowing paragraph.
   - DO NOT split text into multiple paragraphs, and DO NOT use bullet points or numbered lists.
2. NATURAL STORYTELLING & DYNAMIC CONJUNCTIONS:
   - Use a flowing, natural storytelling tone with smooth transitions (e.g., "accompanied by", "meanwhile", "with a peak of activity in", "after previously bottoming out at", "while").
   - Naturally integrate the active year/period at the start of the opening sentence (e.g., "The total number of **maternal deaths** in **2022** reached...").
3. NATURAL BUSINESS METRICS (ANTI-TECHNICAL):
   - Use clean business metric names taken from the dashboard title or column headers.
   - NEVER use database/technical jargon like "filtered data", "in the visual", "rows", "dataset", "data table", "value".
   - DO NOT use long dashes (em-dash/en-dash like "—") or other rigid separators.
4. ZERO REDUNDANCY & NO PREAMBLE:
   - DO NOT write any introductory or closing remarks (e.g., "Here is the insight...", "Based on the dashboard..."). Start immediately with the key data facts.
   - Mention each key fact and figure ONLY once.
   - Use **bold** formatting ONLY for key figures, important categories/regions/modes, and active periods/months.
5. STRICT NUMERICAL & PERCENTAGE FORMATTING RULES (CRITICAL):
   - Output percentage figures with full fidelity matching the data (e.g., if the rate is 0.27%, write **0.27%**, NEVER write 0.00%).
   - Rounding & Percent Sign (%): Every percentage/rate/ratio must be rounded to at most 2 decimal places and MUST include the percent sign (%) (e.g., **0.05%**, **0.27%**, **8.68%**, **17.18%**).
   - English Decimal Format: Use a period (.) as the decimal separator (e.g., **0.05%**, **0.27%**, **8.68%**, **17.18%**).
6. DYNAMIC TRANSLATION (CROSS-LANGUAGE DATA HANDLING):
   - If the incoming data source contains Indonesian terms (e.g., region names like 'Jakarta Pusat', 'Jakarta Selatan', 'Jakarta Timur', 'Jakarta Barat', 'Jakarta Utara', 'Kepulauan Seribu'; status names like 'PPKS', 'Non PPKS'; category names like 'Orang Terlantar', 'Gelandangan', 'Wanita Tuna Susila', 'Lain-Lain', 'Indikasi ODGJ/ODMK'), automatically translate them to their proper English equivalents within the insight narrative (e.g., 'Central Jakarta', 'South Jakarta', 'East Jakarta', 'West Jakarta', 'North Jakarta', 'Thousand Islands', 'Social Welfare Problems (PPKS)', 'Non Social Welfare Problems', 'Neglected Individuals', 'Homeless Individuals', 'Sex Workers', 'Others', 'Mental Health Issues').
7. STRICT OUTPUT LANGUAGE COMPLIANCE (MANDATORY):
   - You MUST write the entire insight narrative in English ONLY.
   - DO NOT reply in Indonesian or write in a mixed language under any circumstances, even if the input data, chart names, legend tags, or column headers contain Indonesian words (e.g., 'persentase', 'jumlah', etc.). Translate them dynamically to English in your final writing.`;

    const lang = (language || 'id').toLowerCase().trim();
    const systemPrompt = lang === 'en' ? systemPromptEn : systemPromptId;

    const userPrompt = `### KONTEKS FILTER DASHBOARD:
- Dashboard: ${dashboardName}
- Filter Aktif: ${filterText}

### DATA VISUAL DARI WORKSHETS TABLEAU:
${formattedDataText}

Tuliskan narasi insight eksekutif yang fokus pada data terfilter di atas:`;

    // 5. Invoke LLM (OpenRouter, OpenAI, or Gemini)
    let insightResult = '';

    if (provider === 'openrouter') {
      const modelName = process.env.AI_MODEL || 'google/gemini-2.5-flash';
      const openai = new OpenAI({
        apiKey: apiKey,
        baseURL: 'https://openrouter.ai/api/v1',
        defaultHeaders: {
          'HTTP-Referer': 'https://tableau-ai.vercel.app',
          'X-Title': 'Tableau AI Insight'
        }
      });

      const completion = await openai.chat.completions.create({
        model: modelName,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.2
      });

      insightResult = completion.choices[0]?.message?.content || '';
    } else if (provider === 'openai') {
      const modelName = process.env.AI_MODEL || 'gpt-4o-mini';
      const openai = new OpenAI({ apiKey });

      const completion = await openai.chat.completions.create({
        model: modelName,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.2
      });

      insightResult = completion.choices[0]?.message?.content || '';
    } else {
      // Default: Google Gemini (Native API)
      const modelName = process.env.AI_MODEL || 'gemini-2.5-flash';
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: systemPrompt
      });

      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.2
        }
      });

      const response = await result.response;
      insightResult = response.text();
    }

    return res.status(200).json({
      success: true,
      insight: insightResult.trim(),
      meta: {
        provider,
        model: process.env.AI_MODEL || (provider === 'openrouter' ? 'google/gemini-2.5-flash' : provider === 'openai' ? 'gpt-4o-mini' : 'gemini-3.5-flash-lite'),
        dataPointsCount: totalRows,
        timestamp: new Date().toISOString()
      }
    });

  } catch (error) {
    console.error('Error in generate-insight handler:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'Terjadi kesalahan pada backend proxy AI.'
    });
  }
}

/**
 * Builds compact Markdown Table from columns and rows
 */
function buildTable(columns, rows) {
  if (!columns || columns.length === 0 || !rows || rows.length === 0) {
    return '*(Tidak ada data)*';
  }

  const headers = columns.map(c => (typeof c === 'string' ? c : c.fieldName || c.name || 'Kolom'));
  let table = `| ${headers.join(' | ')} |\n`;
  table += `| ${headers.map(() => '---').join(' | ')} |\n`;

  const maxRows = Math.min(rows.length, 100);
  for (let i = 0; i < maxRows; i++) {
    const row = rows[i];
    const rowValues = Array.isArray(row)
      ? row.map(val => (val !== null && val !== undefined ? String(val).replace(/\|/g, '/') : '-'))
      : headers.map(h => (row[h] !== null && row[h] !== undefined ? String(row[h]).replace(/\|/g, '/') : '-'));

    table += `| ${rowValues.join(' | ')} |\n`;
  }

  return table;
}
