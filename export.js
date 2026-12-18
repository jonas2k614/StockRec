/* global XLSX */

const HEADERS = ['股票代碼', '股票名稱', '交易日期', '成交量', '損益', '報酬率'];

const MIME_TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8'
};

export function formatLocalTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${yyyy}${mm}${dd}_${hh}${mi}${ss}`;
}

function sortTradesDesc(trades) {
  return [...trades].sort((a, b) => {
    const dateDiff = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateDiff !== 0) return dateDiff;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

function formatRoiExport(value) {
  const num = Number(value) || 0;
  return `${num.toFixed(2)}%`;
}

function escapeCsvCell(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function uint8ArrayToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

function buildCsvOutput(sortedTrades) {
  const lines = [HEADERS.map(escapeCsvCell).join(',')];

  sortedTrades.forEach((t) => {
    const row = [
      String(t.code ?? ''),
      String(t.name ?? ''),
      String(t.date ?? ''),
      Math.round(Number(t.volume) || 0),
      Math.round(Number(t.pnl) || 0),
      formatRoiExport(t.roi)
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  });

  // 強制於開頭加上 UTF-8 BOM (\uFEFF)，確保 Windows Excel 開啟中文不亂碼
  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const encoder = new TextEncoder();
  const bytes = encoder.encode(csvContent);
  const blob = new Blob([bytes], { type: MIME_TYPES.csv });
  const base64 = uint8ArrayToBase64(bytes);

  return { blob, base64, mimeType: MIME_TYPES.csv };
}

function buildXlsxOutput(sortedTrades) {
  if (typeof XLSX === 'undefined') {
    throw new Error('SheetJS (XLSX) 函式庫尚未載入，請確認網路連線後重試。');
  }

  const aoa = [HEADERS];
  sortedTrades.forEach((t) => {
    aoa.push([
      String(t.code ?? ''),
      String(t.name ?? ''),
      String(t.date ?? ''),
      Math.round(Number(t.volume) || 0),
      Math.round(Number(t.pnl) || 0),
      (Number(t.roi) || 0) / 100
    ]);
  });

  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // 強制第 1 欄（股票代碼）為文字型別，保留前導零（如 0050）
  for (let r = 1; r <= sortedTrades.length; r += 1) {
    const codeAddr = XLSX.utils.encode_cell({ r, c: 0 });
    if (ws[codeAddr]) {
      ws[codeAddr].t = 's';
      ws[codeAddr].v = String(sortedTrades[r - 1].code ?? '');
      ws[codeAddr].z = '@';
    }
    const dateAddr = XLSX.utils.encode_cell({ r, c: 2 });
    if (ws[dateAddr]) {
      ws[dateAddr].t = 's';
    }
    const volAddr = XLSX.utils.encode_cell({ r, c: 3 });
    if (ws[volAddr]) {
      ws[volAddr].t = 'n';
    }
    const pnlAddr = XLSX.utils.encode_cell({ r, c: 4 });
    if (ws[pnlAddr]) {
      ws[pnlAddr].t = 'n';
    }
    const roiAddr = XLSX.utils.encode_cell({ r, c: 5 });
    if (ws[roiAddr]) {
      ws[roiAddr].t = 'n';
      ws[roiAddr].v = (Number(sortedTrades[r - 1].roi) || 0) / 100;
      ws[roiAddr].z = '0.00%';
    }
  }

  ws['!cols'] = [
    { wch: 12 }, // 股票代碼
    { wch: 16 }, // 股票名稱
    { wch: 14 }, // 交易日期
    { wch: 12 }, // 成交量
    { wch: 14 }, // 損益
    { wch: 12 }  // 報酬率
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '已實現損益');

  const arrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const bytes = new Uint8Array(arrayBuffer);
  const blob = new Blob([bytes], { type: MIME_TYPES.xlsx });
  const base64 = uint8ArrayToBase64(bytes);

  return { blob, base64, mimeType: MIME_TYPES.xlsx };
}

/**
 * 產生匯出檔案（同時供本機下載與 Google Drive 上傳使用）
 * @param {Array} trades 交易紀錄陣列
 * @param {'xlsx'|'csv'} format 匯出格式
 * @param {string} monthLabel 月份標籤（如 '2026-12' 或 'ALL'）
 * @param {boolean} withTimestamp 是否附加裝置本地時間戳記（上傳 Drive 必為 true）
 */
export function buildExportFile(trades, format = 'xlsx', monthLabel = 'ALL', withTimestamp = false) {
  const ext = format === 'csv' ? 'csv' : 'xlsx';
  const safeMonth = monthLabel && monthLabel !== 'ALL' ? monthLabel : 'ALL';
  const sorted = sortTradesDesc(trades || []);

  const fileName = withTimestamp
    ? `StockTrades_${safeMonth}_${formatLocalTimestamp()}.${ext}`
    : `StockTrades_${safeMonth}.${ext}`;

  const output = ext === 'csv' ? buildCsvOutput(sorted) : buildXlsxOutput(sorted);

  return {
    fileName,
    mimeType: output.mimeType,
    blob: output.blob,
    base64: output.base64
  };
}

export function triggerBlobDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

window.StockLogExport = {
  HEADERS,
  formatLocalTimestamp,
  buildExportFile,
  triggerBlobDownload
};
