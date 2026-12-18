const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_FLASH_MODEL = 'gemini-flash-lite-latest';
const FALLBACK_FLASH_MODEL = 'gemini-flash-latest';

const MAX_IMAGE_EDGE = 1600;
const JPEG_QUALITY = 0.85;
const REQUEST_TIMEOUT_MS = 60000;

let resolvedModelName = DEFAULT_FLASH_MODEL;
// 依序嘗試最快的低思考參數（Gemini 3.x 用 thinkingLevel，Gemini 2.5 用 thinkingBudget）
const THINKING_STRATEGIES = [
  { label: 'minimal', config: { thinkingLevel: 'minimal' } },
  { label: 'low', config: { thinkingLevel: 'low' } },
  { label: 'budget-0', config: { thinkingBudget: 0 } },
  { label: 'default', config: null }
];
let cachedThinkingIndex = 0;

const OCR_PROMPT = `你是專業的台股券商 App「已實現損益」截圖辨識助手。
請從這張券商截圖中擷取每一筆交易紀錄，並只回傳純 JSON 陣列（不要附加任何說明文字或 Markdown）。

每筆物件必須包含以下 6 個欄位：
- "code": 字串，股票代碼，必須保留前導零（例如 "0050"、"00878"、"1513"）
- "name": 字串，股票名稱（例如 "中興電"、"M31"、"昇達科"）
- "date": 字串，交易日期，格式固定為 "YYYY-MM-DD"
- "volume": 正整數，成交量（股），請去除千分位逗號（例如 1,000 -> 1000）
- "pnl": 整數，損益金額，請去除千分位逗號與貨幣符號，並嚴格保留正負號（虧損必須為負數）
- "roi": 數值，報酬率百分比，請去除 "%" 符號，並嚴格保留正負號（例如 -12.53 或 6.00）

辨識規則（請嚴格遵守）：
1. 忽略「現股」、「融資」、「融券」等交易別文字，以及「均價」、「成交價」等非上述 6 欄位的數值。
2. 截圖右側常見雙行日期（例如上行 "11/16"、下行 "2026"），請務必合併為 "2026-11-16"（月與日皆補零至兩位數）。
3. 台股配色習慣為「綠負紅正」：綠色數字代表虧損（負數）、紅色數字代表獲利（正數）。請同時核對數字前的負號 "-" 與文字顏色，絕不可漏掉虧損項目的負號。
4. 同日同檔股票可能出現多筆交易（例如同一天兩筆不同損益），每一列都必須獨立輸出為一筆物件，不可合併或加總。
5. 若截圖中沒有任何交易明細，請回傳空陣列 []。`;

export class OcrError extends Error {
  constructor(message, { status = 0, code = 'OCR_ERROR', isKeyMissing = false } = {}) {
    super(message);
    this.name = 'OcrError';
    this.status = status;
    this.code = code;
    this.isKeyMissing = isKeyMissing;
  }
}

export function getStoredApiKey() {
  return (localStorage.getItem('gemini_api_key') || '').trim();
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new OcrError('無法讀取圖片檔案，請重新選取。', { code: 'FILE_READ_ERROR' }));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new OcrError('圖片格式無法解析，請確認為有效的圖片檔。', { code: 'IMAGE_DECODE_ERROR' }));
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export async function compressImageToBase64(file, maxEdge = MAX_IMAGE_EDGE, quality = JPEG_QUALITY) {
  let source;
  let origWidth;
  let origHeight;
  let shouldCloseBitmap = false;

  if (typeof createImageBitmap === 'function') {
    try {
      source = await createImageBitmap(file);
      origWidth = source.width;
      origHeight = source.height;
      shouldCloseBitmap = true;
    } catch {
      source = await loadImageElement(file);
      origWidth = source.naturalWidth || source.width;
      origHeight = source.naturalHeight || source.height;
    }
  } else {
    source = await loadImageElement(file);
    origWidth = source.naturalWidth || source.width;
    origHeight = source.naturalHeight || source.height;
  }

  let targetWidth = origWidth;
  let targetHeight = origHeight;
  const longestEdge = Math.max(origWidth, origHeight);

  if (longestEdge > maxEdge) {
    const scale = maxEdge / longestEdge;
    targetWidth = Math.max(1, Math.round(origWidth * scale));
    targetHeight = Math.max(1, Math.round(origHeight * scale));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (shouldCloseBitmap && source.close) source.close();
    throw new OcrError('瀏覽器不支援 Canvas 圖片壓縮。', { code: 'CANVAS_ERROR' });
  }

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(source, 0, 0, targetWidth, targetHeight);

  if (shouldCloseBitmap && source.close) {
    source.close();
  }

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;

  return {
    base64,
    mimeType: 'image/jpeg',
    width: targetWidth,
    height: targetHeight,
    dataUrl
  };
}

