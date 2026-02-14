import axios, { AxiosInstance } from 'axios';
import { config } from '../config';
import { logger } from '../utils/logger';
import {
  NansenTradeRequest,
  NansenTradeResponse,
  NansenPortfolioResponse,
} from '../types';

/**
 * Client for Nansen's agentic trading API.
 *
 * Endpoints are based on the publicly documented Nansen Pro API.
 * Adjust paths if the actual API differs.
 */
export class NansenTrader {
  private http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      baseURL: config.nansen.baseUrl,
      headers: {
        'x-api-key': config.nansen.apiKey,
        'Content-Type': 'application/json',
      },
      timeout: 30_000,
    });
  }

  // ── Execute a trade ──────────────────────────────────────

  async executeTrade(request: NansenTradeRequest): Promise<NansenTradeResponse> {
    logger.info('Submitting trade to Nansen', { request });

    try {
      const { data } = await this.http.post<NansenTradeResponse>(
        '/v1/agentic/trade',
        {
          token_address: request.tokenAddress,
          chain: request.chain,
          action: request.action,
          amount_usd: request.amountUsd,
          percent_of_holding: request.percentOfHolding,
        },
      );

      logger.info('Nansen trade response', { data });
      return data;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error('Nansen trade failed', { error: message, request });
      return {
        orderId: '',
        status: 'failed',
        error: message,
      };
    }
  }

  // ── Poll order status ────────────────────────────────────

  async getOrderStatus(orderId: string): Promise<NansenTradeResponse> {
    try {
      const { data } = await this.http.get<NansenTradeResponse>(
        `/v1/agentic/trade/${orderId}`,
      );
      return data;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error('Failed to fetch order status', { orderId, error: message });
      throw err;
    }
  }

  /**
   * Poll until order reaches a terminal state (filled / failed / cancelled).
   */
  async waitForFill(
    orderId: string,
    maxAttempts: number = 20,
    intervalMs: number = 3_000,
  ): Promise<NansenTradeResponse> {
    for (let i = 0; i < maxAttempts; i++) {
      const status = await this.getOrderStatus(orderId);
      if (['filled', 'failed', 'cancelled'].includes(status.status)) {
        return status;
      }
      await sleep(intervalMs);
    }
    logger.warn('Order fill polling timed out', { orderId });
    return { orderId, status: 'pending' };
  }

  // ── Portfolio ────────────────────────────────────────────

  async getPortfolio(): Promise<NansenPortfolioResponse> {
    try {
      const { data } = await this.http.get<NansenPortfolioResponse>(
        '/v1/agentic/portfolio',
      );
      return data;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error('Failed to fetch Nansen portfolio', { error: message });
      throw err;
    }
  }

  // ── Token price via Nansen (fallback) ────────────────────

  async getTokenPrice(tokenAddress: string, chain: string = 'solana'): Promise<number | null> {
    try {
      const { data } = await this.http.get<{ priceUsd: number }>(
        `/v1/token/${chain}/${tokenAddress}/price`,
      );
      return data.priceUsd;
    } catch {
      return null;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
