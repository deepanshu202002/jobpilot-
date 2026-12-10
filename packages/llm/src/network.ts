import dns from 'node:dns';
import {
  Agent,
  ProxyAgent,
  fetch as undiciFetch,
  type RequestInit as UndiciRequestInit,
} from 'undici';
import { llmNetworkConfigSchema, type LlmNetworkConfig } from '@jobpilot/shared';
import type { SettingsRepository } from '@jobpilot/db';
import { redactSensitiveText } from './errors.js';

export interface ProxyEnvSnapshot {
  HTTP_PROXY?: string;
  http_proxy?: string;
  HTTPS_PROXY?: string;
  https_proxy?: string;
  ALL_PROXY?: string;
  all_proxy?: string;
  NO_PROXY?: string;
  no_proxy?: string;
  NODE_EXTRA_CA_CERTS?: string;
  LLM_PROXY_URL?: string;
  LLM_PREFER_IPV4?: string;
  LLM_CONNECT_TIMEOUT_MS?: string;
  LLM_TIMEOUT_MS?: string;
  NODE_TLS_REJECT_UNAUTHORIZED?: string;
}

export function getProxyEnvSnapshot(secrets: readonly string[] = []): ProxyEnvSnapshot {
  const mask = (v: string | undefined): string | undefined =>
    v ? redactSensitiveText(v, secrets) : undefined;

  return {
    HTTP_PROXY: mask(process.env.HTTP_PROXY),
    http_proxy: mask(process.env.http_proxy),
    HTTPS_PROXY: mask(process.env.HTTPS_PROXY),
    https_proxy: mask(process.env.https_proxy),
    ALL_PROXY: mask(process.env.ALL_PROXY),
    all_proxy: mask(process.env.all_proxy),
    NO_PROXY: process.env.NO_PROXY || undefined,
    no_proxy: process.env.no_proxy || undefined,
    NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS || undefined,
    LLM_PROXY_URL: mask(process.env.LLM_PROXY_URL),
    LLM_PREFER_IPV4: process.env.LLM_PREFER_IPV4 || undefined,
    LLM_CONNECT_TIMEOUT_MS: process.env.LLM_CONNECT_TIMEOUT_MS || undefined,
    LLM_TIMEOUT_MS: process.env.LLM_TIMEOUT_MS || undefined,
    NODE_TLS_REJECT_UNAUTHORIZED: process.env.NODE_TLS_REJECT_UNAUTHORIZED || undefined,
  };
}

export function resolveLlmNetworkConfig(settingsRepo?: SettingsRepository): LlmNetworkConfig {
  const stored = settingsRepo?.get<Partial<LlmNetworkConfig>>('llm_network_config') ?? {};
  const parseBoolEnv = (v: string | undefined): boolean | undefined => {
    if (!v) return undefined;
    if (/^(true|1|yes)$/i.test(v.trim())) return true;
    if (/^(false|0|no)$/i.test(v.trim())) return false;
    return undefined;
  };
  const parseNumEnv = (v: string | undefined): number | undefined => {
    if (!v) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };

  return llmNetworkConfigSchema.parse({
    proxyUrl: stored.proxyUrl ?? (process.env.LLM_PROXY_URL?.trim() || null),
    noProxy: stored.noProxy ?? ((process.env.NO_PROXY || process.env.no_proxy)?.trim() || null),
    preferIpv4: stored.preferIpv4 ?? parseBoolEnv(process.env.LLM_PREFER_IPV4) ?? false,
    connectTimeoutMs:
      stored.connectTimeoutMs ?? parseNumEnv(process.env.LLM_CONNECT_TIMEOUT_MS) ?? 10_000,
    totalTimeoutMs: stored.totalTimeoutMs ?? parseNumEnv(process.env.LLM_TIMEOUT_MS) ?? 60_000,
  });
}

/**
 * Matches NO_PROXY rules (comma/space separated): exact hosts, leading dot domain suffixes,
 * optional `:port`, and `*` wildcard.
 */
