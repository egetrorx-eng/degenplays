import { config } from '../config';
import { logger } from '../utils/logger';
import {
  TokenSignal,
  Position,
  TakeProfitTier,
  TradeOrder,
  PriceUpdate,
} from '../types';
import {
  insertSignal,
  insertPosition,
  insertTrade,
  updatePosition,
  updateTrade,
  getOpenPositions,
  hasRecentSignalForToken,
  DuplicateSignalError,
} from '../db/supabase';
import { NansenTrader } from './nansen-trader';
import { PriceMonitor } from './price-monitor';

export class PositionManager {
  private nansen: NansenTrader;
  private priceMonitor: PriceMonitor;
  private positions = new Map<string, Position>(); // positionId -> Position

  constructor(nansen: NansenTrader, priceMonitor: PriceMonitor) {
    this.nansen = nansen;
    this.priceMonitor = priceMonitor;
  }

  // ── Initialise from DB ───────────────────────────────────

  async loadOpenPositions(): Promise<void> {
    const open = await getOpenPositions();
    for (const pos of open) {
      this.positions.set(pos.id!, pos);
      this.priceMonitor.subscribe(pos.tokenAddress);
    }
    logger.info(`Loaded ${open.length} open positions from DB`);
  }

  // ── Handle a new signal from Discord ─────────────────────

  async handleSignal(signal: TokenSignal): Promise<void> {
    // Dedupe: skip if we already have a recent signal for this token
    const recent = await hasRecentSignalForToken(signal.tokenAddress, 60);
    if (recent) {
      logger.info('Skipping duplicate token signal', { token: signal.tokenSymbol });
      return;
    }

    // Persist signal
    let signalId: string;
    try {
      signalId = await insertSignal(signal);
    } catch (err) {
      if (err instanceof DuplicateSignalError) return;
      throw err;
    }

    logger.info('New signal recorded, executing buy', {
      token: signal.tokenSymbol,
      address: signal.tokenAddress,
    });

    // Determine buy size: 10% (configurable) of portfolio
    const portfolio = await this.nansen.getPortfolio();
    const buyAmountUsd =
      (portfolio.totalValueUsd * config.trading.portfolioAllocationPct) / 100;

    if (buyAmountUsd < 1) {
      logger.warn('Buy amount too small, skipping', { buyAmountUsd });
      return;
    }

    // Submit buy order
    const tradeResult = await this.nansen.executeTrade({
      tokenAddress: signal.tokenAddress,
      chain: signal.chain,
      action: 'buy',
      amountUsd: buyAmountUsd,
    });

    if (tradeResult.status === 'failed' || !tradeResult.orderId) {
      logger.error('Buy order failed', { error: tradeResult.error });
      return;
    }

    // Wait for fill
    const filled = await this.nansen.waitForFill(tradeResult.orderId);
    if (filled.status !== 'filled') {
      logger.error('Buy order did not fill', { orderId: tradeResult.orderId, status: filled.status });
      return;
    }

    const entryPrice = filled.executedPrice ?? 0;
    const quantity = filled.executedQuantity ?? 0;

    // Build take-profit tiers from config
    const tpTiers: TakeProfitTier[] = config.trading.takeProfitTiers.map(
      (targetPct, i) => ({
        targetPct,
        sellPct: config.trading.takeProfitSellPcts[i] ?? 33,
        triggered: false,
      }),
    );

    const position: Omit<Position, 'id'> = {
      tokenAddress: signal.tokenAddress,
      tokenSymbol: signal.tokenSymbol,
      tokenName: signal.tokenName,
      chain: signal.chain,
      entryPriceUsd: entryPrice,
      currentPriceUsd: entryPrice,
      quantityTokens: quantity,
      remainingTokens: quantity,
      costBasisUsd: filled.executedAmountUsd ?? buyAmountUsd,
      currentValueUsd: filled.executedAmountUsd ?? buyAmountUsd,
      unrealizedPnlPct: 0,
      realizedPnlUsd: 0,
      status: 'open',
      takeProfitTiers: tpTiers,
      stopLossPct: config.trading.stopLossPct,
      signalSource: signal,
      openedAt: new Date(),
    };

    const positionId = await insertPosition(signalId, position);

    // Log the initial buy trade
    const trade: TradeOrder = {
      positionId,
      tokenAddress: signal.tokenAddress,
      tokenSymbol: signal.tokenSymbol,
      chain: signal.chain,
      direction: 'buy',
      amountUsd: filled.executedAmountUsd ?? buyAmountUsd,
      status: 'filled',
      txHash: filled.txHash,
      priceAtExecution: entryPrice,
      filledAt: new Date(),
      createdAt: new Date(),
      nansenOrderId: tradeResult.orderId,
    };
    await insertTrade(trade);

    // Track in memory and subscribe to price updates
    const fullPosition = { ...position, id: positionId };
    this.positions.set(positionId, fullPosition);
    this.priceMonitor.subscribe(signal.tokenAddress);

    logger.info('Position opened', {
      positionId,
      token: signal.tokenSymbol,
      entryPrice,
      quantity,
      costBasis: position.costBasisUsd,
    });
  }

