import { logger } from '../utils/logger';
import { PortfolioState } from '../types';
import { getOpenPositions, insertPortfolioSnapshot } from '../db/supabase';
import { NansenTrader } from './nansen-trader';
import { PriceMonitor } from './price-monitor';

/**
 * Periodically snapshots portfolio state for historical tracking and
 * provides a real-time summary of positions and PnL.
 */
export class PortfolioTracker {
  private nansen: NansenTrader;
  private priceMonitor: PriceMonitor;

  constructor(nansen: NansenTrader, priceMonitor: PriceMonitor) {
    this.nansen = nansen;
    this.priceMonitor = priceMonitor;
  }

  /**
   * Build a snapshot of the current portfolio state and persist it.
   */
  async snapshot(): Promise<PortfolioState> {
    const nansenPortfolio = await this.nansen.getPortfolio();
    const openPositions = await getOpenPositions();

    // Update each position with latest price
    for (const pos of openPositions) {
      const price = this.priceMonitor.getLatestPrice(pos.tokenAddress);
      if (price != null) {
        pos.currentPriceUsd = price;
        pos.currentValueUsd = pos.remainingTokens * price;
        pos.unrealizedPnlPct =
          ((price - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;
      }
    }

    const totalRealizedPnl = openPositions.reduce(
      (sum, p) => sum + p.realizedPnlUsd,
      0,
    );

    const positionsValue = openPositions.reduce(
      (sum, p) => sum + p.currentValueUsd,
      0,
    );

    const state: PortfolioState = {
      totalValueUsd: nansenPortfolio.totalValueUsd,
      cashBalanceUsd: nansenPortfolio.totalValueUsd - positionsValue,
      openPositions,
      totalRealizedPnlUsd: totalRealizedPnl,
      updatedAt: new Date(),
    };

    await insertPortfolioSnapshot(state);

    logger.info('Portfolio snapshot saved', {
      totalValue: state.totalValueUsd.toFixed(2),
      cash: state.cashBalanceUsd.toFixed(2),
      openPositions: openPositions.length,
      realizedPnl: totalRealizedPnl.toFixed(2),
    });

    return state;
  }

  /**
   * Log a summary of all open positions to the console/logs.
   */
  async logSummary(): Promise<void> {
    const positions = await getOpenPositions();

    if (positions.length === 0) {
      logger.info('No open positions');
      return;
    }

    logger.info('=== Open Positions Summary ===');
    for (const pos of positions) {
      const price = this.priceMonitor.getLatestPrice(pos.tokenAddress) ?? pos.currentPriceUsd;
      const pnlPct = ((price - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;
      const value = pos.remainingTokens * price;

      logger.info(
        `  ${pos.tokenSymbol}: entry=$${pos.entryPriceUsd.toFixed(6)} ` +
        `now=$${price.toFixed(6)} PnL=${pnlPct.toFixed(1)}% ` +
        `value=$${value.toFixed(2)} remaining=${pos.remainingTokens.toFixed(4)} ` +
        `[${pos.status}]`,
      );

      const triggeredTiers = pos.takeProfitTiers
        .filter((t) => t.triggered)
        .map((t) => `+${t.targetPct}%`);
      if (triggeredTiers.length > 0) {
        logger.info(`    TP triggered: ${triggeredTiers.join(', ')}`);
      }
    }
    logger.info('==============================');
  }
}
