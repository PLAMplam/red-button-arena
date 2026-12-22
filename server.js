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
  UNIT,
  calcBasePrice,
  fromMicro,
  getCrashProb,
  getPayoutRatio,
  provablyFairCrashRoll,
  sha256Hex,
  sortBatchQueueProvablyFair,
  toMicro,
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
const TICK_MS = Math.round(CFG.TICK_SEC * 1000);

const DEFAULT_ROOMS = [
  { id: 'arena-main', name: 'Main Arena • ฿1,000', initialPot: 1000 },
  { id: 'arena-high', name: 'High Roller • ฿5,000', initialPot: 5000 },
];

function newServerSeedPair() {
  const serverSeed = crypto.randomBytes(32).toString('hex');
  return { serverSeed, seedHash: sha256Hex(serverSeed) };
}

function makeEventId(tsMs) {
  const rev = String(Math.max(0, 9_999_999_999_999 - tsMs)).padStart(13, '0');
  return `${rev}_${crypto.randomBytes(3).toString('hex')}`;
}

function roomCfgFor(room) {
  const minPotTarget = Number(room.minPotTarget || Math.max(50, Math.round((room.initialPot || CFG.INITIAL_POT) * 0.5)));
  const minPrice = Number(room.minPrice || Math.max(1, Math.round((room.initialPot || CFG.INITIAL_POT) * 0.01)));
  return { ...CFG, MIN_POT_TARGET: minPotTarget, MIN_PRICE: minPrice };
}

function makeFreshRoom(id, name, initialPot = CFG.INITIAL_POT, now = Date.now()) {
  const minPotTarget = Math.max(50, Math.round(initialPot * 0.5));
  const minPrice = Math.max(1, Math.round(initialPot * 0.01));
  const rCfg = { ...CFG, MIN_POT_TARGET: minPotTarget, MIN_PRICE: minPrice };
  const basePrice = calcBasePrice(initialPot, rCfg);
  const { serverSeed, seedHash } = newServerSeedPair();

  const room = {
    id,
    name,
    initialPot,
    minPotTarget,
    minPrice,
    roundId: 1,
    tick: 0,
    pot: initialPot,
    nextSeed: 0,
    divPool: 0,
    basePrice,
    price: basePrice,
    endsAtMs: 0,
    hardCapAtMs: 0,
    nextTickAtMs: 0,
    roundStartedAtMs: 0,
    leaderUid: '',
    leaderName: '',
    totalPresses: 0,
    totalShares: 0,
    profitPerShare: 0,
    houseRake: 0,
    totalVolume: 0,
    crashes: 0,
    lowPotMode: initialPot < minPotTarget,
    status: 'WAITING',
    participants: {},
    pendingQueue: {},
    queuedCount: 0,
    potHistory: [initialPot],
    seedHash,
    lastRevealed: null,
    lastOutcomeTitle: 'พร้อมลุยแล้ว!',
    lastOutcomeSub: 'กดปุ่มแดงเพื่อเข้าคิว Batch Tick (Provably Fair)',
    lastOutcomeType: 'info',
    intermissionUntilMs: 0,
    updatedAtMs: now,
  };

  return { room, secret: { roomId: id, roundId: 1, serverSeed, seedHash, updatedAtMs: now } };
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
  return Number((player.balance - player.startBalance - player.rebuy).toFixed(4));
}

