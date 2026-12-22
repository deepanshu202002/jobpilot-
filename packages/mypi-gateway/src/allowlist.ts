export class AllowedSendersConfigError extends Error {
  readonly code = 'ALLOWED_SENDERS_REQUIRED';

  constructor(
    message = 'INKBOX_PI_ALLOWED_SENDERS must contain at least one allow-listed sender.',
  ) {
    super(message);
    this.name = 'AllowedSendersConfigError';
  }
}

export interface RedactedGatewayLogger {
  info(entry: Record<string, unknown>): void;
  warn(entry: Record<string, unknown>): void;
  error(entry: Record<string, unknown>): void;
}

export interface NormalizedInboundMedia {
  id?: string;
  contentType: string;
  size: number | null;
  url: string;
}

export interface NormalizedInboundEvent {
  eventId: string;
  channel: string;
  sender: string;
  conversationId: string;
  messageId: string;
  text: string;
  media: NormalizedInboundMedia[];
}

export type InboundAuthResult =
  | {
      allowed: true;
      inbound: NormalizedInboundEvent;
    }
  | {
      allowed: false;
      reason: 'invalid_event' | 'channel_not_allowed' | 'sender_not_in_allowlist' | 'empty_text';
      channel: string;
      senderMasked: string;
    };

export function normalizeSender(raw: string): string {
  return raw.trim().toLowerCase();
}

export function maskPhone(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!s) return '[unknown]';
  if (s.length <= 4) return '****';
  return `${s.slice(0, Math.min(3, s.length - 4))}${'*'.repeat(Math.max(4, s.length - 7))}${s.slice(-4)}`;
}

export function parseAllowedSenders(input: string | readonly string[] | undefined): string[] {
  const rawList = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : [];
  const normalized = Array.from(
    new Set(
      rawList.map((entry) => normalizeSender(String(entry))).filter((entry) => entry.length > 0),
    ),
  );
  if (normalized.length === 0) {
    throw new AllowedSendersConfigError();
  }
  return normalized;
}

/**
 * Inspects a verified Inkbox webhook event BEFORE creating a session or calling
 * Pi/Gemini. Any non-iMessage event or unrecognised sender is ignored, logged
 * (with masked sender), and receives zero reply.
 */
export function authorizeInboundEvent(params: {
  event: Record<string, unknown>;
  allowedSenders: readonly string[];
  logger: RedactedGatewayLogger;
}): InboundAuthResult {
  const { event, allowedSenders, logger } = params;
  const eventId = typeof event.id === 'string' ? event.id.trim() : '';
  const eventType = typeof event.event_type === 'string' ? event.event_type.trim() : '';
  const data =
    event.data && typeof event.data === 'object' ? (event.data as Record<string, unknown>) : null;

  if (!eventId || !eventType || !data) {
    return {
      allowed: false,
      reason: 'invalid_event',
      channel: 'unknown',
      senderMasked: '[unknown]',
    };
  }

  if (eventType !== 'imessage.received') {
    const channel = eventType.split('.')[0] || 'unknown';
    logger.warn({
      event: 'stranger_ignored',
      reason: 'channel_not_allowed',
      channel,
      eventType,
      senderMasked: '[redacted]',
    });
    return {
      allowed: false,
      reason: 'channel_not_allowed',
      channel,
      senderMasked: '[redacted]',
    };
  }

  const record =
    data.message && typeof data.message === 'object'
      ? (data.message as Record<string, unknown>)
      : data;

  const rawSender =
    (typeof record.sender_number === 'string' && record.sender_number) ||
    (typeof record.remote_number === 'string' && record.remote_number) ||
    (typeof data.sender === 'string' && data.sender) ||
    '';
  const senderMasked = maskPhone(rawSender);

  const normalizedAllowed = new Set(allowedSenders.map(normalizeSender));
  if (!rawSender || !normalizedAllowed.has(normalizeSender(rawSender))) {
    logger.warn({
      event: 'stranger_ignored',
      reason: 'sender_not_in_allowlist',
      channel: 'imessage',
      senderMasked,
      eventId,
    });
    return {
      allowed: false,
      reason: 'sender_not_in_allowlist',
      channel: 'imessage',
      senderMasked,
    };
  }

  const conversationId =
    (typeof record.conversation_id === 'string' && record.conversation_id.trim()) ||
    (typeof data.conversation_id === 'string' && data.conversation_id.trim()) ||
    '';
  const messageId = (typeof record.id === 'string' && record.id.trim()) || eventId;
  const text = typeof record.content === 'string' ? record.content.trim() : '';
  const rawMedia = Array.isArray(record.media) ? record.media : [];
  const media: NormalizedInboundMedia[] = rawMedia
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      ...(typeof item.id === 'string' ? { id: item.id } : {}),
      contentType: typeof item.content_type === 'string' ? item.content_type.trim() : '',
      size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : null,
      url: typeof item.url === 'string' ? item.url.trim() : '',
    }))
    .filter((item) => item.url.length > 0);

  if (!conversationId) {
    return {
      allowed: false,
      reason: 'invalid_event',
      channel: 'imessage',
      senderMasked,
    };
  }

  if (!text && media.length === 0) {
    return {
      allowed: false,
      reason: 'empty_text',
      channel: 'imessage',
      senderMasked,
    };
  }

  return {
    allowed: true,
    inbound: {
      eventId,
      channel: 'imessage',
      sender: rawSender.trim(),
      conversationId,
      messageId,
      text,
      media,
    },
  };
}
