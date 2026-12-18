/* global Dexie */

const db = new Dexie('StockLogDB');

db.version(1).stores({
  trades: 'id, code, date, month, fingerprint, updatedAt'
});

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function buildFingerprint({ code, date, volume, pnl, roi }) {
  return `${code}_${date}_${volume}_${pnl}_${roi}`;
}

function normalizeTradeInput(input) {
  const code = String(input.code ?? '').trim();
  const name = String(input.name ?? '').trim();
  const date = String(input.date ?? '').trim();
  const volume = Math.round(Number(input.volume));
  const pnl = Math.round(Number(input.pnl));
  const roi = Number(Number(input.roi).toFixed(2));

  if (!code) throw new Error('股票代碼不得為空');
  if (!name) throw new Error('股票名稱不得為空');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('交易日期格式須為 YYYY-MM-DD');
  if (!Number.isInteger(volume) || volume <= 0) throw new Error('成交量須為正整數');
  if (!Number.isFinite(pnl)) throw new Error('損益金額格式不正確');
  if (!Number.isFinite(roi)) throw new Error('報酬率格式不正確');

  const month = date.slice(0, 7);
  const fingerprint = buildFingerprint({ code, date, volume, pnl, roi });

  return {
    code,
    name,
    date,
    month,
    volume,
    pnl,
    roi,
    fingerprint
  };
}

export async function addTrade(tradeInput) {
  const normalized = normalizeTradeInput(tradeInput);
  const now = Date.now();
  const record = {
    id: generateId(),
    ...normalized,
    createdAt: now,
    updatedAt: now
  };
  await db.trades.add(record);
  return record;
}

export async function bulkAddTrades(tradeInputs) {
  if (!Array.isArray(tradeInputs) || tradeInputs.length === 0) {
    return [];
  }
  const baseNow = Date.now();
  const records = tradeInputs.map((input, idx) => {
    const normalized = normalizeTradeInput(input);
    const ts = baseNow + idx;
    return {
      id: generateId(),
      ...normalized,
      createdAt: ts,
      updatedAt: ts
    };
  });

  await db.transaction('rw', db.trades, async () => {
    await db.trades.bulkAdd(records);
  });

  return records;
}

export async function importTradesWithDedup(rawList) {
  if (!Array.isArray(rawList)) {
    throw new Error('還原資料格式須為陣列');
  }

  return db.transaction('rw', db.trades, async () => {
    const existingRows = await db.trades.toArray();
    const existingIds = new Set(existingRows.map((r) => String(r.id)));
    const existingFps = new Set(existingRows.map((r) => String(r.fingerprint)));

    const toInsert = [];
    let skipped = 0;
    let invalid = 0;
    const now = Date.now();

    for (let i = 0; i < rawList.length; i += 1) {
      const raw = rawList[i];
      let normalized;
      try {
        normalized = normalizeTradeInput(raw || {});
      } catch {
        invalid += 1;
        continue;
      }

      const rawId = typeof raw?.id === 'string' ? raw.id.trim() : '';

      if (rawId) {
        // 帶有 id 時優先以 id 去重，保留同日同股同價位合法多筆交易
        if (existingIds.has(rawId)) {
          skipped += 1;
          continue;
        }
        const createdAt =
          typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
            ? raw.createdAt
            : now + i;
        const updatedAt =
          typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
            ? raw.updatedAt
            : createdAt;

        toInsert.push({
          id: rawId,
          ...normalized,
          createdAt,
          updatedAt
        });
        existingIds.add(rawId);
        existingFps.add(normalized.fingerprint);
      } else {
        // 無 id 時退回以 fingerprint 去重
        if (existingFps.has(normalized.fingerprint)) {
          skipped += 1;
          continue;
        }
        const newId = generateId();
        const ts = now + i;
        toInsert.push({
          id: newId,
          ...normalized,
          createdAt: ts,
          updatedAt: ts
        });
        existingIds.add(newId);
        existingFps.add(normalized.fingerprint);
      }
    }

    if (toInsert.length > 0) {
      await db.trades.bulkAdd(toInsert);
    }

    return {
      added: toInsert.length,
      skipped,
      invalid
    };
  });
}

export async function updateTrade(id, changes) {
  const existing = await db.trades.get(id);
  if (!existing) {
    throw new Error('找不到該筆交易紀錄');
  }
  const normalized = normalizeTradeInput({
    ...existing,
    ...changes
  });
  const updated = {
    ...existing,
    ...normalized,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: Date.now()
  };
  await db.trades.put(updated);
  return updated;
}

export async function deleteTrade(id) {
  await db.trades.delete(id);
}

export async function getTradesByMonth(month = 'ALL') {
  const rows =
    !month || month === 'ALL'
      ? await db.trades.toArray()
      : await db.trades.where('month').equals(month).toArray();

  return rows.sort((a, b) => {
    const dateDiff = b.date.localeCompare(a.date);
    if (dateDiff !== 0) return dateDiff;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

export async function getAvailableMonths() {
  const months = await db.trades.orderBy('month').uniqueKeys();
  return months.map(String).sort((a, b) => b.localeCompare(a));
}

export async function hasFingerprint(fp) {
  if (!fp) return false;
  const count = await db.trades.where('fingerprint').equals(fp).count();
  return count > 0;
}

export async function getTradeById(id) {
  return db.trades.get(id);
}

export { db };

// 亦掛載至全域方便除錯與後續模組存取
window.StockLogDB = {
  db,
  buildFingerprint,
  addTrade,
  bulkAddTrades,
  importTradesWithDedup,
  updateTrade,
  deleteTrade,
  getTradesByMonth,
  getAvailableMonths,
  hasFingerprint,
  getTradeById
};
