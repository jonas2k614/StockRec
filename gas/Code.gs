/**
 * StockLog PWA — Google Apps Script 雲端收檔腳本 (gas/Code.gs)
 * 安全最小權限版：僅使用 drive.file 權限（只存取本腳本建立的資料夾與檔案，不開放整個雲端硬碟）
 *
 * 部署步驟：
 * 1. 前往 https://script.google.com/ 建立新專案，貼上本檔案全部程式碼並儲存。
 * 2. 點左側「專案設定（齒輪）」→ 勾選「在編輯器中顯示『appsscript.json』資訊清單檔案」。
 * 3. 回到編輯器打開 appsscript.json，確認 oauthScopes 為：
 *    "oauthScopes": [
 *      "https://www.googleapis.com/auth/drive.file",
 *      "https://www.googleapis.com/auth/script.external_request"
 *    ]
 * 4. 儲存後，上方選單選「authorizeDrive」按「執行」完成授權。
 * 5. （建議安全性設定）在「專案設定 ＞ 指令碼屬性」新增屬性：
 *    屬性名稱填 SYNC_SECRET，值填入自訂密鑰（須與 StockLog PWA 設定頁的 Sync Secret 一致）。
 * 6. 點右上角「部署」→「新增部署作業」（或「管理部署作業」建立新版本）→ 類型選「網頁應用程式」：
 *    「執行身分」選「我」，「誰可以存取」選「所有人」。
 * 7. 複製網頁應用程式網址（/exec）貼至 StockLog PWA 設定頁。
 */

var DRIVE_API_FILES = 'https://www.googleapis.com/drive/v3/files';
var DRIVE_UPLOAD_FILES = 'https://www.googleapis.com/upload/drive/v3/files';

/**
 * 首次授權用：在編輯器上方選單選擇「authorizeDrive」並點「執行」
 */
function authorizeDrive() {
  var folder = getOrCreateFolder_('StockTradeLogs');
  Logger.log('Drive (drive.file) 授權成功，資料夾：' + folder.name + ' (ID: ' + folder.id + ')');
}

function driveFetchJson_(url, options) {
  var token = ScriptApp.getOAuthToken();
  var opts = options || {};
  opts.headers = opts.headers || {};
  opts.headers.Authorization = 'Bearer ' + token;
  opts.muteHttpExceptions = true;

  var res = UrlFetchApp.fetch(url, opts);
  var code = res.getResponseCode();
  var text = res.getContentText();
  var data = {};

  try {
    data = text ? JSON.parse(text) : {};
  } catch (e) {
    data = { raw: text };
  }

  if (code < 200 || code >= 300) {
    var msg = (data && data.error && data.error.message) ? data.error.message : ('HTTP ' + code + ': ' + text);
    throw new Error('Drive API 錯誤：' + msg);
  }
  return data;
}

function escapeDriveQuery_(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function getOrCreateFolder_(folderName) {
  var name = (folderName || 'StockTradeLogs').toString().trim() || 'StockTradeLogs';
  var propKey = 'FOLDER_ID_' + name;
  var props = PropertiesService.getScriptProperties();

  // 1. 先檢查快取的資料夾 ID 是否仍存在且未被刪除
  var cachedId = props.getProperty(propKey);
  if (cachedId) {
    try {
      var existing = driveFetchJson_(
        DRIVE_API_FILES + '/' + encodeURIComponent(cachedId) + '?fields=id,name,trashed',
        { method: 'get' }
      );
      if (existing && existing.id && !existing.trashed) {
        return { id: existing.id, name: existing.name || name };
      }
    } catch (e) {
      // 快取 ID 失效或已刪除，改走查詢／重建流程
    }
  }

  // 2. 查詢本腳本曾建立過的同名資料夾（drive.file 僅可見本腳本建立之項目）
  var q = "name = '" + escapeDriveQuery_(name) + "' and mimeType = 'application/vnd.google-apps.folder' and trashed = false";
  var searchUrl = DRIVE_API_FILES + '?q=' + encodeURIComponent(q) + '&fields=files(id,name)&pageSize=1';
  var searchRes = driveFetchJson_(searchUrl, { method: 'get' });
  if (searchRes.files && searchRes.files.length > 0) {
    var found = searchRes.files[0];
    props.setProperty(propKey, found.id);
    return { id: found.id, name: found.name || name };
  }

  // 3. 建立新資料夾於雲端硬碟根目錄
  var created = driveFetchJson_(DRIVE_API_FILES + '?fields=id,name', {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    payload: JSON.stringify({
      name: name,
      mimeType: 'application/vnd.google-apps.folder'
    })
  });

  props.setProperty(propKey, created.id);
  return { id: created.id, name: created.name || name };
}

function uploadBase64File_(folderId, fileName, mimeType, base64Data) {
  var boundary = 'stocklog_boundary_' + new Date().getTime();
  var metadata = {
    name: fileName,
    parents: [folderId]
  };

  // 使用 Drive REST API multipart/related + base64 編碼直接建立新檔（不覆蓋舊檔）
  var body =
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: ' + mimeType + '\r\n' +
    'Content-Transfer-Encoding: base64\r\n\r\n' +
    base64Data + '\r\n' +
    '--' + boundary + '--';

  var uploadUrl = DRIVE_UPLOAD_FILES + '?uploadType=multipart&fields=id,name,webViewLink';
  return driveFetchJson_(uploadUrl, {
    method: 'post',
    contentType: 'multipart/related; boundary=' + boundary,
    payload: body
  });
}

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ status: 'error', message: '缺少請求內容 (postData.contents)' });
    }

    var body = JSON.parse(e.postData.contents);

    // 若 GAS 指令碼屬性有設定 SYNC_SECRET，強制驗證請求密鑰
    var expectedSecret = PropertiesService.getScriptProperties().getProperty('SYNC_SECRET');
    if (expectedSecret && String(expectedSecret).trim() !== '') {
      var providedSecret = String(body.secret || '').trim();
      if (providedSecret !== String(expectedSecret).trim()) {
        return jsonResponse_({
          status: 'error',
          message: '同步密鑰驗證失敗，請檢查設定頁的 Sync Secret'
        });
      }
    }

    var action = body.action;
    var folderName = (body.folderName || 'StockTradeLogs').toString().trim() || 'StockTradeLogs';

    if (action === 'ping') {
      var pingFolder = getOrCreateFolder_(folderName);
      return jsonResponse_({
        status: 'ok',
        message: '連線成功',
        folderName: pingFolder.name
      });
    }

    if (action === 'uploadFile') {
      var fileName = (body.fileName || '').toString().trim();
      var mimeType = (body.mimeType || 'application/octet-stream').toString().trim();
      var base64Data = (body.base64Data || '').toString();

      if (!fileName) {
        return jsonResponse_({ status: 'error', message: '缺少 fileName 參數' });
      }
      if (!base64Data) {
        return jsonResponse_({ status: 'error', message: '缺少 base64Data 參數' });
      }

      var folder = getOrCreateFolder_(folderName);
      var uploaded = uploadBase64File_(folder.id, fileName, mimeType, base64Data);
      var fileUrl = uploaded.webViewLink || ('https://drive.google.com/file/d/' + uploaded.id + '/view');

      return jsonResponse_({
        status: 'ok',
        fileName: uploaded.name || fileName,
        fileUrl: fileUrl,
        uploadedAt: new Date().toISOString()
      });
    }

    return jsonResponse_({ status: 'error', message: '不支援的 action：' + action });
  } catch (err) {
    return jsonResponse_({
      status: 'error',
      message: err && err.message ? err.message : String(err)
    });
  }
}
