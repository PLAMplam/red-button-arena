export type AgentId = 'you' | 'dividend' | 'pumper' | 'sniper';
export type GamePhase = 'EARLY' | 'MID' | 'NORMAL' | 'LATE';

export const UNIT: number;
export const SCALE_BIG: bigint;

export interface ArenaConfig {
  POT_SHARE: number;
  DIV_SHARE: number;
  SEED_SHARE: number;
  FEE_SHARE: number;
  LATE_MULT: number;
  MID_MULT: number;
  MID_START: number;
  MID_END: number;
  BASE_CRASH: number;
  INITIAL_POT: number;
  MIN_PRICE: number;
  PRICE_POT_RATIO: number;
  PRICE_STEP_RATIO: number;
  MIN_POT_TARGET: number;
  ANTI_DEATH_SPIRAL: boolean;
  NORMAL_BASE_PAYOUT: number;
  LOW_POT_BASE_PAYOUT: number;
  MAX_PAYOUT_RATIO: number;
  PAYOUT_STEP_PER_PRESS: number;
  SEED_RELEASE_RATIO: number;
  SEED_RELEASE_LOW_RATIO: number;
  RATE_LIMIT_MS: number;
  BASE_PACE_MS: number;
  START_TIMER: number;
  MAX_TIMER: number;
  HARD_CAP_SEC: number;
  LATE_WINDOW_SEC: number;
  REBUY_AMOUNT: number;
  INTERMISSION_MS: number;
  GLOBAL_CD_MS: number;
  CD_END_BUFFER_SEC: number;
  TICK_SEC: number;
}

export interface RevealedRound {
  roundId: number;
  isCrash: boolean;
  leader: string | null;
  presses: number;
  payout: number;
  lowPotMode: boolean;
  serverSeed: string;
  seedHash: string;
}

export interface AgentState {
  start: number;
  balance: number;
  rebuy: number;
  presses: number;
  totalPresses: number;
  shares: number;
  debt: number;
  wins: number;
  totalDivs: number;
  lastCall: number;
}

export interface MyBotConfig {
  name?: string;
  early: boolean;
  mid: boolean;
  normal: boolean;
  late: boolean;
  roi: number;
  max: number;
  prob: number;
  stopLoss: number;
  takeProfit: number;
  minPot: number;
  normalizePace?: boolean;
}

export interface RoundSummary {
  roundId: number;
  outcome: 'WIN' | 'CRASH' | 'TIMEOUT';
  winner: AgentId | null;
  byHardCap: boolean;
  lowPotMode: boolean;
  endPot: number;
  potAfter: number;
  winAmount: number;
  totalPresses: number;
  crashProbAtEnd: number;
  houseRake: number;
  totalVolume: number;
  pnls: Record<AgentId, number>;
}

export interface LogEntry {
  msg: string;
  cls: string;
  ts: number;
}

export interface ArenaState {
  cfg: ArenaConfig;
  roundId: number;
  pot: number;
  nextSeed: number;
  divPool: number;
  basePrice: number;
  price: number;
  timer: number;
  roundElapsed: number;
  globalCdMs: number;
  leader: AgentId | null;
  totalPresses: number;
  totalShares: number;
  profitPerShare: number;
  houseRake: number;
  totalVolume: number;
  totalRebuy: number;
  crashes: number;
  lowPotRounds: number;
  ticks: number;
  simTimeMs: number;
  initialSupply: number;
  serverSeed: string;
  seedHash: string;
  lastRevealed: RevealedRound | null;
  potHistory: number[];
  pnlHistory: Array<{ roundId: number } & Record<AgentId, number>>;
  roundHistory: RoundSummary[];
  logs: LogEntry[];
  agents: Record<AgentId, AgentState>;
  lastBanner: { title: string; sub: string; cls: 'info' | 'win' | 'crash' };
}