export function matchesNoProxy(
  hostname: string,
  port: string,
  noProxyRaw?: string | null,
): boolean {
  if (!noProxyRaw || !noProxyRaw.trim()) return false;
  const normHost = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const tokens = noProxyRaw
    .split(/[,\s]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  for (const token of tokens) {
    if (token === '*') return true;
    const lastColon = token.lastIndexOf(':');
    let ruleHost = token;
    let rulePort = '';
    if (lastColon > 0 && !token.includes(']')) {
      ruleHost = token.slice(0, lastColon);
      rulePort = token.slice(lastColon + 1);
    }
    if (rulePort && port && rulePort !== port) continue;

    const bareRule = ruleHost.startsWith('.') ? ruleHost.slice(1) : ruleHost;
    if (normHost === bareRule) return true;
    if (normHost.endsWith(`.${bareRule}`)) return true;
  }
  return false;
}

export function resolveEffectiveProxyUrl(
  targetUrl: string,
  networkCfg: LlmNetworkConfig,
): { proxyUrl: string | null; bypassedByNoProxy: boolean } {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { proxyUrl: null, bypassedByNoProxy: false };
  }

  const effectiveNoProxy = [networkCfg.noProxy, process.env.NO_PROXY, process.env.no_proxy]
    .filter(Boolean)
    .join(',');
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');

  if (matchesNoProxy(parsed.hostname, port, effectiveNoProxy)) {
    return { proxyUrl: null, bypassedByNoProxy: true };
  }

  if (networkCfg.proxyUrl) {
    return { proxyUrl: networkCfg.proxyUrl, bypassedByNoProxy: false };
  }

  const isHttps = parsed.protocol === 'https:';
  const envProxy = isHttps
    ? process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      process.env.ALL_PROXY ||
      process.env.all_proxy
    : process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      process.env.ALL_PROXY ||
      process.env.all_proxy;

  return {
    proxyUrl: envProxy && envProxy.trim() ? envProxy.trim() : null,
    bypassedByNoProxy: false,
  };
}

function createOrderAwareLookup(preferIpv4: boolean) {
  return (
    hostname: string,
    options: dns.LookupOptions,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number,
    ) => void,
  ) => {
    dns.lookup(
      hostname,
      {
        ...options,
        order: preferIpv4 ? 'ipv4first' : 'verbatim',
      },
      callback as never,
    );
  };
}

export interface UndiciTransportHandle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fetch: (url: any, init?: any) => Promise<any>;
  proxyUrl: string | null;
  bypassedByNoProxy: boolean;
  close: () => Promise<void>;
}

/**
 * Creates a clean undici Agent or ProxyAgent dispatcher + Fetch wrapper for OpenAI SDK
 * so we bypass OpenAI v4's legacy node-fetch/agentkeepalive transport, honor proxy & NO_PROXY,
 * enforce separate connect & total timeouts, support configurable DNS order (preferIpv4),
 * and preserve strict TLS verification (respecting NODE_EXTRA_CA_CERTS).
 */
export function createUndiciTransport(
  baseUrl: string,
  networkCfg: LlmNetworkConfig,
  totalTimeoutOverrideMs?: number,
): UndiciTransportHandle {
  const connectTimeout = Math.max(1000, networkCfg.connectTimeoutMs);
  const totalTimeout = Math.max(2000, totalTimeoutOverrideMs ?? networkCfg.totalTimeoutMs);
  const { proxyUrl, bypassedByNoProxy } = resolveEffectiveProxyUrl(baseUrl, networkCfg);

  const lookup = createOrderAwareLookup(networkCfg.preferIpv4);

  const dispatcher = proxyUrl
    ? new ProxyAgent({
        uri: proxyUrl,
        connect: {
          timeout: connectTimeout,
          lookup: lookup as never,
        },
        headersTimeout: totalTimeout,
        bodyTimeout: totalTimeout,
      })
    : new Agent({
        connect: {
          timeout: connectTimeout,
          lookup: lookup as never,
        },
        headersTimeout: totalTimeout,
        bodyTimeout: totalTimeout,
        keepAliveTimeout: 4_000,
        keepAliveMaxTimeout: 10_000,
      });

  const wrappedFetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input && typeof input === 'object' && 'url' in input
            ? String((input as { url: unknown }).url)
            : input && typeof input === 'object' && 'href' in input
              ? String((input as { href: unknown }).href)
              : String(input);
    const timeoutSig = AbortSignal.timeout(totalTimeout);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSig]) : timeoutSig;

    const uInit: UndiciRequestInit = {
      method: init?.method,
      headers: init?.headers as UndiciRequestInit['headers'],
      body: init?.body as UndiciRequestInit['body'],
      signal,
      dispatcher,
    };
    const res = await undiciFetch(urlStr, uInit);
    return res as unknown as Response;
  };

  return {
    fetch: wrappedFetch,
    proxyUrl,
    bypassedByNoProxy,
    close: async () => {
      await dispatcher.close().catch(() => undefined);
    },
  };
}
