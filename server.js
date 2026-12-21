import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import {
  DEFAULT_CFG,
  calcBasePrice,
  getCrashProb,
  getPayoutRatio,
} from './shared/engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const CFG = DEFAULT_CFG;
const START_BALANCE = 3000;

const DEFAULT_ROOMS = [
  { id: 'arena-main', name: 'Main Arena • ฿1,000', initialPot: 1000 },
  { id: 'arena-high', name: 'High Roller • ฿5,000', initialPot: 5000 },
];

function secureRandom() {
  return crypto.randomInt(0, 1_000_000) / 1_000_000;
}

function makeEventId(tsMs) {
  const rev = String(Math.max(0, 9_999_999_999_999 - tsMs)).padStart(13, '0');
  return `${rev}_${crypto.randomBytes(3).toString('hex')}`;
}

function makeFreshRoom(id, name, initialPot = CFG.INITIAL_POT, now = Date.now()) {
  const basePrice = calcBasePrice(initialPot, CFG);
  return {
    id,
    name,
    roundId: 1,
    pot: initialPot,
    nextSeed: 0,
    basePrice,
    price: basePrice,
    endsAtMs: 0,
    hardCapAtMs: 0,
    globalCdUntilMs: 0,
    roundStartedAtMs: 0,
    leaderUid: '',
    leaderName: '',
    totalPresses: 0,
    totalShares: 0,
    profitPerShare: 0,
    houseRake: 0,
    totalVolume: 0,
    crashes: 0,
    status: 'WAITING',
    participants: {},
    potHistory: [initialPot],
    lastOutcomeTitle: 'พร้อมลุยแล้ว!',
    lastOutcomeSub: 'กดปุ่มแดงเพื่อเปิดรอบแรกของห้องนี้',
    lastOutcomeType: 'info',
    intermissionUntilMs: 0,
    updatedAtMs: now,
  };
}

function makeFreshPlayer(uid, displayName, photoURL, now = Date.now()) {
  return {
    uid,
    displayName: (displayName || 'Player').slice(0, 80),
    photoURL: (photoURL || '').slice(0, 500),
    startBalance: START_BALANCE,
    balance: START_BALANCE,
    rebuy: 0,
    wins: 0,
    totalPresses: 0,
    netPnl: 0,
    updatedAtMs: now,
  };
}

function roomPhase(room, now) {
  if (room.status === 'ACTIVE') {
    const timeLeftSec = Math.max(0, (room.endsAtMs - now) / 1000);
    if (timeLeftSec < CFG.LATE_WINDOW_SEC) return 'LATE';
  }
  const nextNum = (room.totalPresses || 0) + 1;
  if (nextNum < CFG.MID_START) return 'EARLY';
  if (nextNum <= CFG.MID_END) return 'MID';
  return 'NORMAL';
}

function computeNetPnl(player) {
  return Number((player.balance - player.startBalance - player.rebuy).toFixed(2));
}

async function ensureDefaultRooms() {
  const now = Date.now();
  await Promise.all(
    DEFAULT_ROOMS.map(async (r) => {
      const ref = db.collection('rooms').doc(r.id);
      const snap = await ref.get();
      if (!snap.exists) {
        await ref.set(makeFreshRoom(r.id, r.name, r.initialPot, now));
      }
    })
  );
}

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบด้วย Google ก่อนดำเนินการ' });
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({ error: 'Token ไม่ถูกต้อง' });
    }
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = {
      uid: decoded.uid,
      displayName: (decoded.name || decoded.email?.split('@')[0] || 'Player').slice(0, 80),
      photoURL: (decoded.picture || '').slice(0, 500),
    };
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'การยืนยันตัวตนล้มเหลว กรุณาเข้าสู่ระบบใหม่' });
  }
}

/**
 * Settles an active room if timer or hard cap has expired.
 * Must be executed inside a Firestore transaction after reading room + participant leaderboard docs.
 */
