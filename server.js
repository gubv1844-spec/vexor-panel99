// ============================================
// Vexor Panel99 - GitHub as Database (Stable + Persistent Global Stats)
// ============================================
const express = require('express');
const path = require('path');
const app = express();

app.use(express.json({ limit: '2mb' }));

// ---------- กันเซิร์ฟเวอร์แครช ----------
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('Unhandled Rejection:', err);
});

// ---------- ตั้งค่า GitHub ----------
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const GITHUB_OWNER = (process.env.GITHUB_OWNER || '').trim();
const GITHUB_REPO  = (process.env.GITHUB_REPO || 'vexor-panel99').trim();
const DB_PATH      = 'db.json';
const BRANCH       = (process.env.GITHUB_BRANCH || 'main').trim();

const ghHeaders = () => ({
  'Authorization': `Bearer ${GITHUB_TOKEN}`,
  'Accept': 'application/vnd.github+json',
  'User-Agent': 'vexor-panel99',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-cache'
});

// ---------- โหลด db.json จาก GitHub ----------
async function loadDB() {
  if (!GITHUB_TOKEN || !GITHUB_OWNER) {
    throw new Error('ยังไม่ได้ตั้งค่า GITHUB_TOKEN หรือ GITHUB_OWNER บน Render');
  }

  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${DB_PATH}?ref=${BRANCH}&t=${Date.now()}`;
  const res = await fetch(url, { headers: ghHeaders() });

  if (res.status === 404) {
    return {
      db: {
        keys: [],
        ips: {},
        global: { totalRunners: 0, totalRuns: 0, createdAt: Date.now() }
      },
      sha: null
    };
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub loadDB error ${res.status}: ${text}`);
  }

  const data = await res.json();
  const content = Buffer.from(data.content, 'base64').toString('utf8');
  let db;
  try {
    db = JSON.parse(content);
  } catch {
    db = { keys: [], ips: {}, global: { totalRunners: 0, totalRuns: 0 } };
  }

  if (!db.keys) db.keys = [];
  if (!db.ips) db.ips = {};

  // ---------- Migration: แปลงข้อมูลเดิมให้รองรับสถิติถาวร ----------
  let orderCounter = 0;
  let sumRuns = 0;
  for (const [ip, d] of Object.entries(db.ips)) {
    orderCounter++;
    if (!d.firstSeen) d.firstSeen = d.lastSeen || Date.now();
    if (!d.order) d.order = orderCounter;
    if (typeof d.count !== 'number') d.count = 0;
    sumRuns += d.count;
  }

  if (!db.global) {
    db.global = {
      totalRunners: Object.keys(db.ips).length,
      totalRuns: sumRuns,
      createdAt: Date.now()
    };
  } else {
    if (typeof db.global.totalRunners !== 'number') db.global.totalRunners = Object.keys(db.ips).length;
    if (typeof db.global.totalRuns !== 'number') db.global.totalRuns = sumRuns;
  }

  // จำนวนผู้ใช้สะสม = จำนวน IP ทั้งหมดที่เคยรัน (ไม่มีวันลด)
  db.global.totalRunners = Object.keys(db.ips).length;

  return { db, sha: data.sha };
}

// ---------- บันทึก db.json กลับ GitHub ----------
async function saveDB(db, sha) {
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${DB_PATH}`;
  const body = {
    message: 'update db ' + new Date().toISOString(),
    content: Buffer.from(JSON.stringify(db, null, 2)).toString('base64'),
    branch: BRANCH
  };
  if (sha) body.sha = sha;

  const res = await fetch(url, {
    method: 'PUT',
    headers: ghHeaders(),
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub saveDB error ${res.status}: ${text}`);
  }
}

// ---------- ล็อกอิน Vexor / Vexor ----------
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (username === 'Vexor' && password === 'Vexor') {
    res.json({ ok: true, token: 'vexor-admin' });
  } else {
    res.status(401).json({ ok: false, error: 'ชื่อหรือรหัสไม่ถูกต้อง' });
  }
});

function auth(req, res, next) {
  if (req.headers['authorization'] === 'vexor-admin') next();
  else res.status(401).json({ ok: false, error: 'Unauthorized' });
}

