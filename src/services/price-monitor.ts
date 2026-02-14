import WebSocket from 'ws';
import { config } from '../config';
import { logger } from '../utils/logger';
import { PriceUpdate } from '../types';

type PriceHandler = (update: PriceUpdate) => void;

/**
 * Maintains a WebSocket connection to a price feed (e.g. Birdeye)
 * and emits real-time price updates for subscribed tokens.
 */
export class PriceMonitor {
  private ws: WebSocket | null = null;
  private subscriptions = new Set<string>();
  private handlers: PriceHandler[] = [];
  private prices = new Map<string, number>(); // tokenAddress -> latest price
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private alive = false;

  onPrice(handler: PriceHandler): void {
    this.handlers.push(handler);
  }

  getLatestPrice(tokenAddress: string): number | undefined {
    return this.prices.get(tokenAddress);
  }

  subscribe(tokenAddress: string): void {
    this.subscriptions.add(tokenAddress);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendSubscribe(tokenAddress);
    }
  }

  unsubscribe(tokenAddress: string): void {
    this.subscriptions.delete(tokenAddress);
    this.prices.delete(tokenAddress);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendUnsubscribe(tokenAddress);
    }
  }

  start(): void {
    this.alive = true;
    this.connect();
  }

  stop(): void {
    this.alive = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    logger.info('Price monitor stopped');
  }

  // ── Internal ─────────────────────────────────────────────

  private connect(): void {
    if (!this.alive) return;

    const url = config.price.wsUrl;
    logger.info('Connecting to price feed', { url });

    this.ws = new WebSocket(url, {
      headers: config.price.apiKey
        ? { 'X-API-KEY': config.price.apiKey }
        : undefined,
    });

    this.ws.on('open', () => {
      logger.info('Price feed connected');
      // Re-subscribe to all tracked tokens
      for (const addr of this.subscriptions) {
        this.sendSubscribe(addr);
      }
    });

    this.ws.on('message', (raw: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(raw.toString());
        this.handlePriceMessage(msg);
      } catch {
        // ignore non-JSON frames
      }
    });

    this.ws.on('close', () => {
      logger.warn('Price feed disconnected');
      this.scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      logger.error('Price feed error', { error: err.message });
      this.ws?.close();
    });
  }

  private scheduleReconnect(): void {
    if (!this.alive) return;
    const delayMs = 5_000;
    logger.info(`Reconnecting to price feed in ${delayMs}ms`);
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
  }

  private sendSubscribe(tokenAddress: string): void {
    this.ws?.send(
      JSON.stringify({
        type: 'subscribe',
        data: { type: 'TOKEN_PRICE', address: tokenAddress, chain: 'solana' },
      }),
    );
  }

  private sendUnsubscribe(tokenAddress: string): void {
    this.ws?.send(
      JSON.stringify({
        type: 'unsubscribe',
        data: { type: 'TOKEN_PRICE', address: tokenAddress },
      }),
    );
  }

  /**
   * Parse incoming price message.
   * The exact format depends on the price provider.  This handles a generic
   * { type: "TOKEN_PRICE", data: { address, priceUsd, ... } } shape.
   */
  private handlePriceMessage(msg: Record<string, unknown>): void {
    const data = msg.data as Record<string, unknown> | undefined;
    if (!data || typeof data.address !== 'string' || typeof data.priceUsd !== 'number') {
      return;
    }

    const address = data.address;
    const priceUsd = data.priceUsd as number;

    this.prices.set(address, priceUsd);

    const update: PriceUpdate = {
      tokenAddress: address,
      chain: 'solana',
      priceUsd,
      timestamp: new Date(),
    };

    for (const handler of this.handlers) {
      try {
        handler(update);
      } catch (err) {
        logger.error('Price handler error', { error: err });
      }
    }
  }
}