function settleRoomInTx(tx, roomRef, room, playerDocsMap, now, { isCrash = false, byHardCap = false } = {}) {
  const participants = room.participants || {};
  const participantUids = Object.keys(participants);

  // 1. Distribute pending dividends to every participant
  for (const uid of participantUids) {
    const part = participants[uid];
    const pData = playerDocsMap.get(uid);
    if (!part || !pData || !part.shares) continue;
    const divAmt = Math.max(0, part.shares * room.profitPerShare - part.debt);
    if (divAmt > 0) {
      pData.balance = Number((pData.balance + divAmt).toFixed(4));
      pData.netPnl = computeNetPnl(pData);
      pData.updatedAtMs = now;
    }
  }

  const finishedRoundId = room.roundId;
  const endPot = room.pot;
  let carryPot = room.pot;
  let eventType = 'TIMEOUT';
  let eventMsg = `RND #${finishedRoundId} หมดเวลา — ยกพูล ฿${endPot.toFixed(1)}`;
  let eventAmount = 0;

  if (isCrash) {
    eventType = 'CRASH';
    room.crashes = (room.crashes || 0) + 1;
    eventMsg = `💥 RND #${finishedRoundId} CRASH! ทบพูล ฿${endPot.toFixed(1)} ไปรอบหน้า`;
    room.lastOutcomeTitle = '💥 CRASH!';
    room.lastOutcomeSub = `ทบพูล ฿${endPot.toFixed(2)} ไปรอบถัดไป (จ่ายปันผลแล้ว)`;
    room.lastOutcomeType = 'crash';
  } else if (room.leaderUid) {
    eventType = 'WIN';
    const winAmt = Number((room.pot * getPayoutRatio(room.totalPresses)).toFixed(4));
    let remaining = room.pot - winAmt;
    eventAmount = winAmt;

    const winnerData = playerDocsMap.get(room.leaderUid);
    if (winnerData) {
      winnerData.balance = Number((winnerData.balance + winAmt).toFixed(4));
      winnerData.wins = (winnerData.wins || 0) + 1;
      winnerData.netPnl = computeNetPnl(winnerData);
      winnerData.updatedAtMs = now;
    }

    if (room.nextSeed > 0) {
      const need = Math.max(0, CFG.MIN_POT_TARGET - remaining);
      const pct = room.nextSeed * CFG.SEED_RELEASE_RATIO;
      const rel = Math.min(room.nextSeed, Math.max(need, pct));
      remaining += rel;
      room.nextSeed = Number((room.nextSeed - rel).toFixed(4));
    }
    carryPot = Number(remaining.toFixed(4));
    const reason = byHardCap ? ' (Hard Cap)' : '';
    eventMsg = `🏆 RND #${finishedRoundId} ${room.leaderName} ชนะ ฿${winAmt.toFixed(1)}${reason}`;
    room.lastOutcomeTitle = `🏆 ${room.leaderName} ชนะ!`;
    room.lastOutcomeSub = `รับรางวัล ฿${winAmt.toFixed(2)}${reason}`;
    room.lastOutcomeType = 'win';
  } else {
    room.lastOutcomeTitle = 'หมดเวลา';
    room.lastOutcomeSub = `ไม่มีผู้กด ยกพูล ฿${endPot.toFixed(2)}`;
    room.lastOutcomeType = 'info';
  }

  const nextHistory = [...(room.potHistory || []), Number(endPot.toFixed(2))].slice(-30);
  const nextBasePrice = calcBasePrice(carryPot, CFG);

  const nextRoom = {
    ...room,
    roundId: finishedRoundId + 1,
    pot: carryPot,
    basePrice: nextBasePrice,
    price: nextBasePrice,
    endsAtMs: 0,
    hardCapAtMs: 0,
    globalCdUntilMs: 0,
    roundStartedAtMs: 0,
    leaderUid: '',
    leaderName: '',
    totalPresses: 0,
    totalShares: 0,
    profitPerShare: 0,
    status: 'WAITING',
    participants: {},
    potHistory: nextHistory,
    intermissionUntilMs: now + CFG.INTERMISSION_MS,
    updatedAtMs: now,
  };

  // Persist updated player records
  for (const [uid, pData] of playerDocsMap.entries()) {
    tx.set(db.collection('leaderboard').doc(uid), pData);
  }
  tx.set(roomRef, nextRoom);

  const eventRef = db.collection('roomEvents').doc(makeEventId(now));
  tx.set(eventRef, {
    roomId: room.id,
    roundId: finishedRoundId,
    type: eventType,
    actorUid: isCrash ? '' : room.leaderUid || '',
    actorName: isCrash ? 'SYSTEM' : room.leaderName || 'SYSTEM',
    message: eventMsg.slice(0, 200),
    amount: Number(eventAmount.toFixed(2)),
    createdAtMs: now,
  });

  return { room: nextRoom, eventType, eventMsg };
}