export const DEFAULT_CFG: ArenaConfig;
export const PACES: Array<{ label: string; ms: number }>;
export const NAMES: Record<AgentId, string>;
export const BOT_IDS: AgentId[];
export const ALL_AGENT_IDS: AgentId[];
export const BUILTIN_PRESETS: Record<'div' | 'pump' | 'snip' | 'bal', MyBotConfig>;

export function toMicro(amount: number): number;
export function fromMicro(micro: number): number;
export function createSeededRng(seed?: number): () => number;
export function sha256Hex(message: string): string;
export function generateSeedPair(rng?: () => number): { serverSeed: string; seedHash: string };
export function provablyFairCrashRoll(serverSeed: string, pressNumber: number): number;
export function sortBatchQueueProvablyFair(pids: string[], serverSeed: string, tick: number): string[];
export function verifyRevealedRound(revealed: RevealedRound | null): {
  valid: boolean;
  computedHash: string;
  crashRoll: number | null;
};
export function normalizeConfig(partial?: Partial<ArenaConfig>): ArenaConfig;
export function calcBasePrice(pot: number, cfg?: ArenaConfig): number;
export function isLowPotMode(pot: number, cfg?: ArenaConfig): boolean;
export function createInitialState(cfgInput?: Partial<ArenaConfig>, rng?: () => number): ArenaState;
export function getCurrentPhase(state: ArenaState, cfg?: ArenaConfig): GamePhase;
export function getEffectivePrice(state: ArenaState, cfg?: ArenaConfig): number;
export function getPayoutRatio(totalPresses: number, pot?: number | null, cfg?: ArenaConfig): number;
export function getRealROI(state: ArenaState, cfg?: ArenaConfig): number;
export function getCrashProb(totalPresses: number, cfg?: ArenaConfig): number;
export function getNextShareWeight(state: ArenaState, cfg?: ArenaConfig): number;
export function pendingDiv(state: ArenaState, id: AgentId): number;
export function getAgentPnl(state: ArenaState, id: AgentId): number;
export function checkInvariant(state: ArenaState): { ok: boolean; diff: number };
export function adjProb(baseProb: number, paceMs: number, basePaceMs?: number): number;
export function rebuyAgent(state: ArenaState, id: AgentId, needed: number): number;
export function topUpAgent(state: ArenaState, id: AgentId, amount?: number | null): number;
export function pressButton(
  state: ArenaState,
  id: AgentId,
  opts?: {
    isAuto?: boolean;
    botRebuy?: boolean;
    cdEnabled?: boolean;
    rng?: () => number;
    useProvablyFairCrash?: boolean;
    recordLogs?: boolean;
    recordHistory?: boolean;
  }
): {
  pressed: boolean;
  crashed: boolean;
  paid?: number;
  weight?: number;
  roundSummary?: RoundSummary;
};
export function endRound(
  state: ArenaState,
  isCrash: boolean,
  byHardCap: boolean,
  opts?: { recordLogs?: boolean; recordHistory?: boolean; rng?: () => number }
): RoundSummary;
export function shouldMyBotTriggerRiskStop(
  state: ArenaState,
  myBotCfg: MyBotConfig
): { stopped: boolean; reason: 'STOP_LOSS' | 'TAKE_PROFIT' | null; pnl: number };
export function stepBots(
  state: ArenaState,
  opts?: {
    paceMs?: number;
    myBotOn?: boolean;
    myBotCfg?: MyBotConfig;
    botRebuy?: boolean;
    cdEnabled?: boolean;
    rng?: () => number;
    useProvablyFairCrash?: boolean;
    recordLogs?: boolean;
    recordHistory?: boolean;
  }
): {
  events: Array<{ id: AgentId; pressed: boolean; crashed: boolean; paid?: number; weight?: number }>;
  riskStop: { stopped: boolean; reason: 'STOP_LOSS' | 'TAKE_PROFIT' | null; pnl: number } | null;
};
export function roundHistoryToCsv(roundHistory: RoundSummary[]): string;
