# SPEC.md — 股票交易截圖紀錄與匯出 PWA (`StockLog PWA`)

## 1. 專案目標與排除範圍 (Scope & Non-Goals)

### 專案目標 (Scope)
- **單手友善的月度紀錄工具**：專為 Android 手機設計，每月定期上傳一張或多張券商 App「已實現損益」截圖，快速轉為結構化交易明細。
- **高準確度截圖辨識與人工校對**：透過 Gemini Vision API 解析雙行排版截圖，自動合併跨行日期 (`YYYY-MM-DD`) 與正負號，並提供列表供人工微調修正。
- **嚴格欄位匯出**：支援一鍵匯出 `.xlsx`（Excel）或 `.csv`（含 UTF-8 BOM 防亂碼），欄位固定依序為：`股票代碼`、`股票名稱`、`交易日期`、`成交量`、`損益`、`報酬率`。
- **雲端硬碟上傳**：透過 Google Apps Script Web App，支援「手動一鍵上傳」或「儲存／匯出時自動上傳」檔案至指定 Google Drive 資料夾。
- **離線可用與本機保存**：歷史月份紀錄存於本機 IndexedDB，無網路時仍可查閱、手動新增與本機匯出。

### 排除範圍 (Non-Goals)
- 不串接券商即時報價、即時看盤或自動下單 API。
- 不做複雜的技術線圖、資產配置圓餅圖或稅費精算（均價與交易別「現股」不列入匯出欄位）。
- 不建立帳號登入系統或自架後端伺服器。
- 不使用 React、Vite、npm 等需編譯的前端框架。

---

## 2. 技術堆疊與檔案結構

### 技術堆疊
- **前端核心**：Vanilla HTML5 / CSS3 / ES6 JavaScript + PWA (`manifest.json`, `sw.js`)。
- **輕量 CDN 函式庫**：
  - `Dexie.js`：封裝 IndexedDB，儲存本機歷史交易紀錄與批次紀錄。
  - `SheetJS (xlsx.full.min.js)`：前端產生 `.xlsx` 與 `.csv` 檔案（同時可轉 Base64 供上傳 Drive）。
- **圖片辨識引擎**：Gemini API (`gemini-2.5-flash`，前端 `fetch` 直連，API Key 儲存於 `localStorage`，支援手動新增作為離線／額度耗盡降級方案）。
- **雲端上傳服務**：Google Apps Script (`gas/Code.gs`) 部署為 Web App，將檔案寫入 Google Drive 指定資料夾。
- **部署目標**：GitHub Pages（所有靜態資源一律使用 `./` 相對路徑）。

### 檔案結構
```text
/
├── index.html          # 單頁式手機優先介面（上傳辨識 / 歷史查詢 / 設定）
├── style.css           # 深色模式為主、單手底部導覽列與大觸控按鈕樣式
├── app.js              # 主流程控制、UI 渲染、校對表單、匯出觸發
├── db.js               # Dexie.js 資料庫定義、CRUD、防重複匯入指紋比對
├── ocr.js              # 圖片壓縮、Gemini Vision API 呼叫、JSON 解析與錯誤降級
├── export.js           # SheetJS 產生 .xlsx / .csv 檔案下載與 Base64 編碼
├── sync.js             # 呼叫 Google Apps Script 上傳檔案至 Google Drive
├── manifest.json       # PWA 設定檔（相對路徑 ./）
├── sw.js               # Service Worker（靜態資源快取與版本控管）
├── icons/              # PWA 圖示 (192x192, 512x512)
└── gas/
    └── Code.gs         # Google Apps Script 雲端硬碟收檔腳本（部署參考檔）