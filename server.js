// ============================================
// Vexor Panel99 - GitHub as Database
// ไฟล์นี้ = ฐานข้อมูล + ระบบ IP + ตัวนับเวลา + API
// ============================================
const express = require('express');
const { Octokit } = require('@octokit/rest');
const app = express();

app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

// ---------- ตั้งค่า GitHub ----------
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_OWNER = process.env.GITHUB_OWNER;
const GITHUB_REPO  = process.env.GITHUB_REPO || 'vexor-panel99';
const DB_PATH      = 'db.json';
const BRANCH       = process.env.GITHUB_BRANCH || 'main';

const octokit = new Octokit({ auth: GITHUB_TOKEN });

// ---------- โหลด db.json จาก GitHub ----------
async function loadDB() {
  try {
    const { data } = await octokit.repos.getContent({
      owner: GITHUB_OWNER, repo: GITHUB_REPO,
      path: DB_PATH, ref: BRANCH
    });
    const content = Buffer.from(data.content, 'base64').toString('utf8');
    return { db: JSON.parse(content), sha: data.sha };
  } catch (e) {
    if (e.status === 404) return { db: { keys: [], ips: {} }, sha: null };
    throw e;
  }
}

// ---------- บันทึก db.json กลับ GitHub ----------
async function saveDB(db, sha) {
  await octokit.repos.createOrUpdateFileContents({
    owner: GITHUB_OWNER, repo: GITHUB_REPO,
    path: DB_PATH, branch: BRANCH,
    message: 'update db ' + new Date().toISOString(),
    content: Buffer.from(JSON.stringify(db, null, 2)).toString('base64'),
    sha: sha || undefined
  });
}

// ---------- ล็อกอิน Vexor / Vexor ----------
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (username === 'Vexor' && password === 'Vexor')
    res.json({ ok: true, token: 'vexor-admin' });
  else
    res.status(401).json({ ok: false, error: 'ชื่อหรือรหัสไม่ถูกต้อง' });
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
    for (let i = 0; i < count; i++) {
      let key;
      do {
        key = 'VX-' + Math.random().toString(36).slice(2, 10).toUpperCase()
                  + '-' + Math.random().toString(36).slice(2, 10).toUpperCase();
      } while (db.keys.some(k => k.key === key));
      db.keys.push({
        key,
        days: Number(days),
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
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ============================================
// ระบบ IP + ตัวนับเวลา
// ============================================
app.post('/api/script/check', async (req, res) => {
  try {
    const { key, ip } = req.body;
    if (!key || !ip) return res.status(400).json({ ok: false, error: 'Missing' });

    const { db, sha } = await loadDB();
    const k = db.keys.find(x => x.key === key);
    if (!k) return res.json({ ok: false, error: 'ไม่พบคีย์นี้' });

    if (!k.activated) {
      k.activated = true;
      k.activatedAt = Date.now();
      k.expiresAt = Date.now() + k.days * 86400000;
      k.lockedIp = ip;
      k.ipHistory.push(ip);
      if (!db.ips[ip]) db.ips[ip] = { lastSeen: 0, count: 0 };
      db.ips[ip].lastSeen = Date.now();
      db.ips[ip].count++;
      await saveDB(db, sha);
      return res.json({
        ok: true,
        status: 'activated',
        lockedIp: ip,
        remainingMs: k.expiresAt - Date.now()
      });
    }

    if (k.lockedIp !== ip)
      return res.json({
        ok: false,
        error: 'คีย์ถูกล็อกกับ IP อื่น',
        lockedIp: k.lockedIp
      });

    if (Date.now() > k.expiresAt)
      return res.json({ ok: false, error: 'คีย์หมดอายุแล้ว' });

    if (!db.ips[ip]) db.ips[ip] = { lastSeen: 0, count: 0 };
    db.ips[ip].lastSeen = Date.now();
    db.ips[ip].count++;
    await saveDB(db, sha);

    res.json({
      ok: true,
      status: 'active',
      lockedIp: k.lockedIp,
      remainingMs: k.expiresAt - Date.now()
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- สถิติสด ----------
app.get('/api/stats', auth, async (req, res) => {
  try {
    const { db } = await loadDB();
    const now = Date.now();
    const activeIps = [];
    for (const [ip, d] of Object.entries(db.ips)) {
      if (now - d.lastSeen < 60000)
        activeIps.push({ ip, lastSeen: d.lastSeen, count: d.count });
    }
    res.json({
      ok: true,
      activeIps,
      totalUsers: activeIps.length,
      serverTime: now
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- หน้าแรก ----------
app.get('/', (req, res) =>
  res.sendFile(__dirname + '/public/panel.html'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('✅ Vexor Panel99 on port ' + PORT));
