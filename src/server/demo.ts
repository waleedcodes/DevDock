import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LogService } from './logs.js';
import type { DevDockSmtpServer } from './smtp.js';
import type { WebhookService } from './webhooks.js';

export interface DemoSeedDeps {
  smtp: DevDockSmtpServer;
  webhooks: WebhookService;
  logs: LogService;
  dataDir: string;
}

function buildRawEmail(opts: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  attachment?: { filename: string; contentType: string; content: string };
}): Buffer {
  const boundary = `----=_Part_${Math.random().toString(36).slice(2, 10)}`;
  const altBoundary = `----=_Alt_${Math.random().toString(36).slice(2, 10)}`;
  const lines: string[] = [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject}`,
    `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@devdock.local>`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
  ];

  if (opts.attachment) {
    lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`, '');
    lines.push(`--${boundary}`);
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`, '');
  } else {
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`, '');
  }

  lines.push(
    `--${altBoundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.text,
    `--${altBoundary}`,
    'Content-Type: text/html; charset=utf-8',
    '',
    opts.html,
    `--${altBoundary}--`,
  );

  if (opts.attachment) {
    const base64 = Buffer.from(opts.attachment.content, 'utf8').toString('base64');
    lines.push(
      `--${boundary}`,
      `Content-Type: ${opts.attachment.contentType}; name="${opts.attachment.filename}"`,
      `Content-Disposition: attachment; filename="${opts.attachment.filename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      base64,
      `--${boundary}--`,
    );
  }

  return Buffer.from(lines.join('\r\n'), 'utf8');
}

