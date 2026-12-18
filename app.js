import {
  db,
  addTrade,
  bulkAddTrades,
  importTradesWithDedup,
  updateTrade,
  deleteTrade,
  getTradesByMonth,
  getAvailableMonths,
  getTradeById,
  buildFingerprint,
  hasFingerprint
} from './db.js';
import {
  recognizeScreenshotsBatch,
  getStoredApiKey
} from './ocr.js';
import {
  buildExportFile,
  triggerBlobDownload,
  formatLocalTimestamp
} from './export.js';
import {
  getSyncConfig,
  pingDriveConnection,
  uploadFileToDrive
} from './sync.js';

const SETTINGS_KEYS = {
  gemini_api_key: 'gemini_api_key',
  gas_webapp_url: 'gas_webapp_url',
  sync_secret: 'sync_secret',
  drive_folder_name: 'drive_folder_name',
  default_export_format: 'default_export_format',
  auto_upload_drive: 'auto_upload_drive'
};

const SETTINGS_DEFAULTS = {
  gemini_api_key: '',
  gas_webapp_url: '',
  sync_secret: '',
  drive_folder_name: 'StockTradeLogs',
  default_export_format: 'xlsx',
  auto_upload_drive: false
};

const TAB_TITLES = {
  import: '辨識匯入',
  records: '月度紀錄',
  settings: '設定'
};

const state = {
  activeTab: 'import',
  selectedMonth: 'ALL',
  exportFormat: 'xlsx',
  editingTradeId: null,
  toastTimer: null,
  selectedFiles: [],
  isRecognizing: false,
  isSubmittingTrade: false,
  isDeletingTrade: false,
  ocrAbortController: null,
  reviewItems: []
};

// DOM Elements
const els = {
  headerSubtitle: document.getElementById('headerSubtitle'),
  networkBadge: document.getElementById('networkBadge'),
  navItems: document.querySelectorAll('.nav-item'),
  tabPanels: {
    import: document.getElementById('tab-import'),
    records: document.getElementById('tab-records'),
    settings: document.getElementById('tab-settings')
  },
  // Home & OCR (M2)
  screenshotInput: document.getElementById('screenshotInput'),
  imagePreviewList: document.getElementById('imagePreviewList'),
  ocrProgress: document.getElementById('ocrProgress'),
  ocrProgressText: document.getElementById('ocrProgressText'),
  ocrProgressPct: document.getElementById('ocrProgressPct'),
  ocrProgressFill: document.getElementById('ocrProgressFill'),
  ocrAlert: document.getElementById('ocrAlert'),
  ocrAlertMessage: document.getElementById('ocrAlertMessage'),
  btnGoToSettingsFromOcr: document.getElementById('btnGoToSettingsFromOcr'),
  btnClearImages: document.getElementById('btnClearImages'),
  btnStartOcr: document.getElementById('btnStartOcr'),
  reviewSection: document.getElementById('reviewSection'),
  reviewSummaryText: document.getElementById('reviewSummaryText'),
  reviewList: document.getElementById('reviewList'),
  btnClearReview: document.getElementById('btnClearReview'),
  btnAddReviewRow: document.getElementById('btnAddReviewRow'),
  btnBatchSave: document.getElementById('btnBatchSave'),
  btnOpenAddModal: document.getElementById('btnOpenAddModal'),
  btnGoToRecords: document.getElementById('btnGoToRecords'),
  homeTotalCount: document.getElementById('homeTotalCount'),
  homeTotalPnl: document.getElementById('homeTotalPnl'),
  // Records
  monthFilter: document.getElementById('monthFilter'),
  summaryCount: document.getElementById('summaryCount'),
  summaryPnl: document.getElementById('summaryPnl'),
  btnFormatXlsx: document.getElementById('btnFormatXlsx'),
  btnFormatCsv: document.getElementById('btnFormatCsv'),
  btnDownloadExport: document.getElementById('btnDownloadExport'),
  btnUploadDrive: document.getElementById('btnUploadDrive'),
  recordsSyncAlert: document.getElementById('recordsSyncAlert'),
  recordsSyncAlertMsg: document.getElementById('recordsSyncAlertMsg'),
  btnGoToSettingsFromRecords: document.getElementById('btnGoToSettingsFromRecords'),
  btnRecordsQuickAdd: document.getElementById('btnRecordsQuickAdd'),
  tradeList: document.getElementById('tradeList'),
  emptyState: document.getElementById('emptyState'),
  // Settings
  settingsForm: document.getElementById('settingsForm'),
  settingGeminiKey: document.getElementById('settingGeminiKey'),
  btnToggleApiKey: document.getElementById('btnToggleApiKey'),
  settingGasUrl: document.getElementById('settingGasUrl'),
  settingSyncSecret: document.getElementById('settingSyncSecret'),
  btnToggleSyncSecret: document.getElementById('btnToggleSyncSecret'),
  settingDriveFolder: document.getElementById('settingDriveFolder'),
  settingAutoUpload: document.getElementById('settingAutoUpload'),
  btnTestDriveConnection: document.getElementById('btnTestDriveConnection'),
  driveTestStatus: document.getElementById('driveTestStatus'),
  btnExportJson: document.getElementById('btnExportJson'),
  importJsonInput: document.getElementById('importJsonInput'),
  btnOpenClearModal: document.getElementById('btnOpenClearModal'),
  // Clear Data Modal
  clearDataModal: document.getElementById('clearDataModal'),
  clearConfirmInput: document.getElementById('clearConfirmInput'),
  btnCancelClearAll: document.getElementById('btnCancelClearAll'),
  btnConfirmClearAll: document.getElementById('btnConfirmClearAll'),
  // Trade Modal
  tradeModal: document.getElementById('tradeModal'),
  tradeModalTitle: document.getElementById('tradeModalTitle'),
  btnCloseTradeModal: document.getElementById('btnCloseTradeModal'),
  tradeForm: document.getElementById('tradeForm'),
  tradeId: document.getElementById('tradeId'),
  tradeCode: document.getElementById('tradeCode'),
  tradeName: document.getElementById('tradeName'),
  tradeDate: document.getElementById('tradeDate'),
  tradeVolume: document.getElementById('tradeVolume'),
  tradePnl: document.getElementById('tradePnl'),
  tradeRoi: document.getElementById('tradeRoi'),
  tradeFormError: document.getElementById('tradeFormError'),
  btnDeleteTrade: document.getElementById('btnDeleteTrade'),
  btnSubmitTrade: document.getElementById('btnSubmitTrade'),
  // Confirm Modal
  confirmModal: document.getElementById('confirmModal'),
  confirmModalDesc: document.getElementById('confirmModalDesc'),
  btnCancelDelete: document.getElementById('btnCancelDelete'),
  btnConfirmDelete: document.getElementById('btnConfirmDelete'),
  // Toast
  toast: document.getElementById('toast')
};

