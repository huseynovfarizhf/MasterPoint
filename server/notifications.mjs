import { idleTimeoutMs } from './activity.mjs';

const pushUrl = 'https://exp.host/--/api/v2/push/send';
const receiptsUrl = 'https://exp.host/--/api/v2/push/getReceipts';
const tokenPattern = /^(?:ExpoPushToken|ExponentPushToken)\[[\w-]{10,128}\]$/;
const notificationText = {
  az: 'Yeni mesajınız var.',
  en: 'You have a new message.',
  ru: 'У вас новое сообщение.',
  tr: 'Yeni bir mesajınız var.',
  'zh-Hans': '您有一条新消息。',
};
const maximumDevices = 12;
const deliveryLimit = 240;
const receiptDelay = 15 * 60_000;

export function createNotifications(db, {
  enabled = process.env.USTATAP_EXPO_PUSH_ENABLED === '1',
  accessToken = process.env.USTATAP_EXPO_ACCESS_TOKEN?.trim(),
  fetchRequest = fetch,
} = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_devices (
      device_id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      locale TEXT NOT NULL DEFAULT 'az',
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS push_devices_by_user ON push_devices(user_id);
  `);

  const devicesFor = db.prepare(`
    SELECT d.* FROM push_devices d
    JOIN users u ON u.id = d.user_id
    JOIN sessions s ON s.digest = d.session_digest
    WHERE d.user_id = ? AND s.expires_at > ? AND s.last_activity_at > ? AND u.status = 'approved' AND u.verified = 1
      AND u.role IN ('customer', 'professional') ORDER BY d.updated_at DESC LIMIT ?
  `);
  const removeToken = db.prepare('DELETE FROM push_devices WHERE device_id = ? AND token = ? AND updated_at = ?');
  const batches = [];
  const receipts = new Map();
  let active = 0;
  let receiptTimer;

  async function submit(url, body) {
    const response = await fetchRequest(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(accessToken ? { authorization: 'Bearer ' + accessToken } : {}),
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('Expo push service responded with HTTP ' + response.status);
    return (await response.json()).data;
  }

  function revokeInvalidDevice(device, result) {
    if (result?.details?.error === 'DeviceNotRegistered') {
      removeToken.run(device.device_id, device.token, device.updated_at);
    }
  }

  function planReceipts() {
    if (receiptTimer || !receipts.size) return;
    const first = receipts.values().next().value;
    receiptTimer = setTimeout(() => {
      receiptTimer = undefined;
      void checkReceipts();
    }, Math.max(0, first.dueAt - Date.now()));
    receiptTimer.unref();
  }

  async function checkReceipts() {
    const batch = [];
    for (const [id, receipt] of receipts) {
      if (batch.length >= 300 || receipt.dueAt > Date.now()) break;
      batch.push(id);
    }
    try {
      if (!batch.length) return;
      const results = await submit(receiptsUrl, { ids: batch });
      for (const id of batch) revokeInvalidDevice(receipts.get(id).device, results?.[id]);
    } catch (error) {
      console.warn('Push receipt lookup failed:', error.name);
    } finally {
      for (const id of batch) receipts.delete(id);
      planReceipts();
    }
  }

  async function deliver(userId, conversationId, authorized) {
    if (!authorized()) return;
    const now = Date.now();
    const devices = devicesFor.all(userId, now, now - idleTimeoutMs, maximumDevices);
    if (!devices.length) return;
    const tickets = await submit(pushUrl, devices.map(device => ({
      to: device.token,
      title: 'UstaTap',
      body: notificationText[device.locale] ?? notificationText.az,
      sound: 'default',
      channelId: 'messages',
      data: { type: 'chat', conversationId },
    })));
    if (!Array.isArray(tickets)) return;
    tickets.slice(0, devices.length).forEach((ticket, index) => {
      const device = devices[index];
      revokeInvalidDevice(device, ticket);
      if (ticket?.status === 'ok' && typeof ticket.id === 'string' && receipts.size < 4_000) {
        receipts.set(ticket.id, { device, dueAt: Date.now() + receiptDelay });
      }
    });
    planReceipts();
  }

  function drain() {
    while (active < 4 && batches.length) {
      const job = batches.shift();
      active++;
      void deliver(job.userId, job.conversationId, job.authorized)
        .catch(error => console.warn('Push delivery failed:', error.name))
        .finally(() => { active--; drain(); });
    }
  }

  return {
    enabled,
    register(ctx, deviceId, user, { token, locale = 'az' }) {
      if (!enabled) ctx.fail(503, 'push_unavailable');
      if (!/^[a-zA-Z0-9_-]{16,80}$/.test(deviceId)) ctx.fail(400, 'invalid_input', { field: 'deviceId' });
      if (typeof token !== 'string' || !tokenPattern.test(token)) ctx.fail(400, 'invalid_input', { field: 'token' });
      if (!Object.hasOwn(notificationText, locale)) ctx.fail(400, 'invalid_input', { field: 'locale' });

      const existing = db.prepare('SELECT user_id, device_id FROM push_devices WHERE token = ?').get(token);
      if (existing && existing.device_id !== deviceId && existing.user_id !== user.id) ctx.fail(409, 'device_registered');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (existing && existing.device_id !== deviceId) {
          db.prepare('DELETE FROM push_devices WHERE token = ? AND user_id = ?').run(token, user.id);
        }
        db.prepare(`
          INSERT INTO push_devices(device_id, token, locale, user_id, session_digest, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(device_id) DO UPDATE SET token = excluded.token, locale = excluded.locale, user_id = excluded.user_id,
            session_digest = excluded.session_digest, updated_at = excluded.updated_at
        `).run(deviceId, token, locale, user.id, ctx.digest, Date.now());
        db.prepare(`
          DELETE FROM push_devices WHERE user_id = ? AND device_id IN (
            SELECT device_id FROM push_devices WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ?
          )
        `).run(user.id, user.id, maximumDevices);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    unregister(userId, deviceId) {
      db.prepare('DELETE FROM push_devices WHERE device_id = ? AND user_id = ?').run(deviceId, userId);
    },
    message(userId, conversationId, authorized) {
      if (!enabled || batches.length >= deliveryLimit) return;
      batches.push({ userId, conversationId, authorized });
      drain();
    },
  };
}
