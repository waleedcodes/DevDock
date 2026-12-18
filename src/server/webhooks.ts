import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DevDockEventBus } from './events.js';
import type { DevDockStorage } from './storage.js';
import type {
  WebhookChannelConfig,
  WebhookRecord,
  WebhookReplayRecord,
  WebhookSignatureInfo,
} from './types.js';

export interface CaptureWebhookInput {
  channel: string;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
  sourceIp: string;
}

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function getHeaderLower(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

export function verifyWebhookSignature(
  headers: Record<string, string>,
  body: string,
  secret: string | null,
): WebhookSignatureInfo {
  const stripeSig = getHeaderLower(headers, 'stripe-signature');
  if (stripeSig) {
    if (!secret) {
      return {
        provider: 'stripe',
        headerName: 'stripe-signature',
        verified: null,
        reason: 'Stripe signature header detected (set channel secret to verify)',
      };
    }
    const parts = Object.fromEntries(
      stripeSig.split(',').map((p) => {
        const [k, v] = p.split('=');
        return [k?.trim(), v?.trim()];
      }),
    );
    const ts = parts.t;
    const v1 = parts.v1;
    if (!ts || !v1) {
      return {
        provider: 'stripe',
        headerName: 'stripe-signature',
        verified: false,
        reason: 'Malformed stripe-signature header',
      };
    }
    const expected = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    const verified = safeCompare(expected, v1);
    return {
      provider: 'stripe',
      headerName: 'stripe-signature',
      verified,
      reason: verified ? 'Stripe v1 HMAC-SHA256 verified' : 'Stripe v1 signature mismatch',
    };
  }

  const githubSig = getHeaderLower(headers, 'x-hub-signature-256');
  if (githubSig) {
    if (!secret) {
      return {
        provider: 'github',
        headerName: 'x-hub-signature-256',
        verified: null,
        reason: 'GitHub signature header detected (set channel secret to verify)',
      };
    }
    const expected = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    const verified = safeCompare(expected, githubSig.trim());
    return {
      provider: 'github',
      headerName: 'x-hub-signature-256',
      verified,
      reason: verified ? 'GitHub SHA-256 signature verified' : 'GitHub signature mismatch',
    };
  }

  const shopifySig = getHeaderLower(headers, 'x-shopify-hmac-sha256');
  if (shopifySig) {
    if (!secret) {
      return {
        provider: 'shopify',
        headerName: 'x-shopify-hmac-sha256',
        verified: null,
        reason: 'Shopify HMAC header detected (set channel secret to verify)',
      };
    }
    const expected = createHmac('sha256', secret).update(body).digest('base64');
    const verified = safeCompare(expected, shopifySig.trim());
    return {
      provider: 'shopify',
      headerName: 'x-shopify-hmac-sha256',
      verified,
      reason: verified ? 'Shopify HMAC-SHA256 verified' : 'Shopify signature mismatch',
    };
  }

  const svixSig = getHeaderLower(headers, 'svix-signature');
  if (svixSig) {
    if (!secret) {
      return {
        provider: 'svix',
        headerName: 'svix-signature',
        verified: null,
        reason: 'Svix/Clerk signature header detected (set channel secret to verify)',
      };
    }
    const svixId = getHeaderLower(headers, 'svix-id') ?? '';
    const svixTs = getHeaderLower(headers, 'svix-timestamp') ?? '';
    const rawKey = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret, 'utf8');
    const expected = createHmac('sha256', rawKey).update(`${svixId}.${svixTs}.${body}`).digest('base64');
    const candidates = svixSig
      .split(' ')
      .map((item) => item.split(',')[1])
      .filter((v): v is string => Boolean(v));
    const verified = candidates.some((c) => safeCompare(expected, c));
    return {
      provider: 'svix',
      headerName: 'svix-signature',
      verified,
      reason: verified ? 'Svix HMAC-SHA256 verified' : 'Svix signature mismatch',
    };
  }

  return {
    provider: 'unknown',
    headerName: null,
    verified: null,
    reason: 'No standard webhook signature header present',
  };
}

export class WebhookService {
  constructor(
    private readonly storage: DevDockStorage,
    private readonly events: DevDockEventBus,
  ) {}

  getChannelConfig(channel: string): WebhookChannelConfig {
    return (
      this.storage.getWebhookChannelConfig(channel) ?? {
        channel,
        secret: null,
        responseStatus: 200,
        responseBody: null,
        delayMs: 0,
        updatedAt: new Date().toISOString(),
      }
    );
  }

