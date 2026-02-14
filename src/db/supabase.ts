import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config';
import { logger } from '../utils/logger';
import {
  TokenSignal,
  Position,
  TradeOrder,
  TakeProfitTier,
  PortfolioState,
} from '../types';

let client: SupabaseClient;

export function getSupabase(): SupabaseClient {
  if (!client) {
    client = createClient(config.supabase.url, config.supabase.serviceKey);
  }
  return client;
}

// ── Signals ──────────────────────────────────────────────────

export async function insertSignal(signal: TokenSignal): Promise<string> {
  const db = getSupabase();
  const { data, error } = await db
    .from('signals')
    .insert({
      token_address: signal.tokenAddress,
      token_symbol: signal.tokenSymbol,
      token_name: signal.tokenName,
      chain: signal.chain,
      source_channel: signal.sourceChannel,
      source_message_id: signal.sourceMessageId,
      mentioned_by: signal.mentionedBy,
      raw_message: signal.rawMessage,
      detected_at: signal.detectedAt.toISOString(),
    })
    .select('id')
    .single();

  if (error) {
    // Duplicate message — already tracked
    if (error.code === '23505') {
      logger.warn('Duplicate signal ignored', { messageId: signal.sourceMessageId });
      throw new DuplicateSignalError(signal.sourceMessageId);
    }
    throw error;
  }
  return data.id;
}

export class DuplicateSignalError extends Error {
  constructor(messageId: string) {
    super(`Duplicate signal: ${messageId}`);
    this.name = 'DuplicateSignalError';
  }
}

export async function hasRecentSignalForToken(
  tokenAddress: string,
  withinMinutes: number = 60,
): Promise<boolean> {
  const db = getSupabase();
  const cutoff = new Date(Date.now() - withinMinutes * 60_000).toISOString();
  const { count, error } = await db
    .from('signals')
    .select('*', { count: 'exact', head: true })
    .eq('token_address', tokenAddress)
    .gte('detected_at', cutoff);

  if (error) throw error;
  return (count ?? 0) > 0;
}

// ── Positions ────────────────────────────────────────────────

export async function insertPosition(
  signalId: string,
  position: Omit<Position, 'id'>,
): Promise<string> {
  const db = getSupabase();
  const { data, error } = await db
    .from('positions')
    .insert({
      signal_id: signalId,
      token_address: position.tokenAddress,
      token_symbol: position.tokenSymbol,
      token_name: position.tokenName,
      chain: position.chain,
      entry_price_usd: position.entryPriceUsd,
      current_price_usd: position.currentPriceUsd,
      quantity_tokens: position.quantityTokens,
      remaining_tokens: position.remainingTokens,
      cost_basis_usd: position.costBasisUsd,
      current_value_usd: position.currentValueUsd,
      unrealized_pnl_pct: position.unrealizedPnlPct,
      realized_pnl_usd: position.realizedPnlUsd,
      status: position.status,
      take_profit_tiers: JSON.stringify(position.takeProfitTiers),
      stop_loss_pct: position.stopLossPct,
      opened_at: position.openedAt.toISOString(),
    })
    .select('id')
    .single();

  if (error) throw error;
  return data.id;
}

export async function getOpenPositions(): Promise<Position[]> {
  const db = getSupabase();
  const { data, error } = await db
    .from('positions')
    .select('*')
    .in('status', ['open', 'partially_closed'])
    .order('opened_at', { ascending: false });

  if (error) throw error;
  return (data ?? []).map(mapRowToPosition);
}

export async function updatePosition(
  id: string,
  updates: Partial<{
    current_price_usd: number;
    current_value_usd: number;
    unrealized_pnl_pct: number;
    realized_pnl_usd: number;
    remaining_tokens: number;
    status: string;
    take_profit_tiers: string;
    closed_at: string;
  }>,
): Promise<void> {
  const db = getSupabase();
  const { error } = await db
    .from('positions')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}

function mapRowToPosition(row: Record<string, unknown>): Position {
  return {
    id: row.id as string,
    tokenAddress: row.token_address as string,
    tokenSymbol: row.token_symbol as string,
    tokenName: row.token_name as string,
    chain: row.chain as string,
    entryPriceUsd: Number(row.entry_price_usd),
    currentPriceUsd: Number(row.current_price_usd),
    quantityTokens: Number(row.quantity_tokens),
    remainingTokens: Number(row.remaining_tokens),
    costBasisUsd: Number(row.cost_basis_usd),
    currentValueUsd: Number(row.current_value_usd),
    unrealizedPnlPct: Number(row.unrealized_pnl_pct),
    realizedPnlUsd: Number(row.realized_pnl_usd),
    status: row.status as Position['status'],
    takeProfitTiers: (typeof row.take_profit_tiers === 'string'
      ? JSON.parse(row.take_profit_tiers)
      : row.take_profit_tiers) as TakeProfitTier[],
    stopLossPct: Number(row.stop_loss_pct),
    signalSource: {} as TokenSignal, // populated separately if needed
    openedAt: new Date(row.opened_at as string),
    closedAt: row.closed_at ? new Date(row.closed_at as string) : undefined,
  };
}

// ── Trades ───────────────────────────────────────────────────

export async function insertTrade(trade: TradeOrder): Promise<string> {
  const db = getSupabase();
  const { data, error } = await db
    .from('trades')
    .insert({
      position_id: trade.positionId,
      token_address: trade.tokenAddress,
      token_symbol: trade.tokenSymbol,
      chain: trade.chain,
      direction: trade.direction,
      amount_usd: trade.amountUsd,
      status: trade.status,
      tx_hash: trade.txHash,
      price_at_execution: trade.priceAtExecution,
      nansen_order_id: trade.nansenOrderId,
      filled_at: trade.filledAt?.toISOString(),
    })
    .select('id')
    .single();

  if (error) throw error;
  return data.id;
}

export async function updateTrade(
  id: string,
  updates: Partial<{
    status: string;
    tx_hash: string;
    price_at_execution: number;
    filled_at: string;
  }>,
): Promise<void> {
  const db = getSupabase();
  const { error } = await db
    .from('trades')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}

// ── Portfolio Snapshots ──────────────────────────────────────

export async function insertPortfolioSnapshot(state: PortfolioState): Promise<void> {
  const db = getSupabase();
  const { error } = await db.from('portfolio_snapshots').insert({
    total_value_usd: state.totalValueUsd,
    cash_balance_usd: state.cashBalanceUsd,
    open_position_count: state.openPositions.length,
    total_realized_pnl: state.totalRealizedPnlUsd,
    snapshot_at: state.updatedAt.toISOString(),
  });
  if (error) throw error;
}
