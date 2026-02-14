import dotenv from 'dotenv';
dotenv.config();

function required(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required env var: ${key}`);
  }
  return value;
}

function optionalNumber(key: string, defaultValue: number): number {
  const value = process.env[key];
  return value ? Number(value) : defaultValue;
}

function optionalNumberArray(key: string, defaultValue: number[]): number[] {
  const value = process.env[key];
  return value ? value.split(',').map(Number) : defaultValue;
}

export const config = {
  discord: {
    botToken: required('DISCORD_BOT_TOKEN'),
    guildId: required('DISCORD_GUILD_ID'),
    channelIds: required('DISCORD_CHANNEL_IDS').split(',').map(s => s.trim()),
  },
  nansen: {
    apiKey: required('NANSEN_API_KEY'),
    baseUrl: process.env.NANSEN_API_BASE_URL || 'https://api.nansen.ai',
  },
  supabase: {
    url: required('SUPABASE_URL'),
    serviceKey: required('SUPABASE_SERVICE_KEY'),
  },
  trading: {
    portfolioAllocationPct: optionalNumber('PORTFOLIO_ALLOCATION_PCT', 10),
    takeProfitTiers: optionalNumberArray('TAKE_PROFIT_TIERS', [25, 50, 100]),
    takeProfitSellPcts: optionalNumberArray('TAKE_PROFIT_SELL_PCTS', [33, 33, 34]),
    stopLossPct: optionalNumber('STOP_LOSS_PCT', 20),
    positionCheckIntervalSeconds: optionalNumber('POSITION_CHECK_INTERVAL_SECONDS', 30),
  },
  price: {
    wsUrl: process.env.PRICE_WS_URL || 'wss://public-api.birdeye.so/socket',
    apiKey: process.env.PRICE_API_KEY || '',
  },
} as const;