  // ── Price update handler (called from price monitor) ─────

  async onPriceUpdate(update: PriceUpdate): Promise<void> {
    for (const [posId, pos] of this.positions) {
      if (pos.tokenAddress !== update.tokenAddress) continue;
      if (pos.status === 'closed') continue;

      pos.currentPriceUsd = update.priceUsd;
      pos.currentValueUsd = pos.remainingTokens * update.priceUsd;
      pos.unrealizedPnlPct =
        ((update.priceUsd - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;

      // Check stop-loss
      if (pos.unrealizedPnlPct <= -pos.stopLossPct) {
        await this.executeStopLoss(posId, pos);
        continue;
      }

      // Check take-profit tiers
      await this.checkTakeProfitTiers(posId, pos);

      // Persist updated metrics
      await updatePosition(posId, {
        current_price_usd: pos.currentPriceUsd,
        current_value_usd: pos.currentValueUsd,
        unrealized_pnl_pct: pos.unrealizedPnlPct,
      });
    }
  }

  // ── Periodic position check (cron-driven fallback) ───────

  async checkAllPositions(): Promise<void> {
    for (const [posId, pos] of this.positions) {
      if (pos.status === 'closed') continue;

      // Fetch latest price from Nansen as fallback
      const price = this.priceMonitor.getLatestPrice(pos.tokenAddress)
        ?? await this.nansen.getTokenPrice(pos.tokenAddress, pos.chain);

      if (price == null) continue;

      const syntheticUpdate: PriceUpdate = {
        tokenAddress: pos.tokenAddress,
        chain: pos.chain,
        priceUsd: price,
        timestamp: new Date(),
      };
      await this.onPriceUpdate(syntheticUpdate);
    }
  }

  // ── Take-profit logic ────────────────────────────────────

  private async checkTakeProfitTiers(posId: string, pos: Position): Promise<void> {
    for (let i = 0; i < pos.takeProfitTiers.length; i++) {
      const tier = pos.takeProfitTiers[i];
      if (tier.triggered) continue;
      if (pos.unrealizedPnlPct < tier.targetPct) continue;

      logger.info(`Take-profit tier ${i + 1} triggered`, {
        positionId: posId,
        token: pos.tokenSymbol,
        targetPct: tier.targetPct,
        currentPnl: pos.unrealizedPnlPct.toFixed(2),
      });

      const sellTokens = pos.remainingTokens * (tier.sellPct / 100);
      const sellAmountUsd = sellTokens * pos.currentPriceUsd;

      const result = await this.nansen.executeTrade({
        tokenAddress: pos.tokenAddress,
        chain: pos.chain,
        action: 'sell',
        percentOfHolding: tier.sellPct,
      });

      if (result.orderId) {
        const filled = await this.nansen.waitForFill(result.orderId);
        if (filled.status === 'filled') {
          tier.triggered = true;
          const realizedAmount = filled.executedAmountUsd ?? sellAmountUsd;
          pos.remainingTokens -= filled.executedQuantity ?? sellTokens;
          pos.realizedPnlUsd += realizedAmount - (sellTokens * pos.entryPriceUsd);

          const trade: TradeOrder = {
            positionId: posId,
            tokenAddress: pos.tokenAddress,
            tokenSymbol: pos.tokenSymbol,
            chain: pos.chain,
            direction: 'sell',
            amountUsd: realizedAmount,
            status: 'filled',
            txHash: filled.txHash,
            priceAtExecution: filled.executedPrice,
            filledAt: new Date(),
            createdAt: new Date(),
            nansenOrderId: result.orderId,
          };
          const tradeId = await insertTrade(trade);
          await updateTrade(tradeId, { status: 'filled' });

          // Update position
          const allTriggered = pos.takeProfitTiers.every((t) => t.triggered);
          if (pos.remainingTokens <= 0 || allTriggered) {
            pos.status = 'closed';
            pos.closedAt = new Date();
            this.priceMonitor.unsubscribe(pos.tokenAddress);
          } else {
            pos.status = 'partially_closed';
          }

          await updatePosition(posId, {
            remaining_tokens: pos.remainingTokens,
            realized_pnl_usd: pos.realizedPnlUsd,
            status: pos.status,
            take_profit_tiers: JSON.stringify(pos.takeProfitTiers),
            closed_at: pos.closedAt?.toISOString(),
          });

          logger.info('Take-profit sell executed', {
            positionId: posId,
            tier: i + 1,
            realizedAmount,
            remaining: pos.remainingTokens,
          });
        }
      }
    }
  }

  // ── Stop-loss logic ──────────────────────────────────────

  private async executeStopLoss(posId: string, pos: Position): Promise<void> {
    logger.warn('Stop-loss triggered', {
      positionId: posId,
      token: pos.tokenSymbol,
      pnlPct: pos.unrealizedPnlPct.toFixed(2),
      stopLossPct: pos.stopLossPct,
    });

    const result = await this.nansen.executeTrade({
      tokenAddress: pos.tokenAddress,
      chain: pos.chain,
      action: 'sell',
      percentOfHolding: 100,
    });

    if (result.orderId) {
      const filled = await this.nansen.waitForFill(result.orderId);
      const realizedAmount = filled.executedAmountUsd ?? pos.remainingTokens * pos.currentPriceUsd;
      pos.realizedPnlUsd += realizedAmount - (pos.remainingTokens * pos.entryPriceUsd);

      const trade: TradeOrder = {
        positionId: posId,
        tokenAddress: pos.tokenAddress,
        tokenSymbol: pos.tokenSymbol,
        chain: pos.chain,
        direction: 'sell',
        amountUsd: realizedAmount,
        status: filled.status === 'filled' ? 'filled' : 'failed',
        txHash: filled.txHash,
        priceAtExecution: filled.executedPrice,
        filledAt: new Date(),
        createdAt: new Date(),
        nansenOrderId: result.orderId,
      };
      await insertTrade(trade);
    }

    pos.remainingTokens = 0;
    pos.status = 'closed';
    pos.closedAt = new Date();

    await updatePosition(posId, {
      remaining_tokens: 0,
      realized_pnl_usd: pos.realizedPnlUsd,
      status: 'closed',
      closed_at: pos.closedAt.toISOString(),
    });

    this.priceMonitor.unsubscribe(pos.tokenAddress);

    logger.info('Stop-loss sell executed, position closed', {
      positionId: posId,
      token: pos.tokenSymbol,
      realizedPnl: pos.realizedPnlUsd,
    });
  }
}