function classifyHttpError(status, detail = '') {
  const isKeyError =
    status === 403 ||
    !detail ||
    /api.?key|permission|credential|unauthenticated|forbidden/i.test(detail);

  if ((status === 400 && isKeyError) || status === 403) {
    const suffix = detail ? `（${detail}）` : '';
    return new OcrError(
      `API Key 無效或權限不足，請前往「設定」檢查您的 Gemini API Key${suffix}。`,
      { status, code: 'AUTH_ERROR' }
    );
  }
  if (status === 400) {
    return new OcrError(
      `請求參數不被模型支援（400）：${detail}`,
      { status, code: 'BAD_REQUEST' }
    );
  }
  if (status === 404) {
    const suffix = detail ? `（${detail}）` : '';
    return new OcrError(
      `指定的 Gemini 模型名稱不可用（404）${suffix}，請稍後再試。`,
      { status, code: 'MODEL_NOT_FOUND' }
    );
  }
  if (status === 429) {
    return new OcrError(
      'API 額度已達上限或請求過於頻繁（429），請稍後再試，或改用下方手動新增。',
      { status, code: 'RATE_LIMIT' }
    );
  }
  if (status === 503 || status === 500 || status === 502 || status === 504) {
    const suffix = detail ? `（${detail}）` : '';
    return new OcrError(
      `Gemini 服務目前忙碌或暫時無法連線（HTTP ${status}）${suffix}，請稍後再試。`,
      { status, code: 'SERVICE_UNAVAILABLE' }
    );
  }
  const suffix = detail ? `：${detail}` : '';
  return new OcrError(`辨識請求失敗（HTTP ${status}）${suffix}`, { status, code: 'HTTP_ERROR' });
}

function normalizeDateString(rawDate) {
  const str = String(rawDate ?? '').trim();
  const match = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (match) {
    const [, y, m, d] = match;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return str;
}

function parseNumberSafe(val) {
  if (typeof val === 'number') return val;
  const cleaned = String(val ?? '')
    .replace(/[,%$\s+]/g, '')
    .replace(/−/g, '-'); // U+2212 minus sign
  return Number(cleaned);
}

export function parseGeminiTradesJson(rawText) {
  let text = String(rawText ?? '').trim();
  if (!text) return [];

  // 清除可能意外包覆的 Markdown code fence
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OcrError('AI 回傳的資料格式無法解析，請重試或改用手動新增。', {
      code: 'PARSE_ERROR'
    });
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.trades)
      ? parsed.trades
      : null;

  if (!list) {
    throw new OcrError('AI 回傳格式非預期陣列，請重試或改用手動新增。', {
      code: 'PARSE_ERROR'
    });
  }

  return list.map((item) => {
    const code = String(item?.code ?? '').trim();
    const name = String(item?.name ?? '').trim();
    const date = normalizeDateString(item?.date);
    const rawVol = parseNumberSafe(item?.volume);
    const rawPnl = parseNumberSafe(item?.pnl);
    const rawRoi = parseNumberSafe(item?.roi);

    return {
      code,
      name,
      date,
      volume: Number.isFinite(rawVol) ? Math.abs(Math.round(rawVol)) : 0,
      pnl: Number.isFinite(rawPnl) ? Math.round(rawPnl) : 0,
      roi: Number.isFinite(rawRoi) ? Number(rawRoi.toFixed(2)) : 0
    };
  });
}

async function fetchWithTimeout(url, options = {}, { timeoutMs = REQUEST_TIMEOUT_MS, signal } = {}) {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      if (timedOut) {
        throw new OcrError('Gemini API 回應逾時（超過 60 秒），請稍後重試或改用下方手動新增。', {
          code: 'TIMEOUT'
        });
      }
      throw new OcrError('已取消截圖辨識。', { code: 'ABORTED' });
    }
    throw new OcrError('網路異常或無法連線至 Gemini 服務，請檢查網路狀態（您仍可使用下方手動新增）。', {
      code: 'NETWORK_ERROR'
    });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

