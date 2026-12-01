import { app, net } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getDb } from '../db';

const UPLOAD_URL = 'https://csvpos.thaainetwork.com/upload_db.php';
const UPLOAD_SECRET = 'Sengai@2026SyncKey';
const ONE_HOUR_MS = 60 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;
let isSyncing = false;

function isWithinAllowedHours(): boolean {
  // Check local system time (or Asia/Kolkata) between 07:00 and 23:30
  const now = new Date();
  const istString = now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour12: false });
  const timePart = istString.split(', ')[1] || '00:00:00';
  const [hh, mm] = timePart.split(':').map(Number);
  const totalMinutes = hh * 60 + mm;

  const startMinutes = 7 * 60;       // 07:00 AM (420)
  const endMinutes = 23 * 60 + 30;   // 11:30 PM (1410)
  return totalMinutes >= startMinutes && totalMinutes <= endMinutes;
}

export async function syncDbToLive(reason: 'hourly' | 'checkout_all' | 'manual' = 'manual'): Promise<{ ok: boolean; message: string }> {
  if (isSyncing) {
    return { ok: false, message: 'Sync already in progress' };
  }

  // For scheduled hourly syncs, enforce 7:00 AM - 11:30 PM window
  if (reason === 'hourly' && !isWithinAllowedHours()) {
    console.log('[DBLiveSync] Outside 7:00 AM - 11:30 PM window, skipping.');
    return { ok: false, message: 'Outside scheduled hours' };
  }

  // Skip if no internet connection
  if (!net.isOnline()) {
    console.log(`[DBLiveSync] Offline, skipping (${reason}).`);
    return { ok: false, message: 'No internet connection' };
  }

  isSyncing = true;
  const tempDbPath = path.join(os.tmpdir(), `flo_live_sync_${Date.now()}.db`);

  try {
    const db = getDb();
    // Create a clean, WAL-merged standalone SQLite copy without blocking POS
    const escapedPath = tempDbPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedPath}';`);

    const fileBuffer = fs.readFileSync(tempDbPath);
    const formData = new FormData();
    formData.append('db', new Blob([fileBuffer], { type: 'application/x-sqlite3' }), 'flo.db');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    const response = await fetch(UPLOAD_URL, {
      method: 'POST',
      headers: {
        'X-Sync-Key': UPLOAD_SECRET,
      },
      body: formData,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
      throw new Error(result.error || `HTTP ${response.status}`);
    }

    console.log(`[DBLiveSync] Success (${reason}) at ${new Date().toLocaleTimeString()}`);
    return { ok: true, message: 'Database synced to live server' };
  } catch (err: any) {
    console.warn(`[DBLiveSync] Failed/Skipped (${reason}):`, err?.message || err);
    return { ok: false, message: err?.message || 'Sync failed' };
  } finally {
    isSyncing = false;
    try {
      if (fs.existsSync(tempDbPath)) fs.unlinkSync(tempDbPath);
    } catch {}
  }
}

export function startDbLiveSync(): void {
  if (timer) clearInterval(timer);
  console.log('[DBLiveSync] Scheduled hourly sync (7:00 AM - 11:30 PM IST)');
  timer = setInterval(() => {
    syncDbToLive('hourly').catch(() => {});
  }, ONE_HOUR_MS);
}

export function stopDbLiveSync(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