const app = express();
app.use(express.json({ limit: '64kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

// Ensure player profile exists & default rooms exist
app.post('/api/bootstrap', requireAuth, async (req, res) => {
  try {
    await ensureDefaultRooms();
    const now = Date.now();
    const playerRef = db.collection('leaderboard').doc(req.user.uid);
    const player = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (snap.exists) {
        const existing = snap.data();
        const updated = {
          ...existing,
          displayName: req.user.displayName,
          photoURL: req.user.photoURL,
          updatedAtMs: now,
        };
        tx.set(playerRef, updated);
        return updated;
      }
      const created = makeFreshPlayer(req.user.uid, req.user.displayName, req.user.photoURL, now);
      tx.set(playerRef, created);
      return created;
    });
    res.json({ ok: true, player });
  } catch (err) {
    console.error('Bootstrap error:', err);
    res.status(500).json({ error: 'ไม่สามารถเตรียมข้อมูลห้องออนไลน์ได้' });
  }
});

// Create a custom multiplayer room
app.post('/api/rooms', requireAuth, async (req, res) => {
  try {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const initialPot = Number(req.body?.initialPot ?? 1000);
    if (rawName.length < 2 || rawName.length > 50) {
      return res.status(400).json({ error: 'ชื่อห้องต้องมีความยาว 2–50 ตัวอักษร' });
    }
    if (!Number.isFinite(initialPot) || initialPot < 500 || initialPot > 10000) {
      return res.status(400).json({ error: 'พูลเริ่มต้นต้องอยู่ระหว่าง ฿500 – ฿10,000' });
    }
    const id = `room-${crypto.randomBytes(4).toString('hex')}`;
    const room = makeFreshRoom(id, rawName, Math.round(initialPot), Date.now());
    await db.collection('rooms').doc(id).set(room);
    res.status(201).json({ ok: true, room });
  } catch (err) {
    console.error('Create room error:', err);
    res.status(500).json({ error: 'สร้างห้องไม่สำเร็จ' });
  }
});

// Top up player virtual balance by +฿1,000
app.post('/api/profile/topup', requireAuth, async (req, res) => {
  try {
    const now = Date.now();
    const playerRef = db.collection('leaderboard').doc(req.user.uid);
    const player = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      const data = snap.exists
        ? snap.data()
        : makeFreshPlayer(req.user.uid, req.user.displayName, req.user.photoURL, now);
      data.balance = Number((data.balance + CFG.REBUY_AMOUNT).toFixed(4));
      data.rebuy = Number((data.rebuy + CFG.REBUY_AMOUNT).toFixed(4));
      data.netPnl = computeNetPnl(data);
      data.updatedAtMs = now;
      tx.set(playerRef, data);
      return data;
    });
    res.json({ ok: true, player });
  } catch (err) {
    console.error('Topup error:', err);
    res.status(500).json({ error: 'เติมเงินไม่สำเร็จ' });
  }
});

// Settle an expired multiplayer room round
app.post('/api/rooms/:roomId/settle', requireAuth, async (req, res) => {
  try {
    const roomId = String(req.params.roomId || '').trim();
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(roomId)) {
      return res.status(400).json({ error: 'รหัสห้องไม่ถูกต้อง' });
    }
    const roomRef = db.collection('rooms').doc(roomId);
    const now = Date.now();

    const result = await db.runTransaction(async (tx) => {
      const roomSnap = await tx.get(roomRef);
      if (!roomSnap.exists) return { status: 404, error: 'ไม่พบห้องนี้' };
      const room = roomSnap.data();

      if (room.status !== 'ACTIVE') {
        return { status: 200, settled: false, room };
      }

      const byHardCap = room.hardCapAtMs > 0 && now >= room.hardCapAtMs;
      const byTimer = room.endsAtMs > 0 && now >= room.endsAtMs;
      if (!byHardCap && !byTimer) {
        return { status: 200, settled: false, room };
      }

      const uidSet = new Set(Object.keys(room.participants || {}));
      if (room.leaderUid) uidSet.add(room.leaderUid);

      const playerDocsMap = new Map();
      for (const uid of uidSet) {
        const snap = await tx.get(db.collection('leaderboard').doc(uid));
        if (snap.exists) playerDocsMap.set(uid, { ...snap.data() });
      }

      const settled = settleRoomInTx(tx, roomRef, room, playerDocsMap, now, {
        isCrash: false,
        byHardCap: byHardCap && !byTimer,
      });
      return { status: 200, settled: true, ...settled };
    });

    res.status(result.status).json(result);
  } catch (err) {
    console.error('Settle error:', err);
    res.status(500).json({ error: 'ปิดรอบไม่สำเร็จ' });
  }
});

