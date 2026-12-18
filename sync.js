const SYNC_TIMEOUT_MS = 30000;

export class SyncError extends Error {
  constructor(message, { code = 'SYNC_ERROR', isUrlMissing = false } = {}) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.isUrlMissing = isUrlMissing;
  }
}

export function getSyncConfig() {
  return {
    gasUrl: (localStorage.getItem('gas_webapp_url') || '').trim(),
    syncSecret: (localStorage.getItem('sync_secret') || '').trim(),
    folderName: (localStorage.getItem('drive_folder_name') || 'StockTradeLogs').trim() || 'StockTradeLogs',
    defaultExportFormat: localStorage.getItem('default_export_format') === 'csv' ? 'csv' : 'xlsx',
    autoUploadDrive: localStorage.getItem('auto_upload_drive') === 'true'
  };
}

async function postToGas(gasUrl, payload, syncSecret = '') {
  const url = (gasUrl || '').trim();
  if (!url) {
    throw new SyncError('尚未設定 Apps Script Web App 網址，請先前往「設定」填入。', {
      code: 'MISSING_URL',
      isUrlMissing: true
    });
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new SyncError('目前處於離線狀態，無法連線至 Google Drive。', {
      code: 'OFFLINE'
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);

  const requestPayload = {
    ...payload,
    secret: String(syncSecret || '').trim()
  };

  let response;
  try {
    // 一律使用 text/plain;charset=utf-8 避免觸發瀏覽器 CORS preflight 失敗
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(requestPayload),
      signal: controller.signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new SyncError('Google Drive 連線逾時，請稍後再試。', { code: 'TIMEOUT' });
    }
    throw new SyncError('無法連線至 Apps Script Web App，請確認網址正確且已部署為「所有人可存取」。', {
      code: 'NETWORK_ERROR'
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new SyncError(`Apps Script 回應異常（HTTP ${response.status}），請檢查部署權限。`, {
      code: 'HTTP_ERROR'
    });
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new SyncError('Apps Script 回傳非預期格式，請確認已正確部署 gas/Code.gs。', {
      code: 'PARSE_ERROR'
    });
  }

  if (data?.status !== 'ok') {
    throw new SyncError(data?.message || '雲端操作失敗，請稍後再試。', {
      code: 'GAS_ERROR'
    });
  }

  return data;
}

export async function pingDriveConnection(overrideConfig = {}) {
  const cfg = { ...getSyncConfig(), ...overrideConfig };
  return postToGas(
    cfg.gasUrl,
    {
      action: 'ping',
      folderName: cfg.folderName
    },
    cfg.syncSecret
  );
}

export async function uploadFileToDrive({ fileName, mimeType, base64 }, overrideConfig = {}) {
  const cfg = { ...getSyncConfig(), ...overrideConfig };
  return postToGas(
    cfg.gasUrl,
    {
      action: 'uploadFile',
      folderName: cfg.folderName,
      fileName,
      mimeType,
      base64Data: base64
    },
    cfg.syncSecret
  );
}

window.StockLogSync = {
  SyncError,
  getSyncConfig,
  pingDriveConnection,
  uploadFileToDrive
};
