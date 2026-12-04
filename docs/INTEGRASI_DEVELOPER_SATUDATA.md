# Panduan Integrasi Frontend: Tableau AI Outside (Vue 3 — Satu Data Jakarta)

Dokumen ini ditujukan untuk **Frontend Developer Satu Data Jakarta** (Vue 3 SPA) guna memindahkan tampilan **AI Insight** dari dalam dashboard Tableau ke halaman web utama (di luar iframe Tableau).

---

## 1. Ringkasan Perubahan

Sebelumnya, halaman `/visualisasi/detail` menanamkan Tableau menggunakan `<iframe :src="...">` biasa dan AI Insight berjalan sebagai `.trex` extension di dalam workbook Tableau.

Dengan pendekatan **Tableau AI Outside**:
1. `<iframe :src="...">` diganti dengan Web Component resmi `<tableau-viz>` (**Tableau Embedding API v3**).
2. Widget JS `embed-insight.js` (di-host di Vercel) mendengarkan event `firstinteractive`, `filterchanged`, `markselectionchanged`, dan `parameterchanged` pada `<tableau-viz>`, mengambil data ringkasan aktif, lalu merender narasi insight ke elemen HTML di halaman utama.
3. **Manfaat utama:**
   - Tim data tidak perlu memasang/update `.trex` di setiap workbook Tableau.
   - Teks insight langsung berada di DOM utama halaman (mudah di-styling, responsif, dan bisa di-scrape/di-index oleh bot maupun RAG/chatbot).
   - Update prompt, model AI, atau tampilan insight cukup dilakukan 1x di Vercel tanpa deploy ulang web Satu Data.

---

## 2. Format URL Tableau (Tidak Perlu Migrasi Database)

Link Tableau yang sudah tersimpan di database/CMS Satu Data **tidak perlu diubah**. Fungsi helper `TableauAIOutside.cleanTableauUrl(rawUrl)` otomatis membersihkan parameter legacy:

| Input URL (dari Database/CMS) | Output `cleanTableauUrl()` |
|---|---|
| `https://analytic.jakarta.go.id/views/DashboardPerhubungan/12_1_1_1?%3Aembed=y&%3AshowVizHome=no&%3Atoolbar=no&language=id#2` | `https://analytic.jakarta.go.id/views/DashboardPerhubungan/12_1_1_1?language=id` |
| `https://analytic.jakarta.go.id/#/views/DashboardPerhubungan/12_1_1_1?:iid=1` | `https://analytic.jakarta.go.id/views/DashboardPerhubungan/12_1_1_1` |

Parameter `:embed`, `:showVizHome`, `:toolbar`, `:iid`, segmen `/#/`, serta hash `#2` otomatis dibersihkan, sedangkan parameter `language=id` / `language=en` tetap dipertahankan.

---

## 3. Script yang Perlu Di-load

Tambahkan 2 script berikut di `index.html` (atau load dinamis di komponen detail visualisasi):

```html
<!-- 1. Tableau Embedding API v3 resmi dari Tableau Server Pemprov DKI -->
<script type="module" src="https://analytic.jakarta.go.id/javascripts/api/tableau.embedding.3.latest.min.js"></script>

<!-- 2. (Opsional) Marked.js untuk parsing Markdown -->
<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>

<!-- 3. Widget Tableau AI Outside (ganti <DOMAIN_VERCEL> sesuai domain deploy) -->
<script src="https://<DOMAIN_VERCEL>/js/embed-insight.js"></script>
```

---

## 4. Konfigurasi Vue 3 (Custom Element)

Agar Vue 3 tidak mengeluarkan warning `Failed to resolve component: tableau-viz`, daftarkan `tableau-viz` sebagai custom element di konfigurasi bundler (Vite / Vue CLI):

**Vite (`vite.config.js`):**
```js
vue({
  template: {
    compilerOptions: {
      isCustomElement: (tag) => tag === 'tableau-viz'
    }
  }
})
```