async function discoverAvailableFlashModel(apiKey, excludeModel = '', signal) {
  const listUrl = `${GEMINI_API_BASE}?key=${encodeURIComponent(apiKey)}`;
  const res = await fetchWithTimeout(listUrl, { method: 'GET' }, { timeoutMs: 20000, signal });
  if (!res.ok) return null;

  const data = await res.json();
  const models = Array.isArray(data?.models) ? data.models : [];

  const candidates = models
    .filter((m) => {
      const methods = m?.supportedGenerationMethods || [];
      if (!methods.includes('generateContent')) return false;
      const name = String(m?.name || '').toLowerCase();
      if (!name.includes('gemini') || !name.includes('flash')) return false;
      if (/(tts|audio|image|embedding|live|robotics|computer-use)/i.test(name)) return false;
      return true;
    })
    .map((m) => String(m.name).replace(/^models\//, ''))
    .filter((id) => id !== excludeModel);

  if (candidates.length === 0) return null;

  // 優先選擇最新穩定版 Flash-Lite，再退回其他 Flash / preview
  candidates.sort((a, b) => {
    const score = (id) => {
      let s = 0;
      if (id === 'gemini-flash-lite-latest') s += 1000;
      if (id.includes('lite')) s += 200;
      if (!id.includes('preview') && !id.includes('exp')) s += 50;
      const ver = id.match(/gemini-(\d+(?:\.\d+)?)/);
      if (ver) s += parseFloat(ver[1]) * 10;
      return s;
    };
    return score(b) - score(a);
  });

  return candidates[0];
}

async function callGenerateContent(modelName, apiKey, requestBody, signal) {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  return fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody)
    },
    { timeoutMs: REQUEST_TIMEOUT_MS, signal }
  );
}

