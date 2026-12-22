import type { LlmErrorCategory } from '@jobpilot/shared';

export interface UnwrappedCauseLink {
  name: string;
  message: string;
  code?: string;
  status?: number;
  address?: string;
  port?: number;
}

export interface ClassifiedLlmError {
  category: LlmErrorCategory;
  status?: number;
  errorName: string;
  errorCode?: string;
  targetHost: string;
  elapsedMs: number;
  rawChain: string;
  message: string;
  fixHint: string;
  retryable: boolean;
  failoverAllowed: boolean;
  shouldCoolDown: boolean;
}

const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_GEMINI_KEY]' },
  { pattern: /\bsk-(?:proj-|svcacct-)?[0-9A-Za-z_-]{12,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { pattern: /\bgsk_[0-9A-Za-z_-]{12,}\b/g, replacement: '[REDACTED_GROQ_KEY]' },
  { pattern: /\bnvapi-[0-9A-Za-z_-]{12,}\b/g, replacement: '[REDACTED_NIM_KEY]' },
  { pattern: /(Authorization:\s*Bearer\s+)[^\s"',]+/gi, replacement: '$1[REDACTED]' },
  { pattern: /(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, replacement: '$1[REDACTED]' },
  { pattern: /([?&](?:key|api_?key|token)=)[^&\s"']+/gi, replacement: '$1[REDACTED]' },
  { pattern: /(https?:\/\/)([^:@/\s]+:[^@/\s]+)@/gi, replacement: '$1[REDACTED]@' },
];

/**
 * Scrubs API keys, Bearer tokens, proxy basic-auth credentials, and caller-supplied secrets
 * so diagnostics and SSE alerts never leak credentials.
 */
export function redactSensitiveText(raw: string, secrets: readonly string[] = []): string {
  let out = raw;
  for (const s of secrets) {
    const trimmed = s.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }
  for (const rule of SECRET_PATTERNS) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out;
}

function readBodyErrorDetail(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const apiErr = err as { error?: unknown; status?: number; message?: string };
  if (Array.isArray(apiErr.error)) {
    const first = apiErr.error[0] as
      { error?: { message?: string; status?: string }; message?: string } | undefined;
    const msg = first?.error?.message ?? first?.message;
    const st = first?.error?.status;
    if (msg) return st ? `${st}: ${msg}` : msg;
  }
  if (apiErr.error && typeof apiErr.error === 'object') {
    const inner = apiErr.error as {
      error?: { message?: string; status?: string };
      message?: string;
      status?: string;
    };
    const msg = inner.error?.message ?? inner.message;
    const st = inner.error?.status ?? inner.status;
    if (msg) return st ? `${st}: ${msg}` : msg;
  }
  return '';
}

export function unwrapErrorChain(err: unknown): UnwrappedCauseLink[] {
  const chain: UnwrappedCauseLink[] = [];
  const visited = new Set<unknown>();
  const queue: unknown[] = [err];

  while (queue.length > 0 && chain.length < 10) {
    const cur = queue.shift();
    if (cur === undefined || cur === null || visited.has(cur)) continue;
    visited.add(cur);

    if (typeof cur === 'object') {
      const obj = cur as {
        name?: unknown;
        message?: unknown;
        code?: unknown;
        status?: unknown;
        address?: unknown;
        port?: unknown;
        cause?: unknown;
        errors?: unknown;
      };
      const bodyDetail = readBodyErrorDetail(cur);
      const rawMsg = bodyDetail || (typeof obj.message === 'string' ? obj.message : String(cur));
      chain.push({
        name: typeof obj.name === 'string' && obj.name ? obj.name : 'Error',
        message: rawMsg.replace(/\s+/g, ' ').trim(),
        code: typeof obj.code === 'string' ? obj.code : undefined,
        status: typeof obj.status === 'number' ? obj.status : undefined,
        address: typeof obj.address === 'string' ? obj.address : undefined,
        port: typeof obj.port === 'number' ? obj.port : undefined,
      });
      if (obj.cause !== undefined && obj.cause !== null) {
        queue.push(obj.cause);
      }
      if (Array.isArray(obj.errors)) {
        for (const sub of obj.errors) {
          queue.push(sub);
        }
      }
    } else {
      chain.push({ name: typeof cur, message: String(cur) });
    }
  }

  return chain;
}

function getTargetHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host || baseUrl;
  } catch {
    return baseUrl;
  }
}

export function classifyLlmError(
  err: unknown,
  context: {
    providerId: string;
    providerName: string;
    baseUrl: string;
    model?: string;
    elapsedMs: number;
    secrets?: readonly string[];
    proxyUrl?: string | null;
  },
): ClassifiedLlmError {
  const host = getTargetHost(context.baseUrl);
  const secrets = context.secrets ?? [];
  const chain = unwrapErrorChain(err);
  const top = chain[0] ?? { name: 'Error', message: 'Unknown error' };

  const status = chain.find((c) => typeof c.status === 'number')?.status;
  const errorCode = chain.find((c) => typeof c.code === 'string' && c.code !== '')?.code;
  const combinedText = redactSensitiveText(
    chain
      .map((c) => {
        const meta = [c.code, c.address ? `${c.address}${c.port ? `:${c.port}` : ''}` : '']
          .filter(Boolean)
          .join(', ');
        return meta ? `${c.name} (${meta}): ${c.message}` : `${c.name}: ${c.message}`;
      })
      .join(' -> '),
    secrets,
  );
  const fullChainWithHost = `${combinedText} [host=${host}, elapsed=${context.elapsedMs}ms]`;

  let category: LlmErrorCategory = 'unknown';
  let fixHint = `Verify connectivity and provider configuration for ${context.providerName} (${host}).`;
  let retryable = false;
  let failoverAllowed = true;
  let shouldCoolDown = true;

  const isRegionError =
    /user location is not supported|location is not supported for the api use|region.*not supported|country.*not supported|unsupported region|FAILED_PRECONDITION/i.test(
      combinedText,
    ) || status === 451;

  if (isRegionError) {
    category = 'region_unsupported';
    retryable = false;
    failoverAllowed = false;
    shouldCoolDown = true;
    fixHint = `${context.providerName} rejected the request due to region/country restrictions. Switch to another provider (e.g., Groq/Ollama) or use a supported region/project.`;
  } else if (
    status === 407 ||
    Boolean(
      context.proxyUrl &&
      (/proxy|407|ECONNREFUSED|ENOTFOUND|tunnel/i.test(combinedText) ||
        combinedText.includes(new URL(context.proxyUrl).hostname)),
    )
  ) {
    category = 'proxy';
    retryable = false;
    failoverAllowed = true;
    shouldCoolDown = true;
    const maskedProxy = context.proxyUrl
      ? redactSensitiveText(context.proxyUrl, secrets)
      : 'env proxy';
    fixHint = `Proxy error via ${maskedProxy}. Check HTTP_PROXY/HTTPS_PROXY/LLM_PROXY_URL and NO_PROXY, or unset invalid proxy variables.`;
  } else if (
    errorCode === 'ENOTFOUND' ||
    errorCode === 'EAI_AGAIN' ||
    errorCode === 'ESERVFAIL' ||
    /getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)/i.test(combinedText)
  ) {
    category = 'dns';
    retryable = true;
    failoverAllowed = true;
    shouldCoolDown = true;
    fixHint = `DNS lookup failed for "${host}" (${errorCode ?? 'ENOTFOUND'}). Check internet/DNS settings, VPN split-DNS, or try enabling preferIpv4.`;
  } else if (
    (errorCode &&
      /^(UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|CERT_|ERR_TLS_)/.test(
        errorCode,
      )) ||
    /certificate|unable to verify|self[- ]signed|ERR_TLS|SSL/i.test(combinedText)
  ) {
    category = 'tls';
    retryable = false;
    failoverAllowed = false;
    shouldCoolDown = true;
    fixHint = `TLS certificate verification failed for ${host}. If behind a corporate/MITM proxy CA, configure NODE_EXTRA_CA_CERTS=/path/to/ca.pem (never disable TLS verification).`;
  } else if (
    errorCode === 'ETIMEDOUT' ||
    errorCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    errorCode === 'UND_ERR_HEADERS_TIMEOUT' ||
    errorCode === 'UND_ERR_BODY_TIMEOUT' ||
    top.name === 'APIConnectionTimeoutError' ||
    top.name === 'TimeoutError' ||
    /timed?\s*out|abort(?:ed)? due to timeout/i.test(combinedText)
  ) {
    category = 'timeout';
    retryable = true;
    failoverAllowed = true;
    shouldCoolDown = true;
    fixHint =
      context.providerId === 'gemini'
        ? `Connection or response timed out to ${host} after ${context.elapsedMs}ms. If IPv6 stalls on this network, enable Prefer IPv4 (LLM_PREFER_IPV4=true) or increase connect/total timeouts.`
        : `Request timed out to ${host} after ${context.elapsedMs}ms. Check network latency, enable LLM_PREFER_IPV4=true, or raise timeout settings.`;
  } else if (
    errorCode === 'ECONNREFUSED' ||
    errorCode === 'ECONNRESET' ||
    errorCode === 'EPIPE' ||
    errorCode === 'EHOSTUNREACH' ||
    errorCode === 'ENETUNREACH' ||
    errorCode === 'UND_ERR_SOCKET' ||
    /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|socket hang up|fetch failed/i.test(
      combinedText,
    )
  ) {
    category = 'network';
    retryable = true;
    failoverAllowed = true;
    shouldCoolDown = true;
    if (errorCode === 'ECONNREFUSED' && context.providerId === 'ollama') {
      fixHint = `Ollama connection refused at ${context.baseUrl}. Start Ollama with "ollama serve" and ensure it is listening.`;
    } else if (errorCode === 'ECONNREFUSED' && context.providerId === 'unsloth') {
      fixHint = `Unsloth Studio connection refused at ${context.baseUrl}. Start Unsloth Studio locally (default http://127.0.0.1:8888/v1) and verify your loaded model ID.`;
    } else {
      fixHint = `Network connection failed to ${host} (${errorCode ?? 'network error'}). Check firewall/VPN, proxy settings, or try LLM_PREFER_IPV4=true if dual-stack IPv6 drops packets.`;
    }
  } else if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|invalid.*api.?key|incorrect api key|unauthorized|permission denied/i.test(
      combinedText,
    )
  ) {
    category = 'auth';
    retryable = false;
    failoverAllowed = false;
    shouldCoolDown = false;
    fixHint =
      context.providerId === 'gemini'
        ? 'Gemini rejected the API key (HTTP 401/403). Verify your Google AI Studio key in Settings (or GEMINI_API_KEY) and ensure it is sent via Authorization: Bearer.'
        : `Authentication failed (${status ?? '401/403'}) for ${context.providerName}. Check your API key and project permissions.`;
  } else if (status === 404) {
    category = 'bad_base_url';
    retryable = false;
    failoverAllowed = false;
    shouldCoolDown = false;
    fixHint =
      context.providerId === 'gemini'
        ? `HTTP 404 from ${host}. Confirm baseUrl is exactly https://generativelanguage.googleapis.com/v1beta/openai/ (with trailing slash) and check Fetch Models for valid model IDs.`
        : `HTTP 404 from ${host}. Verify baseUrl path (e.g., /v1) and that model "${context.model ?? ''}" exists (use Fetch Models).`;
  } else if (
    status === 429 ||
    status === 402 ||
    /RESOURCE_EXHAUSTED|rate limit|quota/i.test(combinedText)
  ) {
    category = 'quota';
    retryable = false;
    failoverAllowed = true;
    shouldCoolDown = true;
    fixHint =
      status === 402
        ? `${context.providerName} returned HTTP 402 (credits exhausted or billing required).`
        : `${context.providerName} rate limit or quota exceeded (429 / RESOURCE_EXHAUSTED). Cooling down before retry and failing over if available.`;
  } else if (status === 400 || status === 422) {
    category = 'bad_request';
    retryable = false;
    failoverAllowed = false;
    shouldCoolDown = false;
    fixHint = `Bad request (HTTP ${status}) on ${context.providerName}: verify model ID "${context.model ?? ''}" and parameters via Fetch Models.`;
  } else if (status !== undefined && status >= 500) {
    category = 'server';
    retryable = true;
    failoverAllowed = true;
    shouldCoolDown = true;
    fixHint = `${context.providerName} returned server error HTTP ${status}. Transient upstream issue; failing over cleanly.`;
  }

  const safeCoreMessage = redactSensitiveText(
    top.message === 'Connection error.' && chain.length > 1 ? chain[1]!.message : top.message,
    secrets,
  );

  return {
    category,
    status,
    errorName: top.name,
    errorCode,
    targetHost: host,
    elapsedMs: context.elapsedMs,
    rawChain: fullChainWithHost,
    message: `[${category}${status ? ` HTTP ${status}` : errorCode ? ` ${errorCode}` : ''}] ${host} (${context.elapsedMs}ms): ${safeCoreMessage}`,
    fixHint: redactSensitiveText(fixHint, secrets),
    retryable,
    failoverAllowed,
    shouldCoolDown,
  };
}
