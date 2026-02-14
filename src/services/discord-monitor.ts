import { Client, GatewayIntentBits, Message, Events } from 'discord.js';
import { config } from '../config';
import { logger } from '../utils/logger';
import { TokenSignal } from '../types';

type SignalHandler = (signal: TokenSignal) => Promise<void>;

// Regex patterns for Solana token addresses and common token mention formats
const SOLANA_ADDRESS_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const TOKEN_MENTION_RE = /\$([A-Za-z]{2,10})\b/g; // e.g. $BONK, $WIF
const CA_LABEL_RE = /(?:CA|contract|address|mint)[:\s]+([1-9A-HJ-NP-Za-km-z]{32,44})/gi;

export class DiscordMonitor {
  private client: Client;
  private handlers: SignalHandler[] = [];
  private watchedChannels: Set<string>;

  constructor() {
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
      ],
    });
    this.watchedChannels = new Set(config.discord.channelIds);
  }

  onSignal(handler: SignalHandler): void {
    this.handlers.push(handler);
  }

  async start(): Promise<void> {
    this.client.on(Events.ClientReady, (c) => {
      logger.info(`Discord bot logged in as ${c.user.tag}`);
      logger.info(`Watching channels: ${[...this.watchedChannels].join(', ')}`);
    });

    this.client.on(Events.MessageCreate, async (message) => {
      await this.handleMessage(message);
    });

    await this.client.login(config.discord.botToken);
  }

  async stop(): Promise<void> {
    this.client.destroy();
    logger.info('Discord bot disconnected');
  }

  private async handleMessage(message: Message): Promise<void> {
    // Ignore bot messages
    if (message.author.bot) return;

    // Only process messages in watched channels
    if (!this.watchedChannels.has(message.channelId)) return;

    // Only process messages from the target guild
    if (message.guildId !== config.discord.guildId) return;

    const content = message.content;
    const addresses = this.extractTokenAddresses(content);

    if (addresses.length === 0) {
      return;
    }

    logger.info(`Token signal detected in #${message.channel}`, {
      addresses,
      author: message.author.username,
      messageId: message.id,
    });

    for (const addr of addresses) {
      const symbol = this.extractSymbolNearAddress(content, addr);
      const signal: TokenSignal = {
        tokenAddress: addr,
        tokenSymbol: symbol || 'UNKNOWN',
        tokenName: symbol || 'Unknown Token',
        chain: 'solana',
        sourceChannel: message.channelId,
        sourceMessageId: message.id,
        mentionedBy: message.author.username,
        detectedAt: new Date(),
        rawMessage: content.slice(0, 500),
      };

      for (const handler of this.handlers) {
        try {
          await handler(signal);
        } catch (err) {
          logger.error('Signal handler error', { error: err, signal });
        }
      }
    }
  }

  /**
   * Extract Solana token addresses from message content.
   * Prioritises explicitly labelled CAs, then falls back to bare address matches.
   */
  private extractTokenAddresses(content: string): string[] {
    const found = new Set<string>();

    // Labelled CAs (e.g. "CA: AbC123...")
    let match: RegExpExecArray | null;
    while ((match = CA_LABEL_RE.exec(content)) !== null) {
      found.add(match[1]);
    }

    // Bare Solana addresses
    while ((match = SOLANA_ADDRESS_RE.exec(content)) !== null) {
      // Filter out common false positives (Discord snowflakes are numeric only)
      if (/[A-Za-z]/.test(match[0])) {
        found.add(match[0]);
      }
    }

    return [...found];
  }

  /**
   * Try to find a $SYMBOL mention near an address in the message.
   */
  private extractSymbolNearAddress(content: string, _address: string): string | null {
    const match = TOKEN_MENTION_RE.exec(content);
    TOKEN_MENTION_RE.lastIndex = 0; // reset global regex
    return match ? match[1].toUpperCase() : null;
  }
}
