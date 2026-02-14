import cron from 'node-cron';
import { config } from './config';
import { logger } from './utils/logger';
import { DiscordMonitor } from './services/discord-monitor';
import { NansenTrader } from './services/nansen-trader';
import { PriceMonitor } from './services/price-monitor';
import { PositionManager } from './services/position-manager';
import { PortfolioTracker } from './services/portfolio-tracker';

async function main(): Promise<void> {
  logger.info('Starting DegenPlays bot...');

  // ── Instantiate services ────────────────────────────────
  const nansen = new NansenTrader();
  const priceMonitor = new PriceMonitor();
  const positionManager = new PositionManager(nansen, priceMonitor);
  const portfolioTracker = new PortfolioTracker(nansen, priceMonitor);
  const discordMonitor = new DiscordMonitor();

  // ── Wire up event handlers ──────────────────────────────

  // Discord signal → position manager
  discordMonitor.onSignal(async (signal) => {
    await positionManager.handleSignal(signal);
  });

  // Price updates → position manager (TP / SL checks)
  priceMonitor.onPrice((update) => {
    positionManager.onPriceUpdate(update).catch((err) => {
      logger.error('Error processing price update', { error: err });
    });
  });

  // ── Load existing positions ─────────────────────────────
  await positionManager.loadOpenPositions();

  // ── Start services ──────────────────────────────────────
  priceMonitor.start();
  await discordMonitor.start();

  logger.info('All services started');

  // ── Scheduled tasks ─────────────────────────────────────

  // Periodic position check (fallback for missed WS updates)
  const checkIntervalSec = config.trading.positionCheckIntervalSeconds;
  const cronExpr = `*/${checkIntervalSec} * * * * *`; // every N seconds
  cron.schedule(cronExpr, async () => {
    try {
      await positionManager.checkAllPositions();
    } catch (err) {
      logger.error('Position check cron error', { error: err });
    }
  });

  // Portfolio snapshot every 5 minutes
  cron.schedule('*/5 * * * *', async () => {
    try {
      await portfolioTracker.snapshot();
    } catch (err) {
      logger.error('Portfolio snapshot cron error', { error: err });
    }
  });

  // Log position summary every 15 minutes
  cron.schedule('*/15 * * * *', async () => {
    try {
      await portfolioTracker.logSummary();
    } catch (err) {
      logger.error('Portfolio summary cron error', { error: err });
    }
  });

  logger.info('Cron jobs scheduled', {
    positionCheck: `every ${checkIntervalSec}s`,
    portfolioSnapshot: 'every 5 min',
    positionSummary: 'every 15 min',
  });

  // ── Graceful shutdown ───────────────────────────────────

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down...`);
    await discordMonitor.stop();
    priceMonitor.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('Fatal error', { error: err });
  process.exit(1);
});