export async function recognizeScreenshot(file, apiKeyInput, { onStage, signal } = {}) {
  const apiKey = (apiKeyInput ?? getStoredApiKey()).trim();
  if (!apiKey) {
    throw new OcrError('尚未設定 Gemini API Key，請先至「設定」頁面填入 API Key。', {
      code: 'MISSING_API_KEY',
      isKeyMissing: true
    });
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OcrError('目前處於離線狀態，無法呼叫 AI 辨識（您仍可使用下方手動新增）。', {
      code: 'OFFLINE'
    });
  }

  if (typeof onStage === 'function') onStage('壓縮圖片中...');
  const compressed = await compressImageToBase64(file);

  const compressedKb = Math.max(1, Math.round((compressed.base64.length * 3) / 4 / 1024));

  const buildRequestBody = (thinkingCfg) => {
    const generationConfig = {
      responseMimeType: 'application/json',
      temperature: 0.1,
      maxOutputTokens: 4096
    };
    if (thinkingCfg) {
      generationConfig.thinkingConfig = thinkingCfg;
    }
    return {
      contents: [
        {
          parts: [
            { text: OCR_PROMPT },
            {
              inlineData: {
                mimeType: compressed.mimeType,
                data: compressed.base64
              }
            }
          ]
        }
      ],
      generationConfig
    };
  };

  const sendWithThinkingFallback = async (modelName) => {
    let lastRes = null;
    for (let idx = cachedThinkingIndex; idx < THINKING_STRATEGIES.length; idx += 1) {
      const strategy = THINKING_STRATEGIES[idx];
      if (typeof onStage === 'function') {
        onStage(`呼叫 ${modelName}（${compressedKb} KB，${strategy.label}）...`);
      }
      const res = await callGenerateContent(
        modelName,
        apiKey,
        buildRequestBody(strategy.config),
        signal
      );
      lastRes = res;

      if (res.status !== 400) {
        if (res.ok) cachedThinkingIndex = idx;
        return res;
      }

      // 若是 API Key 錯誤就不再重試其他 thinking 策略
      let errMsg = '';
      try {
        const cloned = res.clone();
        const errJson = await cloned.json();
        errMsg = String(errJson?.error?.message || '');
      } catch {
        // ignore
      }
      if (/api.?key|permission|credential|unauthenticated/i.test(errMsg)) {
        return res;
      }
    }
    return lastRes;
  };

  let response = await sendWithThinkingFallback(resolvedModelName);

  // 若預設模型回傳 404，自動查詢該 API Key 可用的最新 Flash 模型並重試一次
  if (response.status === 404) {
    try {
      if (typeof onStage === 'function') onStage('自動偵測可用 Flash 模型中...');
      const discovered = await discoverAvailableFlashModel(apiKey, resolvedModelName, signal);
      if (discovered && discovered !== resolvedModelName) {
        resolvedModelName = discovered;
        if (typeof onStage === 'function') onStage(`切換至 ${resolvedModelName} 重新辨識...`);
        response = await sendWithThinkingFallback(resolvedModelName);
      }
    } catch (err) {
      if (err?.code === 'ABORTED' || err?.code === 'TIMEOUT') throw err;
      // 若探索失敗則保留原始 404 回應往下處理
    }
  }

  // 若遇到暫時性忙碌（503/500/502/504），自動等待 1.5 秒並切換備援 Flash 模型重試一次
  if ([500, 502, 503, 504].includes(response.status)) {
    const backupModel =
      resolvedModelName === FALLBACK_FLASH_MODEL ? DEFAULT_FLASH_MODEL : FALLBACK_FLASH_MODEL;
    if (typeof onStage === 'function') {
      onStage(`模型忙碌（${response.status}），切換至 ${backupModel} 重試中...`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (signal?.aborted) {
      throw new OcrError('已取消截圖辨識。', { code: 'ABORTED' });
    }
    response = await sendWithThinkingFallback(backupModel);
  }

  if (!response.ok) {
    let detail = '';
    try {
      const errJson = await response.json();
      detail = errJson?.error?.message || '';
    } catch {
      // ignore json parse errors on error body
    }
    throw classifyHttpError(response.status, detail);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new OcrError('無法讀取 Gemini API 回應內容，請稍後再試。', { code: 'RESPONSE_ERROR' });
  }

  const candidateText = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p?.text || '')
    .join('')
    .trim();

  if (!candidateText) {
    const finishReason = data?.candidates?.[0]?.finishReason;
    throw new OcrError(
      finishReason ? `AI 未回傳辨識結果（原因：${finishReason}），請更換清晰截圖再試。` : 'AI 未回傳任何辨識結果，請確認截圖內容是否清晰。',
      { code: 'EMPTY_RESPONSE' }
    );
  }

  return parseGeminiTradesJson(candidateText);
}

export async function recognizeScreenshotsBatch(files, { apiKey, onProgress, signal } = {}) {
  const key = (apiKey ?? getStoredApiKey()).trim();
  if (!key) {
    throw new OcrError('尚未設定 Gemini API Key，請先至「設定」頁面填入 API Key。', {
      code: 'MISSING_API_KEY',
      isKeyMissing: true
    });
  }

  if (!files || files.length === 0) {
    throw new OcrError('請先選取至少一張券商截圖。', { code: 'NO_FILES' });
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OcrError('目前處於離線狀態，無法進行 AI 截圖辨識（您仍可使用下方手動新增）。', {
      code: 'OFFLINE'
    });
  }

  const allTrades = [];
  const failedFiles = [];
  const total = files.length;

  // 逐張依序呼叫，避免觸發免費額度 429 速率限制，並提供局部容錯
  for (let i = 0; i < total; i += 1) {
    const file = files[i];
    const notify = (stage) => {
      if (typeof onProgress === 'function') {
        onProgress({
          current: i + 1,
          total,
          fileName: file.name,
          stage
        });
      }
    };
    notify('準備辨識...');
    try {
      const items = await recognizeScreenshot(file, key, {
        onStage: notify,
        signal
      });
      items.forEach((item) => {
        allTrades.push({
          ...item,
          sourceFile: file.name
        });
      });
    } catch (err) {
      const errCode = err?.code || '';
      // 致命或使用者主動取消錯誤直接中斷
      if (['ABORTED', 'MISSING_API_KEY', 'AUTH_ERROR', 'OFFLINE'].includes(errCode)) {
        throw err;
      }

      const errMsg = err?.message || '辨識失敗';
      // 遇到 429 額度限制時，標記本張與後續尚未處理的檔案並保留前面已辨識結果
      if (errCode === 'RATE_LIMIT') {
        for (let j = i; j < total; j += 1) {
          failedFiles.push({
            fileName: files[j].name,
            message: errMsg
          });
        }
        break;
      }

      // 其他單張錯誤（逾時、解析失敗、503 等）記錄後繼續下一張
      failedFiles.push({
        fileName: file.name,
        message: errMsg
      });
    }
  }

  return {
    trades: allTrades,
    imageCount: total,
    failedFiles
  };
}

window.StockLogOCR = {
  OcrError,
  getStoredApiKey,
  compressImageToBase64,
  parseGeminiTradesJson,
  recognizeScreenshot,
  recognizeScreenshotsBatch
};