export function createSampleDatabase(dataDir: string): string {
  fs.mkdirSync(dataDir, { recursive: true });
  const sampleDbPath = path.join(dataDir, 'sample-app.db');
  if (fs.existsSync(sampleDbPath)) {
    return sampleDbPath;
  }

  const db = new DatabaseSync(sampleDbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT 'free',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'usd',
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id)
      );

      INSERT INTO users (email, name, plan, created_at) VALUES
        ('ada@acme.dev', 'Ada Lovelace', 'pro', '2026-12-01T10:15:00Z'),
        ('linus@acme.dev', 'Linus Torvalds', 'team', '2026-12-05T14:22:00Z'),
        ('grace@acme.dev', 'Grace Hopper', 'free', '2026-12-10T09:05:00Z');

      INSERT INTO orders (id, user_id, amount_cents, currency, status, created_at) VALUES
        ('ord_991a', 1, 2900, 'usd', 'paid', '2026-12-12T12:00:00Z'),
        ('ord_992b', 2, 9900, 'usd', 'paid', '2026-12-14T16:30:00Z'),
        ('ord_993c', 3, 2900, 'usd', 'pending', '2026-12-18T11:45:00Z');
    `);
  } finally {
    db.close();
  }
  return sampleDbPath;
}

export async function seedDemoData(deps: DemoSeedDeps): Promise<{
  seeded: boolean;
  details: Record<string, number>;
}> {
  // 1. Sample SQLite database
  createSampleDatabase(deps.dataDir);

  // 2. Transactional emails
  await deps.smtp.ingestRawEmail(
    buildRawEmail({
      from: 'Acme Auth <auth@acme.dev>',
      to: 'ada@acme.dev',
      subject: 'Your sign-in verification code: 482910',
      text: 'Hi Ada,\n\nUse verification code 482910 or click the magic link below to sign in:\nhttp://localhost:3000/auth/verify?token=ml_9f8a2c1e7b\n\nExpires in 10 minutes.',
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 520px; margin: 24px auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 12px;">
          <h2 style="margin: 0 0 12px; color: #111827;">Sign in to Acme App</h2>
          <p style="color: #4b5563; line-height: 1.5;">Enter this verification code in your browser:</p>
          <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 20px; background: #f3f4f6; border-radius: 8px; text-align: center; color: #111827; margin: 16px 0;">482910</div>
          <p style="color: #4b5563;">Or sign in immediately with your magic link:</p>
          <a href="http://localhost:3000/auth/verify?token=ml_9f8a2c1e7b" style="display: inline-block; padding: 10px 18px; background: #2563eb; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600;">Verify &amp; Sign In</a>
        </div>
      `,
    }),
  );

  await deps.smtp.ingestRawEmail(
    buildRawEmail({
      from: 'Billing <billing@acme.dev>',
      to: 'linus@acme.dev',
      subject: 'Invoice #INV-2026-042 ($99.00 Paid)',
      text: 'Thank you for subscribing to Acme Team Plan. Your invoice receipt is attached.',
      html: `
        <div style="font-family: sans-serif; max-width: 520px; margin: 24px auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 12px;">
          <h2 style="margin: 0 0 8px;">Payment Received — $99.00</h2>
          <p style="color: #4b5563;">Invoice <strong>#INV-2026-042</strong> for Acme Team Plan has been paid.</p>
          <p style="color: #6b7280; font-size: 13px;">Receipt summary attached as <code>invoice-042.txt</code>.</p>
        </div>
      `,
      attachment: {
        filename: 'invoice-042.txt',
        contentType: 'text/plain',
        content: 'ACME INC.\nInvoice: INV-2026-042\nCustomer: linus@acme.dev\nAmount: $99.00 USD\nStatus: PAID\n',
      },
    }),
  );

  // 3. Webhooks
  deps.webhooks.capture({
    channel: 'stripe',
    method: 'POST',
    path: '/hooks/stripe',
    query: {},
    headers: {
      'content-type': 'application/json',
      'stripe-signature': 't=1766070000,v1=8d3f2c9a1b0e7f6d5c4b3a2918273645',
      'user-agent': 'Stripe/1.0 (+https://stripe.com/docs/webhooks)',
    },
    body: JSON.stringify(
      {
        id: 'evt_3Qa9Xk2eZvKYlo2C19vB8d11',
        type: 'checkout.session.completed',
        api_version: '2025-02-24.acacia',
        data: {
          object: {
            id: 'cs_test_a1b2c3d4',
            customer_email: 'ada@acme.dev',
            amount_total: 2900,
            currency: 'usd',
            payment_status: 'paid',
            metadata: { orderId: 'ord_991a' },
          },
        },
      },
      null,
      2,
    ),
    sourceIp: '54.187.205.235',
  });

  deps.webhooks.capture({
    channel: 'github',
    method: 'POST',
    path: '/hooks/github',
    query: { env: 'local' },
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958',
    },
    body: JSON.stringify(
      {
        ref: 'refs/heads/main',
        repository: { full_name: 'devdock-dev/demo-app' },
        pusher: { name: 'ada', email: 'ada@acme.dev' },
        head_commit: {
          id: 'c91f4d2a',
          message: 'fix: handle Stripe webhook idempotency key',
        },
      },
      null,
      2,
    ),
    sourceIp: '140.82.115.42',
  });

  // 4. Structured & plain server logs
  deps.logs.ingestStructured({
    level: 'info',
    source: 'nextjs',
    message: 'Server listening on http://localhost:3000',
    fields: { port: 3000, env: 'development' },
  });
  deps.logs.ingestStructured({
    level: 'warn',
    source: 'stripe-sync',
    message: 'Webhook signature timestamp older than 120s; check local clock skew',
    fields: { eventId: 'evt_3Qa9Xk2eZvKYlo2C19vB8d11', skewSec: 134 },
  });
  deps.logs.ingestStructured({
    level: 'error',
    source: 'api/webhooks/stripe',
    message: 'TypeError: Cannot read properties of undefined (reading "customerId") at processCheckout (src/webhooks/stripe.ts:42:18)',
    fields: {
      orderId: 'ord_993c',
      statusCode: 500,
      stack: 'TypeError: Cannot read properties of undefined\n    at processCheckout (src/webhooks/stripe.ts:42:18)',
    },
  });

  return {
    seeded: true,
    details: { emails: 2, webhooks: 2, logs: 3, databases: 1 },
  };
}