/* ---------- Formatting Utilities ---------- */

function getTodayLocalISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatPnl(value) {
  const num = Math.round(Number(value) || 0);
  if (num > 0) return `+${num.toLocaleString('en-US')}`;
  if (num < 0) return `-${Math.abs(num).toLocaleString('en-US')}`;
  return '0';
}

function formatRoi(value) {
  const num = Number(value) || 0;
  const fixed = Math.abs(num).toFixed(2);
  if (num > 0) return `+${fixed}%`;
  if (num < 0) return `-${fixed}%`;
  return '0.00%';
}

function formatVolume(value) {
  const num = Math.round(Number(value) || 0);
  return `${num.toLocaleString('en-US')} 股`;
}

function getPnlClass(value) {
  const num = Number(value) || 0;
  if (num > 0) return 'pnl-up';
  if (num < 0) return 'pnl-down';
  return 'pnl-zero';
}

function getRoiClass(value) {
  const num = Number(value) || 0;
  if (num > 0) return 'roi-up';
  if (num < 0) return 'roi-down';
  return 'roi-zero';
}

function showToast(message, { linkUrl = '', linkText = '', durationMs = 2600 } = {}) {
  if (state.toastTimer) {
    clearTimeout(state.toastTimer);
  }
  els.toast.innerHTML = '';
  const textSpan = document.createElement('span');
  textSpan.textContent = message;
  els.toast.appendChild(textSpan);

  if (linkUrl) {
    const link = document.createElement('a');
    link.className = 'toast-link';
    link.href = linkUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = linkText || '開啟雲端檔案';
    els.toast.appendChild(link);
  }

  els.toast.hidden = false;
  state.toastTimer = setTimeout(() => {
    els.toast.hidden = true;
    state.toastTimer = null;
  }, durationMs);
}

/* ---------- Navigation ---------- */

function switchTab(tabName) {
  if (!els.tabPanels[tabName]) return;
  state.activeTab = tabName;
  els.headerSubtitle.textContent = TAB_TITLES[tabName] || '';

  Object.entries(els.tabPanels).forEach(([key, panel]) => {
    const isActive = key === tabName;
    panel.hidden = !isActive;
    panel.classList.toggle('active', isActive);
  });

  els.navItems.forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });

  if (tabName === 'records') {
    refreshRecordsView();
  } else if (tabName === 'import') {
    refreshHomeStats();
  }
}

