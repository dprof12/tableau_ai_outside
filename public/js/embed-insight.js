/**
 * Tableau AI Outside - Reusable Embedding API v3 Insight Widget
 * Extracts active summary data & filters from <tableau-viz> outside Tableau
 * and renders AI insight directly into the host page DOM.
 */
(function (global) {
  'use strict';

  const DEFAULT_DEBOUNCE_MS = 500;
  const STRIP_PARAM_KEYS = new Set([':embed', ':showvizhome', ':toolbar', ':iid']);

  /**
   * Normalize a Tableau Server / Public URL for <tableau-viz src="...">
   * Converts "/#/views/..." -> "/views/..." and strips :embed, :showVizHome, :toolbar, :iid.
   */
  function cleanTableauUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim().replace('/#/', '/');
    try {
      const parsed = new URL(trimmed);
      const keptParams = [];
      parsed.searchParams.forEach((value, key) => {
        if (!STRIP_PARAM_KEYS.has(key.toLowerCase())) {
          keptParams.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
        }
      });
      const query = keptParams.length > 0 ? `?${keptParams.join('&')}` : '';
      return `${parsed.origin}${parsed.pathname}${query}`;
    } catch (_) {
      return trimmed;
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Resilient fetch with silent auto-retry on 502/503/504 or network glitches.
   */
  async function fetchWithRetry(url, options, onRetry, maxRetries = 2, delayMs = 1500) {
    let attempt = 0;
    while (attempt <= maxRetries) {
      try {
        const response = await fetch(url, options);

        if (!response.ok && [502, 503, 504].includes(response.status) && attempt < maxRetries) {
          throw new Error(`Transient server error: ${response.status}`);
        }

        const contentType = response.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error(`API returned HTTP ${response.status} (non-JSON)`);
        }

        const result = await response.json();
        if (!response.ok || !result.success) {
          throw new Error(result.error || `Server error: ${response.status}`);
        }
        return { result, status: response.status };
      } catch (err) {
        if (err.name === 'AbortError' || (options.signal && options.signal.aborted)) {
          throw err;
        }
        attempt++;
        if (attempt > maxRetries) {
          throw err;
        }
        if (typeof onRetry === 'function') {
          onRetry(attempt, maxRetries);
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  /**
   * Attach Tableau AI Insight to a <tableau-viz> element and an outside DOM container.
   */
  function attach(options) {
    const {
      vizElement,
      containerElement,
      apiUrl = '/api/generate-insight',
      language = 'id',
      dashboardTitle = '',
      debounceMs = DEFAULT_DEBOUNCE_MS,
      onDebug = null
    } = options || {};

    if (!vizElement || !containerElement) {
      throw new Error('TableauAIOutside.attach requires vizElement and containerElement.');
    }

    let currentLang = (language || 'id').toLowerCase().trim() === 'en' ? 'en' : 'id';
    let debounceTimer = null;
    let activeAbortController = null;
    let isDetached = false;

    const debugState = {
      sdkLoaded: Boolean(global.customElements && global.customElements.get('tableau-viz')),
      firstInteractiveFired: false,
      lastEvent: null,
      dashboardName: dashboardTitle || '',
      worksheets: [],
      totalRows: 0,
      appliedFilters: [],
      extractErrors: [],
      lastPayload: null,
      lastApiStatus: null,
      updatedAt: null
    };

    function publishDebug(patch) {
      Object.assign(debugState, patch, {
        sdkLoaded: Boolean(global.customElements && global.customElements.get('tableau-viz')),
        updatedAt: new Date().toISOString()
      });
      global.__tableauAIOutsideDebug = { ...debugState };
      if (typeof onDebug === 'function') {
        try {
          onDebug({ ...debugState });
        } catch (e) {
          console.warn('[TableauAIOutside] onDebug callback error:', e);
        }
      }
    }

    function renderLoading(customMessage) {
      const isEn = currentLang === 'en';
      const hint = customMessage || (isEn ? 'Generating data insight...' : 'Menyusun insight data...');
      containerElement.innerHTML = `
        <div class="loading-state" aria-busy="true">
          <div class="shimmer-line line-title"></div>
          <div class="shimmer-line line-full"></div>
          <div class="shimmer-line line-three-quarters"></div>
          <div class="loading-subtle-hint">
            <span class="spinner-dot"></span>
            <span>${escapeHtml(hint)}</span>
          </div>
        </div>
      `;
    }

    function renderMarkdown(markdownText) {
      let html = '';
      if (typeof global.marked !== 'undefined' && typeof global.marked.parse === 'function') {
        try {
          html = global.marked.parse(markdownText);
        } catch (_) {
          html = '';
        }
      }
      if (!html) {
        html = escapeHtml(markdownText)
          .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
          .replace(/\*(.*?)\*/g, '<em>$1</em>')
          .replace(/\n\n/g, '</p><p>')
          .replace(/\n/g, '<br>');
        html = `<p>${html}</p>`;
      }
      containerElement.innerHTML = `<div class="insight-view-text">${html}</div>`;
    }

    function renderError(message) {
      containerElement.innerHTML = `
        <div class="error-view-inline">
          <p class="error-inline-msg">${escapeHtml(message)}</p>
        </div>
      `;
    }

    function normalizeCellValue(cell, colName, lang) {
      let val =
        cell && cell.formattedValue !== undefined && cell.formattedValue !== null && cell.formattedValue !== ''
          ? cell.formattedValue
          : cell
            ? cell.value
            : '';

      if (
        typeof val === 'number' ||
        (typeof val === 'string' && /^-?\d+([.,]\d+)?$/.test(val.trim()))
      ) {
        const num = typeof val === 'number' ? val : parseFloat(val.replace(',', '.'));
        const lowerCol = (colName || '').toLowerCase();
        if (
          (lowerCol.includes('persen') ||
            lowerCol.includes('percent') ||
            lowerCol.includes('rate') ||
            lowerCol.includes('rasio') ||
            lowerCol.includes('ratio')) &&
          !String(val).includes('%')
        ) {
          const isEn = lang === 'en';
          const percentValue = Math.abs(num) <= 1.0 ? num * 100 : num;
          const formattedPercent = percentValue.toFixed(2);
          val = isEn ? `${formattedPercent}%` : `${formattedPercent.replace('.', ',')}%`;
        }
      }
      return val;
    }

    async function extractAndGenerate(triggerEvent) {
      if (isDetached) return;

      if (activeAbortController) {
        activeAbortController.abort();
      }
      activeAbortController = new AbortController();
      const signal = activeAbortController.signal;

      renderLoading();

      const extractErrors = [];
      const worksheetsSummary = [];
      const combinedSheetsData = [];
      const allAppliedFilters = [];
      let totalDataRows = 0;
      let resolvedDashboardName = dashboardTitle || 'Dashboard Tableau';

      try {
        const workbook = vizElement.workbook;
        const activeSheet = workbook && workbook.activeSheet;
        if (!activeSheet) {
          throw new Error('Tableau activeSheet belum tersedia.');
        }

        if (!dashboardTitle && activeSheet.name) {
          resolvedDashboardName = activeSheet.name;
        }

        const worksheets =
          Array.isArray(activeSheet.worksheets) && activeSheet.worksheets.length > 0
            ? activeSheet.worksheets
            : [activeSheet];

        for (const ws of worksheets) {
          try {
            const summaryData = await ws.getSummaryDataAsync({ maxRows: 100 });
            const columns = (summaryData.columns || []).map((c) => c.fieldName);
            const rows = (summaryData.data || []).map((r) =>
              r.map((cell, colIdx) => normalizeCellValue(cell, columns[colIdx], currentLang))
            );

            totalDataRows += rows.length;

            let wsFilters = [];
            try {
              wsFilters = await ws.getFiltersAsync();
              (wsFilters || []).forEach((f) => {
                if (f.appliedValues && f.appliedValues.length > 0) {
                  allAppliedFilters.push({
                    worksheet: ws.name,
                    fieldName: f.fieldName,
                    appliedValues: f.appliedValues.map((v) => v.formattedValue || v.value)
                  });
                }
              });
            } catch (filterErr) {
              extractErrors.push({
                worksheet: ws.name,
                stage: 'getFiltersAsync',
                message: filterErr.message || String(filterErr)
              });
            }

            worksheetsSummary.push({
              name: ws.name,
              rowCount: rows.length,
              columns,
              sampleRow: rows[0] || null
            });

            combinedSheetsData.push({
              worksheetName: ws.name,
              columns,
              rows
            });
          } catch (wsErr) {
            extractErrors.push({
              worksheet: ws.name,
              stage: 'getSummaryDataAsync',
              message: wsErr.message || String(wsErr)
            });
          }
        }

        const payload = {
          dashboardName: resolvedDashboardName,
          targetMode: '__ALL__',
          totalRows: totalDataRows,
          appliedFilters: allAppliedFilters,
          sheetsData: combinedSheetsData,
          language: currentLang
        };

        publishDebug({
          lastEvent: triggerEvent,
          dashboardName: resolvedDashboardName,
          worksheets: worksheetsSummary,
          totalRows: totalDataRows,
          appliedFilters: allAppliedFilters,
          extractErrors,
          lastPayload: payload,
          lastApiStatus: 'pending'
        });

        if (totalDataRows === 0 && extractErrors.length > 0) {
          throw new Error(extractErrors[0].message);
        }

        const { result, status } = await fetchWithRetry(
          apiUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal
          },
          () => {
            const isEn = currentLang === 'en';
            renderLoading(
              isEn ? 'Reconnecting insight service...' : 'Koneksi terputus sesaat, mencoba menghubungkan ulang...'
            );
          },
          2,
          1500
        );

        if (isDetached) return;
        publishDebug({ lastApiStatus: `OK (${status})` });
        renderMarkdown(result.insight);
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        if (isDetached) return;

        publishDebug({ lastApiStatus: `ERROR: ${err.message || err}` });

        const isEn = currentLang === 'en';
        let friendlyMsg = err.message || '';
        if (
          !friendlyMsg ||
          friendlyMsg.includes('Failed to fetch') ||
          friendlyMsg.includes('NetworkError') ||
          friendlyMsg.includes('Load failed') ||
          friendlyMsg.includes('non-JSON')
        ) {
          friendlyMsg = isEn
            ? `Insight API (${apiUrl}) is unreachable in this preview. Data extraction succeeded (${totalDataRows} rows across ${worksheetsSummary.length} worksheets).`
            : `Endpoint AI (${apiUrl}) belum aktif di preview ini. Ekstraksi data Tableau berhasil (${totalDataRows} baris dari ${worksheetsSummary.length} worksheet).`;
        }
        renderError(friendlyMsg);
      }
    }

    function scheduleExtraction(triggerEvent) {
      if (isDetached) return;
      clearTimeout(debounceTimer);
      const isEn = currentLang === 'en';
      renderLoading(isEn ? 'Filters updated...' : 'Filter diperbarui...');
      debounceTimer = setTimeout(() => {
        extractAndGenerate(triggerEvent);
      }, debounceMs);
    }

    function onFirstInteractive() {
      publishDebug({ firstInteractiveFired: true, lastEvent: 'firstinteractive' });
      extractAndGenerate('firstinteractive');
    }

    function onFilterChanged() {
      publishDebug({ lastEvent: 'filterchanged' });
      scheduleExtraction('filterchanged');
    }

    function onMarkSelectionChanged() {
      publishDebug({ lastEvent: 'markselectionchanged' });
      scheduleExtraction('markselectionchanged');
    }

    function onParameterChanged() {
      publishDebug({ lastEvent: 'parameterchanged' });
      scheduleExtraction('parameterchanged');
    }

    vizElement.addEventListener('firstinteractive', onFirstInteractive);
    vizElement.addEventListener('filterchanged', onFilterChanged);
    vizElement.addEventListener('markselectionchanged', onMarkSelectionChanged);
    vizElement.addEventListener('parameterchanged', onParameterChanged);

    publishDebug({ lastEvent: 'attached' });
    renderLoading(currentLang === 'en' ? 'Waiting for Tableau dashboard...' : 'Menunggu dashboard Tableau siap...');

    return {
      refresh(nextLanguage) {
        if (nextLanguage) {
          currentLang = nextLanguage.toLowerCase().trim() === 'en' ? 'en' : 'id';
        }
        extractAndGenerate('manual-refresh');
      },
      detach() {
        isDetached = true;
        clearTimeout(debounceTimer);
        if (activeAbortController) {
          activeAbortController.abort();
        }
        vizElement.removeEventListener('firstinteractive', onFirstInteractive);
        vizElement.removeEventListener('filterchanged', onFilterChanged);
        vizElement.removeEventListener('markselectionchanged', onMarkSelectionChanged);
        vizElement.removeEventListener('parameterchanged', onParameterChanged);
      }
    };
  }

  global.TableauAIOutside = {
    attach,
    cleanTableauUrl
  };
})(window);