// ---------- สร้างคีย์ ----------
app.post('/api/keys/create', auth, async (req, res) => {
  try {
    const { days, count } = req.body;
    const { db, sha } = await loadDB();
    const created = [];

    for (let i = 0; i < Number(count || 1); i++) {
      let key;
      do {
        key = 'VX-' + Math.random().toString(36).slice(2, 10).toUpperCase()
                  + '-' + Math.random().toString(36).slice(2, 10).toUpperCase();
      } while (db.keys.some(k => k.key === key));

      db.keys.push({
        key,
        days: Number(days || 1),
        createdAt: Date.now(),
        activated: false,
        activatedAt: null,
        expiresAt: null,
        lockedIp: null,
        ipHistory: []
      });
      created.push(key);
    }

    await saveDB(db, sha);
    res.json({ ok: true, keys: created });
  } catch (e) {
    console.error('create keys error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- ดูคีย์ทั้งหมด ----------
app.get('/api/keys', auth, async (req, res) => {
  try {
    const { db } = await loadDB();
    const now = Date.now();
    const keys = db.keys.map(k => ({
      ...k,
      remainingMs: k.expiresAt ? Math.max(0, k.expiresAt - now) : null
    }));
    res.json({ ok: true, keys });
  } catch (e) {
    console.error('get keys error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- ลบคีย์ ----------
app.delete('/api/keys/:key', auth, async (req, res) => {
  try {
    const { db, sha } = await loadDB();
    db.keys = db.keys.filter(k => k.key !== req.params.key);
    await saveDB(db, sha);
    res.json({ ok: true });
  } catch (e) {
    console.error('delete key error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ============================================
// ระบบ IP + ตัวนับเวลา + สถิติถาวร (ฝั่งสคริปต์เรียก)
// ============================================
app.post('/api/script/check', async (req, res) => {
  try {
    const { key, ip, type } = req.body || {};
    if (!key || !ip) {
      return res.status(400).json({ ok: false, error: 'Missing key or ip' });
    }

    const isHeartbeat = type === 'heartbeat';

    const { db, sha } = await loadDB();
    const k = db.keys.find(x => x.key === key);
    if (!k) return res.json({ ok: false, error: 'ไม่พบคีย์นี้' });

    const now = Date.now();

    // ตรวจสอบคีย์ก่อน (ยังไม่บันทึกสถิติถ้าคีย์ไม่ผ่าน)
    if (!k.activated) {
      k.activated = true;
      k.activatedAt = now;
      k.expiresAt = now + k.days * 86400000;
      k.lockedIp = ip;
      k.ipHistory = k.ipHistory || [];
      k.ipHistory.push(ip);
    } else {
      if (k.lockedIp !== ip) {
        return res.json({
          ok: false,
          error: 'คีย์ถูกล็อกกับ IP อื่น',
          lockedIp: k.lockedIp
        });
      }
      if (now > k.expiresAt) {
        return res.json({ ok: false, error: 'คีย์หมดอายุแล้ว' });
      }
    }

    // ---------- บันทึก IP และสถิติถาวร ----------
    let ipObj = db.ips[ip];
    if (!ipObj) {
      ipObj = {
        firstSeen: now,
        lastSeen: now,
        count: 0,
        order: Object.keys(db.ips).length + 1
      };
      db.ips[ip] = ipObj;
    }

    if (!ipObj.firstSeen) ipObj.firstSeen = now;
    if (!ipObj.order) ipObj.order = Object.keys(db.ips).length;
    if (typeof ipObj.count !== 'number') ipObj.count = 0;

    // นับจำนวนครั้งเฉพาะตอนเริ่มรัน (start) หรือถ้ายังไม่เคยนับเลย
    // heartbeat ใช้แค่อัปเดตสถานะออนไลน์ ไม่เป่าจำนวนครั้ง
    if (!isHeartbeat || ipObj.count === 0) {
      ipObj.count += 1;
      db.global.totalRuns = (db.global.totalRuns || 0) + 1;
    }

    ipObj.lastSeen = now;

    // อัปเดตจำนวนผู้ใช้สะสมถาวร = จำนวน IP ทั้งหมดที่เคยรัน
    db.global.totalRunners = Object.keys(db.ips).length;

    await saveDB(db, sha);

    res.json({
      ok: true,
      status: k.activated ? 'active' : 'activated',
      lockedIp: k.lockedIp,
      remainingMs: Math.max(0, k.expiresAt - now),
      globalTotalRunners: db.global.totalRunners,
      globalTotalRuns: db.global.totalRuns,
      ipRunCount: ipObj.count,
      ipOrder: ipObj.order
    });
  } catch (e) {
    console.error('script check error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- สถิติสด + สถิติถาวรทั้งหมด ----------
app.get('/api/stats', auth, async (req, res) => {
  try {
    const { db } = await loadDB();
    const now = Date.now();

    const allIps = Object.entries(db.ips || {}).map(([ip, d]) => ({
      ip,
      count: d.count || 0,
      firstSeen: d.firstSeen || d.lastSeen || 0,
      lastSeen: d.lastSeen || 0,
      order: d.order || 0,
      online: (now - (d.lastSeen || 0)) < 60000
    })).sort((a, b) => (a.order || 999999) - (b.order || 999999));

    const activeIps = allIps
      .filter(x => x.online)
      .map(x => ({ ip: x.ip, lastSeen: x.lastSeen, count: x.count, order: x.order }));

    res.json({
      ok: true,
      activeIps,
      allIps,
      totalRunners: Object.keys(db.ips || {}).length,   // ผู้ใช้/IP ทั้งหมดที่เคยรัน (ถาวร)
      totalRuns: db.global.totalRuns || 0,               // จำนวนครั้งที่รันรวม (ถาวร)
      totalKeys: (db.keys || []).length,
      totalUsers: activeIps.length,                      // ออนไลน์ตอนนี้
      serverTime: now
    });
  } catch (e) {
    console.error('stats error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- Health Check ----------
app.get('/health', (req, res) => {
  res.status(200).json({ ok: true, status: 'alive', time: Date.now() });
});

// ---------- หน้าเว็บหลัก ----------
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'panel.html'));
});
app.get('/panel.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'panel.html'));
});

// ---------- เริ่มเซิร์ฟเวอร์ ----------
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`✅ Vexor Panel99 on port ${PORT}`);
});
