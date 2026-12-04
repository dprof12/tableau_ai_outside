# Tableau AI Outside

Versi terpisah dari `tableau-ai` yang merender **AI Insight di luar iframe Tableau** menggunakan **Tableau Embedding API v3 (`<tableau-viz>`)**, sehingga:
- Tidak perlu memasang atau mengupdate `.trex` extension di tiap workbook Tableau.
- Insight otomatis menyesuaikan saat dashboard dimuat (`firstinteractive`) maupun setelah filter/mark/parameter berubah (`filterchanged`, `markselectionchanged`, `parameterchanged`).
- Teks insight langsung berada di DOM halaman host sehingga mudah di-styling dan di-scrape.

## Deploy ke Vercel

1. Push repo ini ke GitHub dan import project baru di Vercel.
2. Set Environment Variables di Vercel:
   - `AI_PROVIDER`: `gemini` (default), `openai`, atau `openrouter`
   - `AI_API_KEY`: API key sesuai provider
   - `AI_MODEL`: opsional (misal `gemini-2.5-flash` atau `gpt-4o-mini`)
3. Halaman preview tersedia di `/` dan endpoint AI di `/api/generate-insight`.

## Integrasi di Vue 3 (Satu Data Jakarta)

1. Load Tableau Embedding API v3 & widget script dari Vercel:
   ```html
   <script type="module" src="https://analytic.jakarta.go.id/javascripts/api/tableau.embedding.3.latest.min.js"></script>
   <script src="https://<domain-vercel-anda>/js/embed-insight.js"></script>
   ```
2. Render `<tableau-viz :key="cleanUrl" :src="cleanUrl" toolbar="hidden" hide-tabs>` dan `<div ref="insightBox"></div>`, lalu panggil `TableauAIOutside.attach({ vizElement, containerElement, apiUrl: 'https://<domain-vercel-anda>/api/generate-insight', language })`.
   Gunakan `controller.detach()` sebelum unmount/ganti dashboard agar listener dan request lama dibersihkan.