  setChannelConfig(
    channel: string,
    patch: Partial<Pick<WebhookChannelConfig, 'secret' | 'responseStatus' | 'responseBody' | 'delayMs'>>,
  ): WebhookChannelConfig {
    const existing = this.getChannelConfig(channel);
    const updated: WebhookChannelConfig = {
      channel,
      secret: patch.secret !== undefined ? patch.secret : existing.secret,
      responseStatus:
        patch.responseStatus !== undefined
          ? Math.min(Math.max(Math.trunc(patch.responseStatus), 100), 599)
          : existing.responseStatus,
      responseBody: patch.responseBody !== undefined ? patch.responseBody : existing.responseBody,
      delayMs:
        patch.delayMs !== undefined
          ? Math.min(Math.max(Math.trunc(patch.delayMs), 0), 30_000)
          : existing.delayMs,
      updatedAt: new Date().toISOString(),
    };
    this.storage.upsertWebhookChannelConfig(updated);
    return updated;
  }

  capture(input: CaptureWebhookInput): WebhookRecord {
    const channel = input.channel || 'default';
    const config = this.storage.getWebhookChannelConfig(channel);
    const contentType = getHeaderLower(input.headers, 'content-type') ?? '';
    let jsonBody: unknown | null = null;
    if (
      input.body.trim().length > 0 &&
      (contentType.includes('json') ||
        input.body.trim().startsWith('{') ||
        input.body.trim().startsWith('['))
    ) {
      try {
        jsonBody = JSON.parse(input.body);
      } catch {
        jsonBody = null;
      }
    }

    const signature = verifyWebhookSignature(input.headers, input.body, config?.secret ?? null);

    const record: WebhookRecord = {
      id: randomUUID(),
      channel,
      method: input.method.toUpperCase(),
      path: input.path,
      query: input.query,
      headers: input.headers,
      body: input.body,
      jsonBody,
      sourceIp: input.sourceIp || '127.0.0.1',
      contentType: contentType || 'text/plain',
      signature,
      replays: [],
      createdAt: new Date().toISOString(),
    };

    this.storage.insertWebhook(record);
    this.events.emit({ type: 'webhook:new', payload: record });
    return record;
  }

  async replay(
    webhookId: string,
    targetUrl: string,
    overrideHeaders?: Record<string, string>,
  ): Promise<WebhookReplayRecord> {
    const webhook = this.storage.getWebhook(webhookId);
    if (!webhook) {
      throw new Error(`Webhook not found: ${webhookId}`);
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      throw new Error(`Invalid target URL: ${targetUrl}`);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(`Unsupported target protocol: ${parsedUrl.protocol}`);
    }

    for (const [k, v] of Object.entries(webhook.query)) {
      if (!parsedUrl.searchParams.has(k)) {
        parsedUrl.searchParams.set(k, v);
      }
    }

    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(webhook.headers)) {
      if (!HOP_BY_HOP_HEADERS.has(k.toLowerCase())) {
        forwardHeaders[k] = v;
      }
    }
    forwardHeaders['x-devdock-replayed'] = 'true';
    forwardHeaders['x-devdock-webhook-id'] = webhook.id;
    if (overrideHeaders) {
      for (const [k, v] of Object.entries(overrideHeaders)) {
        forwardHeaders[k] = v;
      }
    }

    const start = performance.now();
    let status: number | null = null;
    let responseHeaders: Record<string, string> = {};
    let responseBody: string | null = null;
    let error: string | null = null;

    try {
      const hasBody = !['GET', 'HEAD'].includes(webhook.method.toUpperCase()) && webhook.body.length > 0;
      const res = await fetch(parsedUrl.toString(), {
        method: webhook.method,
        headers: forwardHeaders,
        body: hasBody ? webhook.body : undefined,
        signal: AbortSignal.timeout(15_000),
      });

      status = res.status;
      responseHeaders = Object.fromEntries(res.headers.entries());
      const rawText = await res.text();
      responseBody = rawText.length > 100_000 ? `${rawText.slice(0, 100_000)}\n... [truncated]` : rawText;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }

    const durationMs = Math.max(1, Math.round(performance.now() - start));
    const replayRecord: WebhookReplayRecord = {
      id: randomUUID(),
      webhookId: webhook.id,
      targetUrl: parsedUrl.toString(),
      status,
      durationMs,
      responseHeaders,
      responseBody,
      error,
      createdAt: new Date().toISOString(),
    };

    this.storage.insertWebhookReplay(replayRecord);
    this.events.emit({ type: 'webhook:replayed', payload: replayRecord });
    return replayRecord;
  }
}