**Vue CLI / Webpack (`vue.config.js`):**
```js
chainWebpack: (config) => {
  config.module
    .rule('vue')
    .use('vue-loader')
    .tap((options) => ({
      ...options,
      compilerOptions: {
        isCustomElement: (tag) => tag === 'tableau-viz'
      }
    }));
}
```

---

## 5. Contoh Implementasi di Komponen Vue 3 (`/visualisasi/detail`)

Karena perpindahan antar judul dashboard di sidebar Satu Data bersifat **SPA** (mengubah query param `title` dan `url` tanpa full page reload), gunakan `:key="cleanUrl"` pada `<tableau-viz>` dan panggil `detach()` sebelum attach ulang:

```vue
<template>
  <div class="card">
    <div class="card-body position-relative">
      <div class="col-12 iframe-content">
        <tableau-viz
          v-if="cleanUrl"
          ref="vizRef"
          :key="cleanUrl"
          :src="cleanUrl"
          toolbar="hidden"
          hide-tabs
          style="width: 100%; height: 100%; display: block;"
        />
      </div>
    </div>
  </div>

  <!-- Container AI Insight di luar Tableau -->
  <div class="card mt-3">
    <div class="card-body">
      <h5 class="fw-bold mb-2">Insight</h5>
      <div ref="insightBoxRef"></div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps({
  tableauUrl: { type: String, required: true },
  dashboardTitle: { type: String, default: '' },
  language: { type: String, default: 'id' } // 'id' atau 'en'
});

const vizRef = ref(null);
const insightBoxRef = ref(null);
let insightController = null;

const cleanUrl = computed(() => {
  if (!window.TableauAIOutside) return props.tableauUrl;
  return window.TableauAIOutside.cleanTableauUrl(props.tableauUrl);
});

async function mountInsightWidget() {
  if (insightController) {
    insightController.detach();
    insightController = null;
  }
  await nextTick();
  if (!vizRef.value || !insightBoxRef.value || !window.TableauAIOutside) return;

  insightController = window.TableauAIOutside.attach({
    vizElement: vizRef.value,
    containerElement: insightBoxRef.value,
    apiUrl: 'https://<DOMAIN_VERCEL>/api/generate-insight',
    language: props.language,
    dashboardTitle: props.dashboardTitle
  });
}

// Re-attach setiap berpindah dashboard di sidebar
watch(cleanUrl, () => {
  mountInsightWidget();
}, { immediate: true });

// Regenerate jika toggle bahasa ID/EN berubah
watch(() => props.language, (newLang) => {
  if (insightController) {
    insightController.refresh(newLang);
  }
});

onBeforeUnmount(() => {
  if (insightController) {
    insightController.detach();
    insightController = null;
  }
});
</script>
```

---

## 6. Class CSS yang Dirender Widget

`embed-insight.js` merender class berikut ke dalam `containerElement` (bisa di-override langsung di CSS Satu Data atau import `https://<DOMAIN_VERCEL>/css/style.css`):

- `.insight-view-text` — Pembungkus teks HTML/Markdown hasil insight.
- `.loading-state`, `.shimmer-line`, `.loading-subtle-hint`, `.spinner-dot` — Skeleton shimmer saat loading / filter berubah.
- `.error-view-inline`, `.error-inline-msg` — Pesan fallback jika layanan AI sedang sibuk.

---

## 7. Checklist Sebelum Naik ke Produksi

1. **Kunci CORS di Vercel (`tableau-ai-outside`):** Ubah `Access-Control-Allow-Origin` dari `*` menjadi whitelist `https://satudata.jakarta.go.id` pada `vercel.json` dan `api/generate-insight.js` agar endpoint AI tidak dipakai pihak luar.
2. **Permission Tableau Server:** Pastikan *Download Summary Data* aktif untuk Guest/Public pada workbook publik (sudah terverifikasi aktif pada `DashboardPerhubungan/12_1_1_1` dan `12_1_1_4`), sedangkan *Download Full Data* tetap dimatikan.
3. **Opsional (Tableau Server Allowlist):** Aktifkan `frame-ancestors` CSP di Tableau Server agar dashboard publik hanya bisa di-embed oleh domain resmi Pemprov DKI.
