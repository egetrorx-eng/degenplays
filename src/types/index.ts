// ── Token Signal ──────────────────────────────────────────────

export interface TokenSignal {
  tokenAddress: string;
  tokenSymbol: string;
  tokenName: string;
  chain: string;
  sourceChannel: string;
  sourceMessageId: string;
  mentionedBy: string;
  detectedAt: Date;
  rawMessage: string;
}

// ── Trading ──────────────────────────────────────────────────

export type TradeDirection = 'buy' | 'sell';
export type TradeStatus = 'pending' | 'submitted' | 'filled' | 'failed' | 'cancelled';

export interface TradeOrder {
  id?: string;
  positionId: string;
  tokenAddress: string;
  tokenSymbol: string;
  chain: string;
  direction: TradeDirection;
  amountUsd: number;
  status: TradeStatus;
  txHash?: string;
  priceAtExecution?: number;
  filledAt?: Date;
  createdAt: Date;
  nansenOrderId?: string;
}

// ── Position ─────────────────────────────────────────────────

export type PositionStatus = 'open' | 'partially_closed' | 'closed';

export interface TakeProfitTier {
  targetPct: number;   // e.g. 25 means +25%
  sellPct: number;     // e.g. 33 means sell 33% of remaining
  triggered: boolean;
}

export interface Position {
  id?: string;
  tokenAddress: string;
  tokenSymbol: string;
  tokenName: string;
  chain: string;
  entryPriceUsd: number;
  currentPriceUsd: number;
  quantityTokens: number;
  remainingTokens: number;
  costBasisUsd: number;
  currentValueUsd: number;
  unrealizedPnlPct: number;
  realizedPnlUsd: number;
  status: PositionStatus;
  takeProfitTiers: TakeProfitTier[];
  stopLossPct: number;
  signalSource: TokenSignal;
  openedAt: Date;
  closedAt?: Date;
}

// ── Portfolio ────────────────────────────────────────────────

export interface PortfolioState {
  totalValueUsd: number;
  cashBalanceUsd: number;
  openPositions: Position[];
  totalRealizedPnlUsd: number;
  updatedAt: Date;
}

// ── Price Feed ───────────────────────────────────────────────

export interface PriceUpdate {
  tokenAddress: string;
  chain: string;
  priceUsd: number;
  timestamp: Date;
}

// ── Nansen API ───────────────────────────────────────────────

export interface NansenTradeRequest {
  tokenAddress: string;
  chain: string;
  action: 'buy' | 'sell';
  amountUsd?: number;
  percentOfHolding?: number;
}

export interface NansenTradeResponse {
  orderId: string;
  status: string;
  txHash?: string;
  executedPrice?: number;
  executedAmountUsd?: number;
  executedQuantity?: number;
  error?: string;
}

export interface NansenPortfolioResponse {
  totalValueUsd: number;
  holdings: NansenHolding[];
}

export interface NansenHolding {
  tokenAddress: string;
  chain: string;
  symbol: string;
  balance: number;
  valueUsd: number;
  priceUsd: number;
}
