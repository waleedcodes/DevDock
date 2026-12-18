import { randomUUID } from 'node:crypto';
import { SMTPServer } from 'smtp-server';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import type { DevDockEventBus } from './events.js';
import type { DevDockStorage } from './storage.js';
import type {
  EmailAttachment,
  EmailAttachmentMeta,
  EmailExtractedData,
  EmailRecord,
} from './types.js';

function formatAddressList(addr?: AddressObject | AddressObject[]): string[] {
  if (!addr) return [];
  const list = Array.isArray(addr) ? addr : [addr];
  return list.flatMap((entry) =>
    entry.value.map((item) => (item.name ? `${item.name} <${item.address ?? ''}>` : (item.address ?? ''))),
  );
}

export function extractEmailSecrets(text: string | null, html: string | null): EmailExtractedData {
  const combinedText = [text ?? '', html ? html.replace(/<[^>]+>/g, ' ') : ''].join('\n');
  const otps = new Set<string>();

  // Match 4-8 digit codes that appear near auth/verification phrasing
  const contextualOtpRegex =
    /(?:code|otp|pin|token|verification|passcode|confirm)[^\n\d]{0,30}\b(\d{4,8})\b/gi;
  for (const match of combinedText.matchAll(contextualOtpRegex)) {
    if (match[1]) otps.add(match[1]);
  }

  // Also check standalone 6-digit codes on their own line
  const standaloneSixDigitRegex = /(?:^|\s)(\d{6})(?:\s|$)/gm;
  for (const match of combinedText.matchAll(standaloneSixDigitRegex)) {
    if (match[1] && !/^(19|20)\d{4}$/.test(match[1])) {
      otps.add(match[1]);
    }
  }

  const rawSource = [text ?? '', html ?? ''].join('\n');
  const urlRegex = /https?:\/\/[^\s"'<>)\]]+/gi;
  const links = new Set<string>();
  const ignoredExtensions = /\.(png|jpe?g|gif|svg|webp|css|js|ico|woff2?)(\?|$)/i;

  for (const match of rawSource.matchAll(urlRegex)) {
    const cleaned = match[0].replace(/[.,;!?]+$/, '');
    if (ignoredExtensions.test(cleaned)) continue;
    if (/unsubscribe|privacy|terms|fonts\.googleapis/i.test(cleaned)) continue;
    links.add(cleaned);
    if (links.size >= 10) break;
  }

  return {
    otps: Array.from(otps).slice(0, 5),
    links: Array.from(links),
  };
}

function normalizeHeaders(parsed: ParsedMail): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of parsed.headers.entries()) {
    if (typeof value === 'string') {
      headers[key] = value;
    } else if (Array.isArray(value)) {
      headers[key] = value.map(String).join(', ');
    } else if (value && typeof value === 'object' && 'text' in value) {
      headers[key] = String(value.text);
    } else {
      headers[key] = JSON.stringify(value);
    }
  }
  return headers;
}

export class DevDockSmtpServer {
  private server: SMTPServer | null = null;
  private actualPort: number;

  constructor(
    private readonly port: number,
    private readonly host: string,
    private readonly storage: DevDockStorage,
    private readonly events: DevDockEventBus,
  ) {
    this.actualPort = port;
  }

  async start(): Promise<number> {
    this.server = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS'],
      allowInsecureAuth: true,
      onAuth(_auth, _session, callback) {
        callback(null, { user: 'devdock' });
      },
      onData: (stream, session, callback) => {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          const rawBuffer = Buffer.concat(chunks);
          this.ingestRawEmail(rawBuffer, session.envelope.mailFrom, session.envelope.rcptTo)
            .then(() => callback())
            .catch((err) => callback(err instanceof Error ? err : new Error(String(err))));
        });
        stream.on('error', (err) => callback(err));
      },
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.port, this.host, () => {
        const addr = this.server!.server.address();
        if (addr && typeof addr === 'object') {
          this.actualPort = addr.port;
        }
        resolve();
      });
    });

    return this.actualPort;
  }

  getPort(): number {
    return this.actualPort;
  }

  async ingestRawEmail(
    rawBuffer: Buffer,
    envelopeFrom?: { address?: string } | false,
    envelopeTo?: Array<{ address?: string }>,
  ): Promise<EmailRecord> {
    const parsed = await simpleParser(rawBuffer);
    const id = randomUUID();
    const createdAt = new Date().toISOString();

    const attachments: EmailAttachment[] = (parsed.attachments ?? []).map((att) => ({
      id: randomUUID(),
      filename: att.filename || 'attachment.bin',
      contentType: att.contentType || 'application/octet-stream',
      size: att.size ?? att.content.length,
      contentBase64: att.content.toString('base64'),
    }));

    const attachmentMeta: EmailAttachmentMeta[] = attachments.map(
      ({ id: attId, filename, contentType, size }) => ({
        id: attId,
        filename,
        contentType,
        size,
      }),
    );

    const text = parsed.text ?? null;
    const html = typeof parsed.html === 'string' ? parsed.html : null;
    const fromList = formatAddressList(parsed.from);
    const toList = formatAddressList(parsed.to);

    const record: EmailRecord = {
      id,
      messageId: parsed.messageId ?? `<${id}@devdock.local>`,
      from:
        fromList[0] ??
        (envelopeFrom && typeof envelopeFrom === 'object' ? envelopeFrom.address : undefined) ??
        'unknown@local',
      to:
        toList.length > 0
          ? toList
          : (envelopeTo ?? []).map((r) => r.address ?? '').filter(Boolean),
      cc: formatAddressList(parsed.cc),
      bcc: formatAddressList(parsed.bcc),
      subject: parsed.subject ?? '(no subject)',
      text,
      html,
      headers: normalizeHeaders(parsed),
      raw: rawBuffer.toString('utf8'),
      attachments: attachmentMeta,
      extracted: extractEmailSecrets(text, html),
      sizeBytes: rawBuffer.length,
      createdAt,
    };

    this.storage.insertEmail(record, attachments);
    this.events.emit({ type: 'email:new', payload: record });
    return record;
  }

  async close(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve());
    });
    this.server = null;
  }
}