/* ---------- OCR Upload, Recognition & Review (M2) ---------- */

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function makeTempId() {
  return `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function showOcrAlert(message, { showSettingsBtn = false } = {}) {
  els.ocrAlertMessage.textContent = message;
  els.btnGoToSettingsFromOcr.hidden = !showSettingsBtn;
  els.ocrAlert.hidden = false;
}

function hideOcrAlert() {
  els.ocrAlert.hidden = true;
  els.ocrAlertMessage.textContent = '';
  els.btnGoToSettingsFromOcr.hidden = true;
}

function updateOcrControlsState() {
  const hasFiles = state.selectedFiles.length > 0;
  els.btnClearImages.hidden = !hasFiles;
  els.btnClearImages.disabled = false;
  els.btnClearImages.textContent = state.isRecognizing ? '取消辨識' : '清空圖片';
  els.btnStartOcr.disabled = !hasFiles || state.isRecognizing;
  els.btnStartOcr.textContent = state.isRecognizing
    ? '辨識中...'
    : hasFiles
      ? `開始辨識（${state.selectedFiles.length} 張）`
      : '開始辨識';
  els.screenshotInput.disabled = state.isRecognizing;

  els.imagePreviewList.querySelectorAll('.btn-remove-img').forEach((btn) => {
    btn.disabled = state.isRecognizing;
  });
}

function renderImagePreviewList() {
  els.imagePreviewList.innerHTML = '';
  if (state.selectedFiles.length === 0) {
    els.imagePreviewList.hidden = true;
    updateOcrControlsState();
    return;
  }

  els.imagePreviewList.hidden = false;
  const frag = document.createDocumentFragment();

  state.selectedFiles.forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'preview-item';

    const thumb = document.createElement('img');
    thumb.className = 'preview-thumb';
    thumb.src = entry.url;
    thumb.alt = entry.file.name;

    const meta = document.createElement('div');
    meta.className = 'preview-meta';

    const nameEl = document.createElement('span');
    nameEl.className = 'preview-name';
    nameEl.textContent = entry.file.name;

    const sizeEl = document.createElement('span');
    sizeEl.className = 'preview-size';
    sizeEl.textContent = formatFileSize(entry.file.size);

    meta.append(nameEl, sizeEl);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-remove-img';
    removeBtn.textContent = '移除';
    removeBtn.disabled = state.isRecognizing;
    removeBtn.addEventListener('click', () => removeSelectedImage(entry.id));

    row.append(thumb, meta, removeBtn);
    frag.appendChild(row);
  });

  els.imagePreviewList.appendChild(frag);
  updateOcrControlsState();
}

function handleScreenshotSelected(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (files.length === 0) return;

  hideOcrAlert();
  files.forEach((file) => {
    if (!file.type.startsWith('image/')) return;
    state.selectedFiles.push({
      id: makeTempId(),
      file,
      url: URL.createObjectURL(file)
    });
  });

  renderImagePreviewList();
}

function removeSelectedImage(id) {
  if (state.isRecognizing) return;
  const idx = state.selectedFiles.findIndex((item) => item.id === id);
  if (idx === -1) return;
  URL.revokeObjectURL(state.selectedFiles[idx].url);
  state.selectedFiles.splice(idx, 1);
  renderImagePreviewList();
}

function clearSelectedImages() {
  if (state.isRecognizing) {
    if (state.ocrAbortController) {
      state.ocrAbortController.abort();
    }
    return;
  }
  state.selectedFiles.forEach((item) => URL.revokeObjectURL(item.url));
  state.selectedFiles = [];
  renderImagePreviewList();
}

function computeReviewItemFingerprint(item) {
  const code = String(item.code ?? '').trim();
  const date = String(item.date ?? '').trim();
  const volume = Math.round(Number(item.volume));
  const pnl = Math.round(Number(item.pnl));
  const roi = Number(Number(item.roi).toFixed(2));
  if (!code || !date || !Number.isFinite(volume) || !Number.isFinite(pnl) || !Number.isFinite(roi)) {
    return '';
  }
  return buildFingerprint({ code, date, volume, pnl, roi });
}

async function checkReviewItemDuplicate(item) {
  const fp = computeReviewItemFingerprint(item);
  if (!fp) return false;
  return hasFingerprint(fp);
}

function updateReviewSummaryAndButton() {
  const total = state.reviewItems.length;
  const checkedCount = state.reviewItems.filter((item) => item.checked).length;
  const dupCount = state.reviewItems.filter((item) => item.isDuplicate).length;

  els.reviewSection.hidden = total === 0;
  if (total === 0) return;

  const dupHint = dupCount > 0 ? `（含 ${dupCount} 筆疑似重複，已預設取消勾選）` : '';
  els.reviewSummaryText.textContent = `共 ${total} 筆待校對，已勾選 ${checkedCount} 筆${dupHint}`;
  els.btnBatchSave.textContent = `批次儲存已勾選項目（${checkedCount} 筆）`;
  els.btnBatchSave.disabled = checkedCount === 0;
}

function createReviewField({ label, type, value, step, min, placeholder, inputMode, extraClass = '', onInput }) {
  const wrap = document.createElement('div');
  wrap.className = 'review-field';

  const labelEl = document.createElement('label');
  labelEl.textContent = label;

  const input = document.createElement('input');
  input.type = type;
  input.className = `review-input ${extraClass}`.trim();
  input.value = value ?? '';
  if (step !== undefined) input.step = String(step);
  if (min !== undefined) input.min = String(min);
  if (placeholder) input.placeholder = placeholder;
  if (inputMode) input.inputMode = inputMode;

  input.addEventListener('input', (e) => onInput(e.target.value, input));

  wrap.append(labelEl, input);
  return wrap;
}

function renderReviewList() {
  els.reviewList.innerHTML = '';
  updateReviewSummaryAndButton();
  if (state.reviewItems.length === 0) return;

  const frag = document.createDocumentFragment();

  state.reviewItems.forEach((item, index) => {
    const card = document.createElement('div');
    card.className = 'review-card';
    if (item.isDuplicate) card.classList.add('is-duplicate');
    if (!item.checked) card.classList.add('is-unchecked');

    // Header Row: Checkbox + Duplicate Badge + Delete Button
    const topRow = document.createElement('div');
    topRow.className = 'review-card-top';

    const checkWrap = document.createElement('label');
    checkWrap.className = 'review-check-wrap';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'review-checkbox';
    checkbox.checked = item.checked;
    checkbox.addEventListener('change', () => {
      item.checked = checkbox.checked;
      card.classList.toggle('is-unchecked', !item.checked);
      updateReviewSummaryAndButton();
    });

    const rowTitle = document.createElement('span');
    rowTitle.textContent = `第 ${index + 1} 筆`;

    checkWrap.append(checkbox, rowTitle);

    const badges = document.createElement('div');
    badges.className = 'review-badges';

    const dupBadge = document.createElement('span');
    dupBadge.className = 'badge-duplicate';
    dupBadge.textContent = '疑似重複';
    dupBadge.hidden = !item.isDuplicate;

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-review-delete';
    delBtn.setAttribute('aria-label', `移除第 ${index + 1} 筆`);
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', () => {
      state.reviewItems = state.reviewItems.filter((r) => r.id !== item.id);
      renderReviewList();
    });

    badges.append(dupBadge, delBtn);
    topRow.append(checkWrap, badges);

    const recheckDup = async () => {
      const isDup = await checkReviewItemDuplicate(item);
      item.isDuplicate = isDup;
      dupBadge.hidden = !isDup;
      card.classList.toggle('is-duplicate', isDup);
      updateReviewSummaryAndButton();
    };

    // Editable 6-field grid
    const grid = document.createElement('div');
    grid.className = 'review-grid';

    grid.append(
      createReviewField({
        label: '股票代碼',
        type: 'text',
        value: item.code,
        placeholder: '如 0050、1513',
        onInput: (val) => {
          item.code = val.trim();
          recheckDup();
        }
      }),
      createReviewField({
        label: '股票名稱',
        type: 'text',
        value: item.name,
        placeholder: '如 中興電',
        onInput: (val) => {
          item.name = val.trim();
        }
      }),
      createReviewField({
        label: '交易日期',
        type: 'date',
        value: item.date,
        onInput: (val) => {
          item.date = val.trim();
          recheckDup();
        }
      }),
      createReviewField({
        label: '成交量（股）',
        type: 'number',
        value: item.volume === '' ? '' : String(item.volume),
        min: 1,
        step: 1,
        placeholder: '1000',
        onInput: (val) => {
          item.volume = val;
          recheckDup();
        }
      }),
      createReviewField({
        label: '損益金額',
        type: 'number',
        value: item.pnl === '' ? '' : String(item.pnl),
        step: 1,
        placeholder: '-20884',
        inputMode: 'text',
        extraClass: getPnlClass(item.pnl),
        onInput: (val, inputEl) => {
          item.pnl = val;
          inputEl.className = `review-input ${getPnlClass(val)}`;
          recheckDup();
        }
      }),
      createReviewField({
        label: '報酬率 (%)',
        type: 'number',
        value: item.roi === '' ? '' : String(item.roi),
        step: 0.01,
        placeholder: '-12.53',
        inputMode: 'text',
        extraClass: getPnlClass(item.roi),
        onInput: (val, inputEl) => {
          item.roi = val;
          inputEl.className = `review-input ${getPnlClass(val)}`;
          recheckDup();
        }
      })
    );

    card.append(topRow, grid);
    frag.appendChild(card);
  });

  els.reviewList.appendChild(frag);
}

async function appendRecognizedTradesToReview(trades) {
  for (const raw of trades) {
    const item = {
      id: makeTempId(),
      code: raw.code ?? '',
      name: raw.name ?? '',
      date: raw.date || getTodayLocalISO(),
      volume: raw.volume ?? '',
      pnl: raw.pnl ?? '',
      roi: raw.roi ?? '',
      isDuplicate: false,
      checked: true
    };
    item.isDuplicate = await checkReviewItemDuplicate(item);
    item.checked = !item.isDuplicate;
    state.reviewItems.push(item);
  }
  renderReviewList();
}

async function handleStartOcr() {
  if (state.isRecognizing || state.selectedFiles.length === 0) return;
  hideOcrAlert();

  const apiKey = getStoredApiKey();
  if (!apiKey) {
    showOcrAlert('尚未設定 Gemini API Key，請先前往「設定」頁面填入 API Key 後再進行辨識。', {
      showSettingsBtn: true
    });
    return;
  }

  state.isRecognizing = true;
  state.ocrAbortController = new AbortController();
  updateOcrControlsState();

  const startedAt = Date.now();
  els.ocrProgress.hidden = false;
  els.ocrProgressFill.classList.add('is-busy');
  els.ocrProgressText.textContent = `辨識中 1 / ${state.selectedFiles.length}...`;
  els.ocrProgressPct.textContent = '0s';
  els.ocrProgressFill.style.width = '15%';

  const elapsedTimer = setInterval(() => {
    const secs = Math.floor((Date.now() - startedAt) / 1000);
    els.ocrProgressPct.textContent = `${secs}s`;
  }, 1000);

  try {
    const files = state.selectedFiles.map((entry) => entry.file);
    const { trades, failedFiles = [] } = await recognizeScreenshotsBatch(files, {
      apiKey,
      signal: state.ocrAbortController.signal,
      onProgress: ({ current, total, stage }) => {
        const basePct = Math.round(((current - 1) / total) * 100);
        els.ocrProgressText.textContent = `辨識中 ${current} / ${total}：${stage || '處理中...'}`;
        els.ocrProgressFill.style.width = `${Math.max(15, basePct + Math.round(50 / total))}%`;
      }
    });

    els.ocrProgressFill.style.width = '100%';

    if (trades.length > 0) {
      await appendRecognizedTradesToReview(trades);
    }

    if (failedFiles.length > 0) {
      const failSummary = failedFiles
        .map((f) => `${f.fileName}（${f.message}）`)
        .join('；');
      const prefix =
        trades.length > 0
          ? `已保留成功辨識的 ${trades.length} 筆交易，但有 ${failedFiles.length} 張截圖失敗：`
          : `${failedFiles.length} 張截圖辨識失敗：`;
      showOcrAlert(`${prefix}${failSummary}`);
      if (trades.length > 0) {
        showToast(`已擷取 ${trades.length} 筆交易（${failedFiles.length} 張失敗）`, { durationMs: 3600 });
      }
    } else if (trades.length === 0) {
      showOcrAlert('截圖中未辨識到任何交易明細，請確認圖片清晰度，或使用下方「手動新增交易」。');
    } else {
      showToast(`辨識完成，共擷取 ${trades.length} 筆交易`);
    }
  } catch (err) {
    if (err.code === 'ABORTED') {
      showToast('已取消辨識');
    } else {
      showOcrAlert(err.message || '辨識發生未預期錯誤，請稍後再試或改用手動新增。', {
        showSettingsBtn: Boolean(err.isKeyMissing || err.code === 'AUTH_ERROR')
      });
    }
  } finally {
    clearInterval(elapsedTimer);
    state.isRecognizing = false;
    state.ocrAbortController = null;
    els.ocrProgressFill.classList.remove('is-busy');
    els.ocrProgress.hidden = true;
    updateOcrControlsState();
  }
}

function handleAddManualReviewRow() {
  state.reviewItems.push({
    id: makeTempId(),
    code: '',
    name: '',
    date: getTodayLocalISO(),
    volume: '',
    pnl: '',
    roi: '',
    isDuplicate: false,
    checked: true
  });
  renderReviewList();
}

async function handleBatchSaveReview() {
  const checkedEntries = state.reviewItems
    .map((item, idx) => ({ item, rowNo: idx + 1 }))
    .filter(({ item }) => item.checked);

  if (checkedEntries.length === 0) {
    showToast('請先勾選至少一筆要儲存的交易');
    return;
  }

  for (const { item, rowNo } of checkedEntries) {
    if (!String(item.code).trim()) return showToast(`第 ${rowNo} 筆缺少股票代碼`);
    if (!String(item.name).trim()) return showToast(`第 ${rowNo} 筆缺少股票名稱`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(item.date).trim())) {
      return showToast(`第 ${rowNo} 筆交易日期格式不正確`);
    }
    const vol = Number(item.volume);
    if (item.volume === '' || !Number.isInteger(vol) || vol <= 0) {
      return showToast(`第 ${rowNo} 筆成交量須為正整數`);
    }
    if (item.pnl === '' || !Number.isFinite(Number(item.pnl))) {
      return showToast(`第 ${rowNo} 筆損益金額格式不正確`);
    }
    if (item.roi === '' || !Number.isFinite(Number(item.roi))) {
      return showToast(`第 ${rowNo} 筆報酬率格式不正確`);
    }
  }

  els.btnBatchSave.disabled = true;
  try {
    const batchPayload = checkedEntries.map(({ item }) => ({
      code: item.code,
      name: item.name,
      date: item.date,
      volume: item.volume,
      pnl: item.pnl,
      roi: item.roi
    }));
    await bulkAddTrades(batchPayload);
    const savedDates = batchPayload.map((item) => String(item.date).trim());
    const savedCount = batchPayload.length;
    state.reviewItems = [];
    renderReviewList();
    clearSelectedImages();
    hideOcrAlert();
    await Promise.all([refreshHomeStats(), refreshRecordsView()]);
    showToast(`已成功存入 ${savedCount} 筆交易紀錄`);
    // 依設定於背景觸發自動上傳，不阻斷本機寫入
    triggerAutoUploadIfEnabled(savedDates);
  } catch (err) {
    showToast(`批次儲存失敗：${err.message || '請檢查欄位內容'}`);
    updateReviewSummaryAndButton();
  }
}

/* ---------- Export, Google Drive Sync & JSON Backup (M3) ---------- */

function showRecordsSyncAlert(message, { showSettingsBtn = false } = {}) {
  els.recordsSyncAlertMsg.textContent = message;
  els.btnGoToSettingsFromRecords.hidden = !showSettingsBtn;
  els.recordsSyncAlert.hidden = false;
}

function hideRecordsSyncAlert() {
  els.recordsSyncAlert.hidden = true;
  els.recordsSyncAlertMsg.textContent = '';
  els.btnGoToSettingsFromRecords.hidden = true;
}

async function handleDownloadExport() {
  hideRecordsSyncAlert();
  try {
    const trades = await getTradesByMonth(state.selectedMonth);
    if (trades.length === 0) {
      showToast('目前篩選範圍尚無交易紀錄可匯出');
      return;
    }
    const file = buildExportFile(trades, state.exportFormat, state.selectedMonth, false);
    triggerBlobDownload(file.blob, file.fileName);
    showToast(`已下載 ${file.fileName}`);
  } catch (err) {
    showToast(`匯出失敗：${err.message || '未知錯誤'}`);
  }
}

async function handleManualUploadDrive() {
  hideRecordsSyncAlert();
  const cfg = getSyncConfig();
  if (!cfg.gasUrl) {
    showRecordsSyncAlert('尚未設定 Apps Script Web App 網址，請先前往「設定」頁面填入。', {
      showSettingsBtn: true
    });
    return;
  }

  const trades = await getTradesByMonth(state.selectedMonth);
  if (trades.length === 0) {
    showToast('目前篩選範圍尚無交易紀錄可上傳');
    return;
  }

  els.btnUploadDrive.disabled = true;
  const origLabel = els.btnUploadDrive.textContent;
  els.btnUploadDrive.textContent = '上傳中...';

  try {
    const file = buildExportFile(trades, state.exportFormat, state.selectedMonth, true);
    const result = await uploadFileToDrive(file, cfg);
    showToast(`已上傳 ${result.fileName || file.fileName}`, {
      linkUrl: result.fileUrl || '',
      linkText: '開啟雲端檔案',
      durationMs: 6000
    });
  } catch (err) {
    showRecordsSyncAlert(err.message || '雲端上傳失敗，請稍後再試。', {
      showSettingsBtn: Boolean(err.isUrlMissing)
    });
  } finally {
    els.btnUploadDrive.disabled = false;
    els.btnUploadDrive.textContent = origLabel;
  }
}

async function triggerAutoUploadIfEnabled(affectedDates = []) {
  const cfg = getSyncConfig();
  if (!cfg.autoUploadDrive || !cfg.gasUrl) return;

  const uniqueMonths = Array.from(
    new Set(
      affectedDates
        .map((d) => String(d || '').slice(0, 7))
        .filter((m) => /^\d{4}-\d{2}$/.test(m))
    )
  ).sort();
  const targetMonths = uniqueMonths.length > 0 ? uniqueMonths : ['ALL'];

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showToast('本機已儲存，但雲端上傳失敗（目前離線，可稍後至月度紀錄手動補傳）', {
      durationMs: 4500
    });
    return;
  }

  const succeeded = [];
  const failed = [];

  for (const targetMonth of targetMonths) {
    try {
      const trades = await getTradesByMonth(targetMonth);
      if (trades.length === 0) continue;
      const file = buildExportFile(trades, cfg.defaultExportFormat, targetMonth, true);
      const result = await uploadFileToDrive(file, cfg);
      succeeded.push({
        month: targetMonth,
        fileName: result.fileName || file.fileName,
        fileUrl: result.fileUrl || ''
      });
    } catch {
      failed.push(targetMonth);
    }
  }

  if (failed.length === 0 && succeeded.length === 1) {
    showToast(`已自動備份至 Drive：${succeeded[0].fileName}`, {
      linkUrl: succeeded[0].fileUrl,
      linkText: '開啟雲端檔案',
      durationMs: 5500
    });
  } else if (failed.length === 0 && succeeded.length > 1) {
    showToast(
      `已自動備份 ${succeeded.length} 個月份至 Drive（${succeeded.map((s) => s.month).join('、')}）`,
      { durationMs: 5000 }
    );
  } else if (failed.length > 0 && succeeded.length > 0) {
    showToast(
      `已自動上傳 ${succeeded.length} 個月份，但失敗月份：${failed.join('、')}（可至月度紀錄手動補傳）`,
      { durationMs: 5500 }
    );
  } else if (failed.length > 0) {
    showToast(
      `本機已儲存，但雲端上傳失敗（${failed.join('、')}，可稍後至月度紀錄手動補傳）`,
      { durationMs: 4500 }
    );
  }
}

async function handleTestDriveConnection() {
  saveSettings({ silent: true });
  els.driveTestStatus.hidden = true;
  els.driveTestStatus.className = 'drive-test-status';
  els.btnTestDriveConnection.disabled = true;
  const origText = els.btnTestDriveConnection.textContent;
  els.btnTestDriveConnection.textContent = '測試中...';

  try {
    const res = await pingDriveConnection();
    els.driveTestStatus.textContent = `${res.message || '連線成功'}（資料夾：${res.folderName || getSyncConfig().folderName}）`;
    els.driveTestStatus.classList.add('is-ok');
    els.driveTestStatus.hidden = false;
  } catch (err) {
    els.driveTestStatus.textContent = err.message || '連線測試失敗，請確認 Web App 網址與權限。';
    els.driveTestStatus.classList.add('is-err');
    els.driveTestStatus.hidden = false;
  } finally {
    els.btnTestDriveConnection.disabled = false;
    els.btnTestDriveConnection.textContent = origText;
  }
}

async function handleExportJsonBackup() {
  try {
    const trades = await getTradesByMonth('ALL');
    const payload = {
      app: 'StockLog PWA',
      version: 1,
      exportedAt: new Date().toISOString(),
      count: trades.length,
      trades
    };
    const jsonText = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const fileName = `StockLog_Backup_${formatLocalTimestamp()}.json`;
    triggerBlobDownload(blob, fileName);
    showToast(`已匯出 ${trades.length} 筆交易備份檔`);
  } catch (err) {
    showToast(`JSON 匯出失敗：${err.message || '未知錯誤'}`);
  }
}

async function handleImportJsonBackup(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.trades)
        ? parsed.trades
        : null;

    if (!list) {
      showToast('JSON 備份格式不正確（找不到 trades 陣列）');
      return;
    }

    const { added, skipped, invalid } = await importTradesWithDedup(list);

    await Promise.all([refreshHomeStats(), refreshRecordsView()]);
    const invalidNote = invalid > 0 ? `，格式錯誤 ${invalid} 筆` : '';
    showToast(`還原完成：新增 ${added} 筆、略過重複 ${skipped} 筆${invalidNote}`, {
      durationMs: 4200
    });
  } catch (err) {
    showToast(`JSON 還原失敗：${err.message || '檔案無法解析'}`);
  }
}

function openClearDataModal() {
  els.clearConfirmInput.value = '';
  els.btnConfirmClearAll.disabled = true;
  els.clearDataModal.hidden = false;
  els.clearConfirmInput.focus();
}

function closeClearDataModal() {
  els.clearDataModal.hidden = true;
  els.clearConfirmInput.value = '';
  els.btnConfirmClearAll.disabled = true;
}

async function handleConfirmClearAll() {
  if (els.clearConfirmInput.value.trim() !== 'DELETE') return;
  try {
    await db.trades.clear();
    closeClearDataModal();
    await Promise.all([refreshHomeStats(), refreshRecordsView()]);
    showToast('已清空本機所有交易資料');
  } catch (err) {
    showToast(`清空失敗：${err.message || '未知錯誤'}`);
  }
}

/* ---------- Home Quick Stats ---------- */

async function refreshHomeStats() {
  const allTrades = await getTradesByMonth('ALL');
  const totalPnl = allTrades.reduce((sum, item) => sum + (Number(item.pnl) || 0), 0);

  els.homeTotalCount.textContent = `${allTrades.length.toLocaleString('en-US')} 筆`;
  els.homeTotalPnl.textContent = formatPnl(totalPnl);
  els.homeTotalPnl.className = `stat-value ${getPnlClass(totalPnl)}`;
}

/* ---------- Records View ---------- */

async function refreshMonthFilter() {
  const months = await getAvailableMonths();
  const prev = state.selectedMonth;

  els.monthFilter.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = 'ALL';
  allOpt.textContent = '全部月份';
  els.monthFilter.appendChild(allOpt);

  months.forEach((month) => {
    const opt = document.createElement('option');
    opt.value = month;
    opt.textContent = month;
    els.monthFilter.appendChild(opt);
  });

  if (prev !== 'ALL' && months.includes(prev)) {
    state.selectedMonth = prev;
  } else {
    state.selectedMonth = 'ALL';
  }
  els.monthFilter.value = state.selectedMonth;
}

function createTradeCardElement(trade) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'trade-card';
  card.dataset.id = trade.id;
  card.setAttribute('aria-label', `編輯 ${trade.name} ${trade.code} ${trade.date}`);

  const left = document.createElement('div');
  left.className = 'trade-left';

  const titleRow = document.createElement('div');
  titleRow.className = 'trade-title-row';

  const nameSpan = document.createElement('span');
  nameSpan.className = 'trade-name';
  nameSpan.textContent = trade.name;

  const codeSpan = document.createElement('span');
  codeSpan.className = 'trade-code';
  codeSpan.textContent = trade.code;

  titleRow.append(nameSpan, codeSpan);

  const meta = document.createElement('div');
  meta.className = 'trade-meta';

  const dateSpan = document.createElement('span');
  dateSpan.textContent = trade.date;

  const dotSpan = document.createElement('span');
  dotSpan.textContent = '·';
  dotSpan.setAttribute('aria-hidden', 'true');

  const volSpan = document.createElement('span');
  volSpan.textContent = formatVolume(trade.volume);

  meta.append(dateSpan, dotSpan, volSpan);
  left.append(titleRow, meta);

  const right = document.createElement('div');
  right.className = 'trade-right';

  const pnlSpan = document.createElement('span');
  pnlSpan.className = `trade-pnl ${getPnlClass(trade.pnl)}`;
  pnlSpan.textContent = formatPnl(trade.pnl);

  const roiSpan = document.createElement('span');
  roiSpan.className = `trade-roi ${getRoiClass(trade.roi)}`;
  roiSpan.textContent = formatRoi(trade.roi);

  right.append(pnlSpan, roiSpan);
  card.append(left, right);

  card.addEventListener('click', () => openEditTradeModal(trade.id));
  return card;
}

async function refreshRecordsView() {
  await refreshMonthFilter();
  const trades = await getTradesByMonth(state.selectedMonth);
  const totalPnl = trades.reduce((sum, item) => sum + (Number(item.pnl) || 0), 0);

  els.summaryCount.textContent = `${trades.length.toLocaleString('en-US')} 筆`;
  els.summaryPnl.textContent = formatPnl(totalPnl);
  els.summaryPnl.className = `metric-value ${getPnlClass(totalPnl)}`;

  els.tradeList.innerHTML = '';
  if (trades.length === 0) {
    els.emptyState.hidden = false;
  } else {
    els.emptyState.hidden = true;
    const frag = document.createDocumentFragment();
    trades.forEach((trade) => {
      frag.appendChild(createTradeCardElement(trade));
    });
    els.tradeList.appendChild(frag);
  }
}

function setExportFormatUI(format) {
  state.exportFormat = format === 'csv' ? 'csv' : 'xlsx';
  els.btnFormatXlsx.classList.toggle('active', state.exportFormat === 'xlsx');
  els.btnFormatCsv.classList.toggle('active', state.exportFormat === 'csv');
}

/* ---------- Trade Add / Edit / Delete Modals ---------- */

function clearTradeFormError() {
  els.tradeFormError.textContent = '';
  els.tradeFormError.hidden = true;
}

function showTradeFormError(message) {
  els.tradeFormError.textContent = message;
  els.tradeFormError.hidden = false;
}

function openAddTradeModal() {
  state.editingTradeId = null;
  els.tradeModalTitle.textContent = '新增交易紀錄';
  els.btnSubmitTrade.textContent = '儲存交易';
  els.btnDeleteTrade.hidden = true;
  els.tradeForm.reset();
  els.tradeId.value = '';
  els.tradeDate.value = getTodayLocalISO();
  clearTradeFormError();
  els.tradeModal.hidden = false;
  els.tradeCode.focus();
}

async function openEditTradeModal(id) {
  const trade = await getTradeById(id);
  if (!trade) {
    showToast('找不到該筆交易紀錄');
    return;
  }
  state.editingTradeId = trade.id;
  els.tradeModalTitle.textContent = '編輯交易紀錄';
  els.btnSubmitTrade.textContent = '儲存變更';
  els.btnDeleteTrade.hidden = false;
  clearTradeFormError();

  els.tradeId.value = trade.id;
  els.tradeCode.value = trade.code;
  els.tradeName.value = trade.name;
  els.tradeDate.value = trade.date;
  els.tradeVolume.value = String(trade.volume);
  els.tradePnl.value = String(trade.pnl);
  els.tradeRoi.value = String(trade.roi);

  els.tradeModal.hidden = false;
}

function closeTradeModal() {
  els.tradeModal.hidden = true;
  state.editingTradeId = null;
  clearTradeFormError();
}

function openDeleteConfirmModal() {
  if (!state.editingTradeId) return;
  const code = els.tradeCode.value.trim();
  const name = els.tradeName.value.trim();
  const date = els.tradeDate.value.trim();
  els.confirmModalDesc.textContent = `確定要刪除「${name} (${code})」於 ${date} 的交易紀錄嗎？刪除後無法復原。`;
  els.confirmModal.hidden = false;
}

function closeDeleteConfirmModal() {
  els.confirmModal.hidden = true;
}

async function handleTradeFormSubmit(event) {
  event.preventDefault();
  if (state.isSubmittingTrade) return;
  clearTradeFormError();

  const payload = {
    code: els.tradeCode.value.trim(),
    name: els.tradeName.value.trim(),
    date: els.tradeDate.value.trim(),
    volume: els.tradeVolume.value.trim(),
    pnl: els.tradePnl.value.trim(),
    roi: els.tradeRoi.value.trim()
  };

  if (!payload.code) return showTradeFormError('請輸入股票代碼（例如 0050、1513）');
  if (!payload.name) return showTradeFormError('請輸入股票名稱（例如 中興電）');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.date)) return showTradeFormError('請選擇有效的交易日期');
  if (payload.volume === '' || Number(payload.volume) <= 0 || !Number.isInteger(Number(payload.volume))) {
    return showTradeFormError('成交量必須為大於 0 的整數');
  }
  if (payload.pnl === '' || !Number.isFinite(Number(payload.pnl))) {
    return showTradeFormError('請輸入正確的損益金額');
  }
  if (payload.roi === '' || !Number.isFinite(Number(payload.roi))) {
    return showTradeFormError('請輸入正確的報酬率百分比');
  }

  state.isSubmittingTrade = true;
  els.btnSubmitTrade.disabled = true;
  try {
    if (state.editingTradeId) {
      await updateTrade(state.editingTradeId, payload);
      closeTradeModal();
      showToast('已更新交易紀錄');
      await Promise.all([refreshHomeStats(), refreshRecordsView()]);
    } else {
      await addTrade(payload);
      closeTradeModal();
      showToast('已新增交易紀錄');
      await Promise.all([refreshHomeStats(), refreshRecordsView()]);
      triggerAutoUploadIfEnabled([payload.date]);
    }
  } catch (err) {
    showTradeFormError(err.message || '儲存失敗，請檢查輸入內容');
  } finally {
    state.isSubmittingTrade = false;
    els.btnSubmitTrade.disabled = false;
  }
}

async function handleConfirmDelete() {
  if (!state.editingTradeId || state.isDeletingTrade) return;
  state.isDeletingTrade = true;
  els.btnConfirmDelete.disabled = true;
  try {
    await deleteTrade(state.editingTradeId);
    closeDeleteConfirmModal();
    closeTradeModal();
    showToast('已刪除交易紀錄');
    await Promise.all([refreshHomeStats(), refreshRecordsView()]);
  } catch (err) {
    closeDeleteConfirmModal();
    showToast(`刪除失敗：${err.message || '未知錯誤'}`);
  } finally {
    state.isDeletingTrade = false;
    els.btnConfirmDelete.disabled = false;
  }
}

/* ---------- Settings (localStorage) ---------- */

function loadSettings() {
  const geminiKey = localStorage.getItem(SETTINGS_KEYS.gemini_api_key) ?? SETTINGS_DEFAULTS.gemini_api_key;
  const gasUrl = localStorage.getItem(SETTINGS_KEYS.gas_webapp_url) ?? SETTINGS_DEFAULTS.gas_webapp_url;
  const syncSecret = localStorage.getItem(SETTINGS_KEYS.sync_secret) ?? SETTINGS_DEFAULTS.sync_secret;
  const driveFolder = localStorage.getItem(SETTINGS_KEYS.drive_folder_name) ?? SETTINGS_DEFAULTS.drive_folder_name;
  const exportFormat = localStorage.getItem(SETTINGS_KEYS.default_export_format) ?? SETTINGS_DEFAULTS.default_export_format;
  const autoUploadRaw = localStorage.getItem(SETTINGS_KEYS.auto_upload_drive);
  const autoUpload = autoUploadRaw !== null ? autoUploadRaw === 'true' : SETTINGS_DEFAULTS.auto_upload_drive;

  els.settingGeminiKey.value = geminiKey;
  els.settingGasUrl.value = gasUrl;
  els.settingSyncSecret.value = syncSecret;
  els.settingDriveFolder.value = driveFolder || SETTINGS_DEFAULTS.drive_folder_name;
  els.settingAutoUpload.checked = autoUpload;

  const formatRadio = els.settingsForm.querySelector(
    `input[name="default_export_format"][value="${exportFormat === 'csv' ? 'csv' : 'xlsx'}"]`
  );
  if (formatRadio) formatRadio.checked = true;

  setExportFormatUI(exportFormat);
}

function saveSettings({ silent = false } = {}) {
  const geminiKey = els.settingGeminiKey.value.trim();
  const gasUrl = els.settingGasUrl.value.trim();
  const syncSecret = els.settingSyncSecret.value.trim();
  const driveFolder = els.settingDriveFolder.value.trim() || SETTINGS_DEFAULTS.drive_folder_name;
  const selectedRadio = els.settingsForm.querySelector('input[name="default_export_format"]:checked');
  const exportFormat = selectedRadio ? selectedRadio.value : SETTINGS_DEFAULTS.default_export_format;
  const autoUpload = els.settingAutoUpload.checked;

  localStorage.setItem(SETTINGS_KEYS.gemini_api_key, geminiKey);
  localStorage.setItem(SETTINGS_KEYS.gas_webapp_url, gasUrl);
  localStorage.setItem(SETTINGS_KEYS.sync_secret, syncSecret);
  localStorage.setItem(SETTINGS_KEYS.drive_folder_name, driveFolder);
  localStorage.setItem(SETTINGS_KEYS.default_export_format, exportFormat);
  localStorage.setItem(SETTINGS_KEYS.auto_upload_drive, String(autoUpload));

  els.settingDriveFolder.value = driveFolder;
  setExportFormatUI(exportFormat);

  if (!silent) {
    showToast('設定已儲存');
  }
}

/* ---------- Network Status & Service Worker ---------- */

function updateNetworkStatus() {
  const offline = !navigator.onLine;
  els.networkBadge.textContent = offline ? '離線模式' : '本機離線就緒';
  els.networkBadge.classList.toggle('is-offline', offline);
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('[PWA] Service Worker registration failed:', err);
      });
    });
  }
}

/* ---------- Event Binding & Boot ---------- */

function bindEvents() {
  // Bottom Nav
  els.navItems.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Home Buttons & OCR (M2)
  els.screenshotInput.addEventListener('change', handleScreenshotSelected);
  els.btnClearImages.addEventListener('click', clearSelectedImages);
  els.btnStartOcr.addEventListener('click', handleStartOcr);
  els.btnGoToSettingsFromOcr.addEventListener('click', () => {
    switchTab('settings');
    els.settingGeminiKey.focus();
  });
  els.btnClearReview.addEventListener('click', () => {
    state.reviewItems = [];
    renderReviewList();
  });
  els.btnAddReviewRow.addEventListener('click', handleAddManualReviewRow);
  els.btnBatchSave.addEventListener('click', handleBatchSaveReview);

  els.btnOpenAddModal.addEventListener('click', openAddTradeModal);
  els.btnGoToRecords.addEventListener('click', () => switchTab('records'));

  // Records Controls
  els.monthFilter.addEventListener('change', (e) => {
    state.selectedMonth = e.target.value;
    refreshRecordsView();
  });
  els.btnRecordsQuickAdd.addEventListener('click', openAddTradeModal);
  els.btnFormatXlsx.addEventListener('click', () => setExportFormatUI('xlsx'));
  els.btnFormatCsv.addEventListener('click', () => setExportFormatUI('csv'));
  els.btnDownloadExport.addEventListener('click', handleDownloadExport);
  els.btnUploadDrive.addEventListener('click', handleManualUploadDrive);
  els.btnGoToSettingsFromRecords.addEventListener('click', () => {
    switchTab('settings');
    els.settingGasUrl.focus();
  });

  // Trade Modal
  els.btnCloseTradeModal.addEventListener('click', closeTradeModal);
  els.tradeModal.addEventListener('click', (e) => {
    if (e.target === els.tradeModal) closeTradeModal();
  });
  els.tradeForm.addEventListener('submit', handleTradeFormSubmit);
  els.btnDeleteTrade.addEventListener('click', openDeleteConfirmModal);

  // Confirm Delete Modal
  els.btnCancelDelete.addEventListener('click', closeDeleteConfirmModal);
  els.btnConfirmDelete.addEventListener('click', handleConfirmDelete);
  els.confirmModal.addEventListener('click', (e) => {
    if (e.target === els.confirmModal) closeDeleteConfirmModal();
  });

  // Escape key closes modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!els.clearDataModal.hidden) {
        closeClearDataModal();
      } else if (!els.confirmModal.hidden) {
        closeDeleteConfirmModal();
      } else if (!els.tradeModal.hidden) {
        closeTradeModal();
      }
    }
  });

  // Settings & M3 Drive Test / JSON Backup
  els.btnTestDriveConnection.addEventListener('click', handleTestDriveConnection);
  els.btnExportJson.addEventListener('click', handleExportJsonBackup);
  els.importJsonInput.addEventListener('change', handleImportJsonBackup);
  els.btnOpenClearModal.addEventListener('click', openClearDataModal);
  els.btnCancelClearAll.addEventListener('click', closeClearDataModal);
  els.clearDataModal.addEventListener('click', (e) => {
    if (e.target === els.clearDataModal) closeClearDataModal();
  });
  els.clearConfirmInput.addEventListener('input', () => {
    els.btnConfirmClearAll.disabled = els.clearConfirmInput.value.trim() !== 'DELETE';
  });
  els.btnConfirmClearAll.addEventListener('click', handleConfirmClearAll);
  els.btnToggleApiKey.addEventListener('click', () => {
    const isPassword = els.settingGeminiKey.type === 'password';
    els.settingGeminiKey.type = isPassword ? 'text' : 'password';
    els.btnToggleApiKey.textContent = isPassword ? '隱藏' : '顯示';
  });
  els.btnToggleSyncSecret.addEventListener('click', () => {
    const isPassword = els.settingSyncSecret.type === 'password';
    els.settingSyncSecret.type = isPassword ? 'text' : 'password';
    els.btnToggleSyncSecret.textContent = isPassword ? '隱藏' : '顯示';
  });

  els.settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveSettings({ silent: false });
  });

  els.settingsForm.addEventListener('change', () => {
    saveSettings({ silent: true });
  });

  // Network listeners
  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);
}

async function init() {
  loadSettings();
  bindEvents();
  updateNetworkStatus();
  registerServiceWorker();
  await Promise.all([refreshHomeStats(), refreshRecordsView()]);
}

init();