async function ensureDefaultRooms() {
  const now = Date.now();
  await Promise.all(
    DEFAULT_ROOMS.map(async (r) => {
      const roomRef = db.collection('rooms').doc(r.id);
      const secretRef = db.collection('roomSecrets').doc(r.id);
      const [roomSnap, secretSnap] = await Promise.all([roomRef.get(), secretRef.get()]);
      if (!roomSnap.exists) {
        const { room, secret } = makeFreshRoom(r.id, r.name, r.initialPot, now);
        await Promise.all([roomRef.set(room), secretRef.set(secret)]);
      } else if (!secretSnap.exists || !roomSnap.data().seedHash) {
        // Seamless migration for rooms created prior to v4.1 Provably Fair upgrade
        const existing = roomSnap.data();
        const { serverSeed, seedHash } = newServerSeedPair();
        const minPotTarget = existing.minPotTarget || Math.max(50, Math.round(r.initialPot * 0.5));
        const minPrice = existing.minPrice || Math.max(1, Math.round(r.initialPot * 0.01));
        await Promise.all([
          secretRef.set({
            roomId: r.id,
            roundId: existing.roundId || 1,
            serverSeed,
            seedHash,
            updatedAtMs: now,
          }),
          roomRef.set(
            {
              initialPot: existing.initialPot || r.initialPot,
              minPotTarget,
              minPrice,
              tick: existing.tick || 0,
              divPool: existing.divPool || 0,
              lowPotMode: (existing.pot || 0) < minPotTarget,
              pendingQueue: existing.pendingQueue || {},
              queuedCount: Object.keys(existing.pendingQueue || {}).length,
              seedHash,
              lastRevealed: existing.lastRevealed || null,
              updatedAtMs: now,
            },
            { merge: true }
          ),
        ]);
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
    if (!token) return res.status(401).json({ error: 'Token ไม่ถูกต้อง' });
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = {
      uid: decoded.uid,
      displayName: (decoded.name || decoded.email?.split('@')[0] || 'Player').slice(0, 80),
      photoURL: (decoded.picture || '').slice(0, 500),
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'การยืนยันตัวตนล้มเหลว กรุณาเข้าสู่ระบบใหม่' });
  }
}

/**
 * Settles an active room with exact micro-unit integer math, dividend dust conservation,
 * Anti-Death Spiral low-pot recovery, and Provably Fair seed reveal + rotation.
 */
function settleRoomInTx(
  tx,
  roomRef,
  secretRef,
  room,
  serverSeed,
  playerDocsMap,
  now,
  { isCrash = false, byHardCap = false } = {}
) {
  const rCfg = roomCfgFor(room);
  const participants = room.participants || {};
  const participantUids = Object.keys(participants);

  // 1. Distribute pending dividends in integer micro-units & sweep truncation dust to pot
  let paidDivMicro = 0;
  for (const uid of participantUids) {
    const part = participants[uid];
    const pData = playerDocsMap.get(uid);
    if (!part || !pData || !part.shares) continue;
    const rawDiv = Math.max(0, part.shares * room.profitPerShare - part.debt);
    const divMicro = Math.floor(rawDiv * UNIT);
    if (divMicro > 0) {
      paidDivMicro += divMicro;
      pData.balance = fromMicro(toMicro(pData.balance) + divMicro);
      pData.netPnl = computeNetPnl(pData);
      pData.updatedAtMs = now;
    }
  }

  let potMicro = toMicro(room.pot);
  const divPoolMicro = toMicro(room.divPool || 0);
  const dustMicro = divPoolMicro - paidDivMicro;
  if (dustMicro > 0) {
    potMicro += dustMicro;
  }

  const finishedRoundId = room.roundId;
  const endPot = fromMicro(potMicro);
  const lowPot = endPot < rCfg.MIN_POT_TARGET;

  let carryPotMicro = potMicro;
  let nextSeedMicro = toMicro(room.nextSeed || 0);
  let winAmtMicro = 0;
  let eventType = 'TIMEOUT';
  let eventMsg = `RND #${finishedRoundId} หมดเวลา — ยกพูล ฿${endPot.toFixed(2)}`;

  if (isCrash) {
    eventType = 'CRASH';
    room.crashes = (room.crashes || 0) + 1;
    eventMsg = `💥 RND #${finishedRoundId} CRASH! ทบพูล ฿${endPot.toFixed(2)} ไปรอบหน้า`;
    room.lastOutcomeTitle = '💥 CRASH!';
    room.lastOutcomeSub = `ทบพูล ฿${endPot.toFixed(2)} ไปรอบถัดไป (จ่ายปันผลแล้ว)`;
    room.lastOutcomeType = 'crash';
  } else if (room.leaderUid) {
    eventType = 'WIN';
    const ratio = getPayoutRatio(room.totalPresses || 0, endPot, rCfg);
    const ratioBps = Math.round(ratio * 10000);
    winAmtMicro = Math.floor((potMicro * ratioBps) / 10000);
    let remainingMicro = potMicro - winAmtMicro;

    const winnerData = playerDocsMap.get(room.leaderUid);
    if (winnerData) {
      winnerData.balance = fromMicro(toMicro(winnerData.balance) + winAmtMicro);
      winnerData.wins = (winnerData.wins || 0) + 1;
      winnerData.netPnl = computeNetPnl(winnerData);
      winnerData.updatedAtMs = now;
    }

    if (nextSeedMicro > 0) {
      const targetMicro = toMicro(rCfg.MIN_POT_TARGET);
      const needMicro = Math.max(0, targetMicro - remainingMicro);
      const pctRelMicro = Math.floor(nextSeedMicro / (lowPot ? 2 : 4));
      const relMicro = Math.min(nextSeedMicro, Math.max(needMicro, pctRelMicro));
      remainingMicro += relMicro;
      nextSeedMicro -= relMicro;
    }

    carryPotMicro = remainingMicro;
    const winAmt = fromMicro(winAmtMicro);
    const reason = byHardCap ? ' (Hard Cap)' : '';
    const modeTag = lowPot ? ' [ฟื้นฟูพูล 40%]' : '';
    eventMsg = `🏆 RND #${finishedRoundId} ${room.leaderName} ชนะ ฿${winAmt.toFixed(2)}${reason}${modeTag}`;
    room.lastOutcomeTitle = `🏆 ${room.leaderName} ชนะ!`;
    room.lastOutcomeSub = `รับรางวัล ฿${winAmt.toFixed(2)}${reason}${modeTag}`;
    room.lastOutcomeType = 'win';
  } else {
    room.lastOutcomeTitle = 'หมดเวลา';
    room.lastOutcomeSub = `ไม่มีผู้กด ยกพูล ฿${endPot.toFixed(2)}`;
    room.lastOutcomeType = 'info';
  }

  const carryPot = fromMicro(carryPotMicro);
  const nextSeed = fromMicro(nextSeedMicro);
  const nextBasePrice = calcBasePrice(carryPot, rCfg);
  const nextHistory = [...(room.potHistory || []), Number(endPot.toFixed(2))].slice(-30);

  // Reveal Provably Fair seed of finished round and rotate fresh server seed
  const lastRevealed = {
    roundId: finishedRoundId,
    isCrash,
    leader: isCrash ? null : room.leaderName || null,
    presses: room.totalPresses || 0,
    payout: Number(fromMicro(winAmtMicro).toFixed(4)),
    lowPotMode: lowPot,
    serverSeed,
    seedHash: room.seedHash || sha256Hex(serverSeed),
  };
  const nextPair = newServerSeedPair();

  const nextRoom = {
    ...room,
    roundId: finishedRoundId + 1,
    pot: carryPot,
    nextSeed,
    divPool: 0,
    basePrice: nextBasePrice,
    price: nextBasePrice,
    endsAtMs: 0,
    hardCapAtMs: 0,
    nextTickAtMs: 0,
    roundStartedAtMs: 0,
    leaderUid: '',
    leaderName: '',
    totalPresses: 0,
    totalShares: 0,
    profitPerShare: 0,
    lowPotMode: carryPot < rCfg.MIN_POT_TARGET,
    status: 'WAITING',
    participants: {},
    pendingQueue: {},
    queuedCount: 0,
    potHistory: nextHistory,
    seedHash: nextPair.seedHash,
    lastRevealed,
    intermissionUntilMs: now + CFG.INTERMISSION_MS,
    updatedAtMs: now,
  };

  for (const [uid, pData] of playerDocsMap.entries()) {
    tx.set(db.collection('leaderboard').doc(uid), pData);
  }
  tx.set(roomRef, nextRoom);
  tx.set(secretRef, {
    roomId: room.id,
    roundId: nextRoom.roundId,
    serverSeed: nextPair.serverSeed,
    seedHash: nextPair.seedHash,
    updatedAtMs: now,
  });

  const eventRef = db.collection('roomEvents').doc(makeEventId(now));
  tx.set(eventRef, {
    roomId: room.id,
    roundId: finishedRoundId,
    type: eventType,
    actorUid: isCrash ? '' : room.leaderUid || '',
    actorName: isCrash ? 'SYSTEM' : room.leaderName || 'SYSTEM',
    message: eventMsg.slice(0, 200),
    amount: Number(fromMicro(winAmtMicro).toFixed(2)),
    createdAtMs: now,
  });

  return { room: nextRoom, eventType, eventMsg };
}

/**
 * Processes one authoritative 1-second Batch Tick for a room inside a Firestore transaction.
 */
async function executeRoomTick(roomId, forceSettleCheck = false) {
  const roomRef = db.collection('rooms').doc(roomId);
  const secretRef = db.collection('roomSecrets').doc(roomId);
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const [roomSnap, secretSnap] = await Promise.all([tx.get(roomRef), tx.get(secretRef)]);
    if (!roomSnap.exists) return { status: 404, error: 'ไม่พบห้องนี้' };

    const raw = roomSnap.data();
    const room = {
      ...raw,
      participants: { ...(raw.participants || {}) },
      pendingQueue: { ...(raw.pendingQueue || {}) },
    };

    let serverSeed = secretSnap.exists ? secretSnap.data().serverSeed : '';
    if (!serverSeed) {
      const pair = newServerSeedPair();
      serverSeed = pair.serverSeed;
      room.seedHash = pair.seedHash;
    }

    const rCfg = roomCfgFor(room);
    const queuedUids = Object.keys(room.pendingQueue);
    const isActive = room.status === 'ACTIVE';
    const byHardCap = isActive && room.hardCapAtMs > 0 && now >= room.hardCapAtMs;
    const byTimer = isActive && room.endsAtMs > 0 && now >= room.endsAtMs;

    // Collect all required leaderboard docs before any writes
    const uidSet = new Set([...Object.keys(room.participants), ...queuedUids]);
    if (room.leaderUid) uidSet.add(room.leaderUid);

    const playerDocsMap = new Map();
    for (const uid of uidSet) {
      const pSnap = await tx.get(db.collection('leaderboard').doc(uid));
      if (pSnap.exists) {
        playerDocsMap.set(uid, { ...pSnap.data() });
      } else if (room.pendingQueue[uid]) {
        const qItem = room.pendingQueue[uid];
        playerDocsMap.set(uid, makeFreshPlayer(uid, qItem.displayName, qItem.photoURL, now));
      }
    }

    // 1. Check round expiry (timer or hard cap)
    if (byHardCap || byTimer) {
      const settled = settleRoomInTx(tx, roomRef, secretRef, room, serverSeed, playerDocsMap, now, {
        isCrash: false,
        byHardCap: byHardCap && !byTimer,
      });
      return { status: 200, processed: true, settled: true, ...settled };
    }

    if (forceSettleCheck && queuedUids.length === 0) {
      return { status: 200, processed: false, settled: false, room };
    }

    // 2. If no queued presses or tick window not yet reached, skip atomically
    if (queuedUids.length === 0) {
      return { status: 200, processed: false, settled: false, room };
    }
    if (room.nextTickAtMs && now < room.nextTickAtMs) {
      return { status: 200, processed: false, settled: false, waitMs: room.nextTickAtMs - now, room };
    }
    if (room.intermissionUntilMs && now < room.intermissionUntilMs) {
      return { status: 200, processed: false, settled: false, room };
    }

    // 3. Process Batch Tick with Provably Fair SHA-256 deterministic ordering
    room.tick = (room.tick || 0) + 1;
    const orderedUids = sortBatchQueueProvablyFair(queuedUids, serverSeed, room.tick);
    const pendingSnapshot = room.pendingQueue;
    room.pendingQueue = {};
    room.queuedCount = 0;
    room.nextTickAtMs = 0;

    let potMicro = toMicro(room.pot);
    let nextSeedMicro = toMicro(room.nextSeed || 0);
    let houseRakeMicro = toMicro(room.houseRake || 0);
    let totalVolumeMicro = toMicro(room.totalVolume || 0);
    let divPoolMicro = toMicro(room.divPool || 0);
    let priceMicro = toMicro(room.price);
    const basePriceMicro = toMicro(room.basePrice);

    const executedEvents = [];
    let crashedInTick = false;

    for (const uid of orderedUids) {
      if (room.leaderUid === uid) continue;
      const actorData = playerDocsMap.get(uid);
      const qInfo = pendingSnapshot[uid] || { displayName: actorData?.displayName || 'Player', photoURL: '' };
      if (!actorData) continue;

      if (room.status !== 'ACTIVE') {
        room.status = 'ACTIVE';
        room.roundStartedAtMs = now;
        room.endsAtMs = now + CFG.START_TIMER * 1000;
        room.hardCapAtMs = now + CFG.HARD_CAP_SEC * 1000;
      }

      const phase = roomPhase(room, now);
      const isLate = phase === 'LATE';
      const paidMicro = isLate ? Math.floor((priceMicro * 18) / 10) : priceMicro;
      const actorBalMicro = toMicro(actorData.balance);
      if (actorBalMicro < paidMicro) continue;

      // Exact integer basis-point split: pot + div + seed + fee === paidMicro strictly
      const toFeeMicro = Math.floor((paidMicro * 300) / 10000);
      const toSeedMicro = Math.floor((paidMicro * 1200) / 10000);
      const toDivMicro = Math.floor((paidMicro * 3200) / 10000);
      const toPotMicro = paidMicro - toFeeMicro - toSeedMicro - toDivMicro;

      actorData.balance = fromMicro(actorBalMicro - paidMicro);
      actorData.totalPresses = (actorData.totalPresses || 0) + 1;
      actorData.displayName = qInfo.displayName || actorData.displayName;
      actorData.photoURL = qInfo.photoURL || actorData.photoURL;
      actorData.netPnl = computeNetPnl(actorData);
      actorData.updatedAtMs = now;

      totalVolumeMicro += paidMicro;
      houseRakeMicro += toFeeMicro;
      nextSeedMicro += toSeedMicro;
      potMicro += toPotMicro;

      if ((room.totalShares || 0) > 0) {
        room.profitPerShare = (room.profitPerShare || 0) + fromMicro(toDivMicro) / room.totalShares;
        divPoolMicro += toDivMicro;
      } else {
        potMicro += toDivMicro;
      }

      const nextNum = (room.totalPresses || 0) + 1;
      const weight = isLate ? 0 : nextNum >= CFG.MID_START && nextNum <= CFG.MID_END ? CFG.MID_MULT : 1;

      const actorPart = room.participants[uid]
        ? { ...room.participants[uid] }
        : { displayName: actorData.displayName, presses: 0, shares: 0, debt: 0, lastCallMs: 0 };
      actorPart.displayName = actorData.displayName;
      actorPart.presses += 1;
      actorPart.lastCallMs = now;
      if (weight > 0) {
        actorPart.shares += weight;
        actorPart.debt += weight * (room.profitPerShare || 0);
        room.totalShares = (room.totalShares || 0) + weight;
      }
      room.participants[uid] = actorPart;

      room.totalPresses = nextNum;
      room.leaderUid = uid;
      room.leaderName = actorData.displayName;

      const stepMicro = Math.max(1, Math.floor((basePriceMicro * 8) / 100));
      priceMicro += stepMicro;

      const timeAddSec = Math.max(0.25, 2.0 - room.totalPresses * 0.1);
      const currentLeftSec = Math.max(0, (room.endsAtMs - now) / 1000);
      const nextLeftSec = Math.min(CFG.MAX_TIMER, currentLeftSec + timeAddSec);
      room.endsAtMs = now + Math.round(nextLeftSec * 1000);

      const paidVal = fromMicro(paidMicro);
      const tag = weight === 0 ? 'LATE' : weight > 1 ? `MID×${weight}` : '';
      const pressMsg = `#${room.roundId}.${room.totalPresses} ${actorData.displayName} กด ฿${paidVal.toFixed(2)} ${tag} [T#${room.tick}]`.trim();
      executedEvents.push({
        uid,
        displayName: actorData.displayName,
        message: pressMsg,
        amount: Number(paidVal.toFixed(2)),
        offsetMs: executedEvents.length,
      });

      // Deterministic Provably Fair Crash roll
      const roll = provablyFairCrashRoll(serverSeed, room.totalPresses);
      const crashProb = getCrashProb(room.totalPresses, rCfg);
      if (roll < crashProb) {
        crashedInTick = true;
        break;
      }
    }

    room.pot = fromMicro(potMicro);
    room.nextSeed = fromMicro(nextSeedMicro);
    room.houseRake = fromMicro(houseRakeMicro);
    room.totalVolume = fromMicro(totalVolumeMicro);
    room.divPool = fromMicro(divPoolMicro);
    room.price = fromMicro(priceMicro);
    room.lowPotMode = room.pot < rCfg.MIN_POT_TARGET;
    room.updatedAtMs = now;

    // Persist press events
    for (const ev of executedEvents) {
      const evtTs = now - (crashedInTick ? 2 : 0) + ev.offsetMs;
      const evtRef = db.collection('roomEvents').doc(makeEventId(evtTs));
      tx.set(evtRef, {
        roomId: room.id,
        roundId: room.roundId,
        type: 'PRESS',
        actorUid: ev.uid,
        actorName: ev.displayName,
        message: ev.message.slice(0, 200),
        amount: ev.amount,
        createdAtMs: evtTs,
      });
    }

    if (crashedInTick) {
      const settled = settleRoomInTx(tx, roomRef, secretRef, room, serverSeed, playerDocsMap, now + 5, {
        isCrash: true,
        byHardCap: false,
      });
      return { status: 200, processed: true, crashed: true, executedCount: executedEvents.length, ...settled };
    }

    for (const [uid, pData] of playerDocsMap.entries()) {
      tx.set(db.collection('leaderboard').doc(uid), pData);
    }
    tx.set(roomRef, room);
    return { status: 200, processed: true, crashed: false, executedCount: executedEvents.length, room };
  });
}