// Press the red button in a multiplayer room (fully authoritative)
app.post('/api/rooms/:roomId/press', requireAuth, async (req, res) => {
  try {
    const roomId = String(req.params.roomId || '').trim();
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(roomId)) {
      return res.status(400).json({ error: 'รหัสห้องไม่ถูกต้อง' });
    }
    const roomRef = db.collection('rooms').doc(roomId);
    const actorUid = req.user.uid;
    const now = Date.now();

    const result = await db.runTransaction(async (tx) => {
      const roomSnap = await tx.get(roomRef);
      if (!roomSnap.exists) return { status: 404, error: 'ไม่พบห้องนี้' };
      const room = { ...roomSnap.data(), participants: { ...(roomSnap.data().participants || {}) } };

      // Gather all participant docs + actor doc upfront (Firestore requires all reads before writes)
      const uidSet = new Set(Object.keys(room.participants));
      uidSet.add(actorUid);
      if (room.leaderUid) uidSet.add(room.leaderUid);

      const playerDocsMap = new Map();
      for (const uid of uidSet) {
        const snap = await tx.get(db.collection('leaderboard').doc(uid));
        if (snap.exists) {
          playerDocsMap.set(uid, { ...snap.data() });
        } else if (uid === actorUid) {
          playerDocsMap.set(uid, makeFreshPlayer(actorUid, req.user.displayName, req.user.photoURL, now));
        }
      }

      // If previous active round expired, settle it first and return so clients see the outcome
      if (room.status === 'ACTIVE') {
        const byHardCap = room.hardCapAtMs > 0 && now >= room.hardCapAtMs;
        const byTimer = room.endsAtMs > 0 && now >= room.endsAtMs;
        if (byHardCap || byTimer) {
          const settled = settleRoomInTx(tx, roomRef, room, playerDocsMap, now, {
            isCrash: false,
            byHardCap: byHardCap && !byTimer,
          });
          return { status: 409, error: 'รอบก่อนหน้าหมดเวลาแล้ว กำลังขึ้นรอบใหม่', settled: true, ...settled };
        }
      }

      if (room.intermissionUntilMs && now < room.intermissionUntilMs) {
        return { status: 409, error: 'รอสักครู่ กำลังเริ่มรอบถัดไป' };
      }
      if (room.globalCdUntilMs && now < room.globalCdUntilMs) {
        return { status: 409, error: 'อยู่ในช่วง Cooldown รอจังหวะก่อนกดสวน' };
      }
      if (room.leaderUid === actorUid) {
        return { status: 409, error: 'คุณเป็นผู้นำอยู่แล้ว ไม่สามารถกดซ้ำติดกันได้' };
      }

      const actorPart = room.participants[actorUid]
        ? { ...room.participants[actorUid] }
        : { displayName: req.user.displayName, presses: 0, shares: 0, debt: 0, lastCallMs: 0 };

      if (now - (actorPart.lastCallMs || 0) < CFG.RATE_LIMIT_MS) {
        return { status: 429, error: 'กดเร็วเกินไป กรุณารอสักครู่' };
      }

      // Start timer on first press of a waiting round
      if (room.status !== 'ACTIVE') {
        room.status = 'ACTIVE';
        room.roundStartedAtMs = now;
        room.endsAtMs = now + CFG.START_TIMER * 1000;
        room.hardCapAtMs = now + CFG.HARD_CAP_SEC * 1000;
      }

      const phase = roomPhase(room, now);
      const paid = Number((room.price * (phase === 'LATE' ? CFG.LATE_MULT : 1.0)).toFixed(4));
      const actorData = playerDocsMap.get(actorUid);

      if (actorData.balance < paid) {
        return { status: 400, error: `เงินไม่พอ (ต้องใช้ ฿${paid.toFixed(2)}) กดปุ่ม +฿1,000 เพื่อเติมเงิน` };
      }

      // Apply sim_v10 economics
      actorData.balance = Number((actorData.balance - paid).toFixed(4));
      actorData.totalPresses = (actorData.totalPresses || 0) + 1;
      actorData.displayName = req.user.displayName;
      actorData.photoURL = req.user.photoURL;
      actorData.netPnl = computeNetPnl(actorData);
      actorData.updatedAtMs = now;

      room.totalVolume = Number(((room.totalVolume || 0) + paid).toFixed(4));
      room.pot = Number((room.pot + paid * CFG.POT_SHARE).toFixed(4));
      room.nextSeed = Number(((room.nextSeed || 0) + paid * CFG.SEED_SHARE).toFixed(4));
      room.houseRake = Number(((room.houseRake || 0) + paid * CFG.FEE_SHARE).toFixed(4));

      const toDiv = paid * CFG.DIV_SHARE;
      if (room.totalShares > 0) {
        room.profitPerShare = room.profitPerShare + toDiv / room.totalShares;
      } else {
        room.pot = Number((room.pot + toDiv).toFixed(4));
      }

      const weight = phase === 'LATE' ? 0 : phase === 'MID' ? CFG.MID_MULT : 1;
      actorPart.displayName = req.user.displayName;
      actorPart.presses += 1;
      actorPart.lastCallMs = now;
      if (weight > 0) {
        actorPart.shares += weight;
        actorPart.debt += weight * room.profitPerShare;
        room.totalShares += weight;
      }
      room.participants[actorUid] = actorPart;

      room.totalPresses = (room.totalPresses || 0) + 1;
      room.leaderUid = actorUid;
      room.leaderName = req.user.displayName;
      room.price = Number((room.price + room.basePrice * CFG.PRICE_STEP_RATIO).toFixed(4));

      const timeAddSec = Math.max(0.25, 2.0 - room.totalPresses * 0.1);
      const currentLeftSec = Math.max(0, (room.endsAtMs - now) / 1000);
      const nextLeftSec = Math.min(CFG.MAX_TIMER, currentLeftSec + timeAddSec);
      room.endsAtMs = now + Math.round(nextLeftSec * 1000);

      const capLeftSec = Math.max(0, (room.hardCapAtMs - now) / 1000);
      const timeLeftMin = Math.min(nextLeftSec, capLeftSec);
      const safeCdMs = Math.max(0, Math.round((timeLeftMin - CFG.CD_END_BUFFER_SEC) * 1000));
      room.globalCdUntilMs = now + Math.min(CFG.GLOBAL_CD_MS, safeCdMs);
      room.updatedAtMs = now;

      const tag = weight === 0 ? 'LATE' : weight > 1 ? `MID×${weight}` : '';
      const pressMsg = `#${room.roundId}.${room.totalPresses} ${req.user.displayName} กด ฿${paid.toFixed(1)} ${tag}`.trim();

      const crashed = secureRandom() < getCrashProb(room.totalPresses, CFG);
      if (crashed) {
        const pressEvtRef = db.collection('roomEvents').doc(makeEventId(now));
        tx.set(pressEvtRef, {
          roomId: room.id,
          roundId: room.roundId,
          type: 'PRESS',
          actorUid,
          actorName: req.user.displayName,
          message: pressMsg.slice(0, 200),
          amount: Number(paid.toFixed(2)),
          createdAtMs: now - 1,
        });
        const settled = settleRoomInTx(tx, roomRef, room, playerDocsMap, now, { isCrash: true, byHardCap: false });
        return { status: 200, pressed: true, crashed: true, paid, weight, ...settled };
      }

      tx.set(db.collection('leaderboard').doc(actorUid), actorData);
      tx.set(roomRef, room);
      const eventRef = db.collection('roomEvents').doc(makeEventId(now));
      tx.set(eventRef, {
        roomId: room.id,
        roundId: room.roundId,
        type: 'PRESS',
        actorUid,
        actorName: req.user.displayName,
        message: pressMsg.slice(0, 200),
        amount: Number(paid.toFixed(2)),
        createdAtMs: now,
      });

      return { status: 200, pressed: true, crashed: false, paid, weight, room };
    });

    res.status(result.status).json(result);
  } catch (err) {
    console.error('Press error:', err);
    res.status(500).json({ error: 'ไม่สามารถบันทึกการกดได้' });
  }
});

// Serve built frontend static assets
const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(PORT, HOST, () => {
  console.log(`Red Button Arena server listening at http://localhost:${PORT}`);
});
