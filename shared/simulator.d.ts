import type { AgentId, ArenaConfig, MyBotConfig } from './engine.js';

export interface SimAgentMetrics {
  id: AgentId;
  name: string;
  balance: number;
  rebuy: number;
  wins: number;
  winRate: number;
  totalPresses: number;
  avgPressesPerRound: number;
  totalDivs: number;
  netPnl: number;
  evPerRound: number;
  maxDrawdown: number;
}

export interface MonteCarloResult {
  rounds: number;
  paceMs: number;
  cdEnabled: boolean;
  cfg: ArenaConfig;
  avgPot: number;
  maxPot: number;
  avgPressesPerRound: number;
  crashes: number;
  crashRate: number;
  hardCapEnds: number;
  timeoutNoPress: number;
  houseRake: number;
  totalVolume: number;
  finalPot: number;
  finalSeed: number;
  invariantOk: boolean;
  invariantFailures: number;
  maxInvariantDiff: number;
  topAgent: string;
  agents: SimAgentMetrics[];
  equityCurve: Array<{
    round: number;
    you: number;
    dividend: number;
    pumper: number;
    sniper: number;
    pot: number;
  }>;
}

export interface BotOptimizationResult {
  label: string;
  config: MyBotConfig;
  netPnl: number;
  evPerRound: number;
  winRate: number;
  totalDivs: number;
  maxDrawdown: number;
  invariantOk: boolean;
}

export function runMonteCarlo(options?: {
  rounds?: number;
  paceMs?: number;
  cdEnabled?: boolean;
  botRebuy?: boolean;
  myBotOn?: boolean;
  myBotCfg?: MyBotConfig;
  cfg?: Partial<ArenaConfig>;
  seed?: number | null;
  samplePoints?: number;
}): MonteCarloResult;

export function optimizeMyBot(options?: {
  roundsPerCandidate?: number;
  paceMs?: number;
  cdEnabled?: boolean;
  cfg?: Partial<ArenaConfig>;
  seed?: number;
}): BotOptimizationResult[];