const app = express();
app.use(express.json({ limit: '64kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', version: '4.1.0', timestamp: Date.now() });
});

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
    const { room, secret } = makeFreshRoom(id, rawName, Math.round(initialPot), Date.now());
    await Promise.all([
      db.collection('rooms').doc(id).set(room),
      db.collection('roomSecrets').doc(id).set(secret),
    ]);
    res.status(201).json({ ok: true, room });
  } catch (err) {
    console.error('Create room error:', err);
    res.status(500).json({ error: 'สร้างห้องไม่สำเร็จ' });
  }
});

app.post('/api/profile/topup', requireAuth, async (req, res) => {
  try {
    const now = Date.now();
    const playerRef = db.collection('leaderboard').doc(req.user.uid);
    const player = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      const data = snap.exists
        ? snap.data()
        : makeFreshPlayer(req.user.uid, req.user.displayName, req.user.photoURL, now);
      data.balance = fromMicro(toMicro(data.balance) + toMicro(CFG.REBUY_AMOUNT));
      data.rebuy = fromMicro(toMicro(data.rebuy) + toMicro(CFG.REBUY_AMOUNT));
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

// Enqueue press into the next 1-second Batch Tick (eliminates ping advantage)
app.post('/api/rooms/:roomId/press', requireAuth, async (req, res) => {
  try {
    const roomId = String(req.params.roomId || '').trim();
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(roomId)) {
      return res.status(400).json({ error: 'รหัสห้องไม่ถูกต้อง' });
    }
    const roomRef = db.collection('rooms').doc(roomId);
    const playerRef = db.collection('leaderboard').doc(req.user.uid);
    const now = Date.now();

    const result = await db.runTransaction(async (tx) => {
      const [roomSnap, playerSnap] = await Promise.all([tx.get(roomRef), tx.get(playerRef)]);
      if (!roomSnap.exists) return { status: 404, error: 'ไม่พบห้องนี้' };
      const room = { ...roomSnap.data(), pendingQueue: { ...(roomSnap.data().pendingQueue || {}) } };

      if (room.intermissionUntilMs && now < room.intermissionUntilMs) {
        return { status: 409, error: 'รอสักครู่ กำลังเริ่มรอบถัดไป' };
      }
      if (room.pendingQueue[req.user.uid]) {
        return { status: 429, error: 'คุณอยู่ในคิว Batch Tick รอบนี้แล้ว' };
      }

      const player = playerSnap.exists
        ? playerSnap.data()
        : makeFreshPlayer(req.user.uid, req.user.displayName, req.user.photoURL, now);
      const isLate = roomPhase(room, now) === 'LATE';
      const effPrice = fromMicro(isLate ? Math.floor((toMicro(room.price) * 18) / 10) : toMicro(room.price));

      if (player.balance < effPrice) {
        return { status: 400, error: `เงินไม่พอ (ต้องใช้ ฿${effPrice.toFixed(2)}) กดปุ่ม +฿1,000 เพื่อเติมเงิน` };
      }

      if (!playerSnap.exists) tx.set(playerRef, player);

      room.pendingQueue[req.user.uid] = {
        displayName: req.user.displayName,
        photoURL: req.user.photoURL,
        queuedAtMs: now,
      };
      room.queuedCount = Object.keys(room.pendingQueue).length;
      if (!room.nextTickAtMs || room.nextTickAtMs <= now) {
        room.nextTickAtMs = now + TICK_MS;
      }
      room.updatedAtMs = now;
      tx.set(roomRef, room);

      return {
        status: 200,
        queued: true,
        tick: (room.tick || 0) + 1,
        nextTickAtMs: room.nextTickAtMs,
        queuedCount: room.queuedCount,
      };
    });

    res.status(result.status).json(result);
  } catch (err) {
    console.error('Enqueue press error:', err);
    res.status(500).json({ error: 'เข้าคิวกดปุ่มไม่สำเร็จ' });
  }
});

// Process Batch Tick or settle expired timer atomically
app.post('/api/rooms/:roomId/tick', requireAuth, async (req, res) => {
  try {
    const roomId = String(req.params.roomId || '').trim();
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(roomId)) {
      return res.status(400).json({ error: 'รหัสห้องไม่ถูกต้อง' });
    }
    const result = await executeRoomTick(roomId, false);
    res.status(result.status).json(result);
  } catch (err) {
    console.error('Tick error:', err);
    res.status(500).json({ error: 'ประมวลผล Batch Tick ไม่สำเร็จ' });
  }
});

app.post('/api/rooms/:roomId/settle', requireAuth, async (req, res) => {
  try {
    const roomId = String(req.params.roomId || '').trim();
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(roomId)) {
      return res.status(400).json({ error: 'รหัสห้องไม่ถูกต้อง' });
    }
    const result = await executeRoomTick(roomId, true);
    res.status(result.status).json(result);
  } catch (err) {
    console.error('Settle error:', err);
    res.status(500).json({ error: 'ปิดรอบไม่สำเร็จ' });
  }
});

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
  console.log(`Red Button Arena v4.1 server listening at http://localhost:${PORT}`);
});
