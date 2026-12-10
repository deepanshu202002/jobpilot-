import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import {
  type LlmErrorCategory,
  type LlmNetworkConfig,
  type ProviderConfig,
  validateProviderBaseUrl,
} from '@jobpilot/shared';
import { classifyLlmError } from './errors.js';
import { createUndiciTransport, getProxyEnvSnapshot, type ProxyEnvSnapshot } from './network.js';

export interface StageCheckResult {
  ok: boolean;
  ms: number;
  detail: string;
}

export interface EnvironmentNetworkDiagnostics {
  nodeVersion: string;
  dnsDefaultResultOrder: string;
  preferIpv4Configured: boolean;
  proxyEnv: ProxyEnvSnapshot;
  tlsRejectUnauthorizedEnvWarning: boolean;
  ipv6: {
    usable: boolean;
    detail: string;
  };
}

export interface ProviderDiagnosticResult {
  ok: boolean;
  providerId: string;
  providerName: string;
  model: string;
  category: LlmErrorCategory | null;
  statusCode: number | null;
  latencyMs: number;
  targetHost: string;
  proxyUsed: string | null;
  message: string;
  fixHint?: string;
  availableModels?: string[];
  stages: {
    urlValidation: StageCheckResult;
    dns: StageCheckResult;
    tcp: StageCheckResult;
    tls: StageCheckResult;
    authRequest: StageCheckResult;
  };
}

export async function probeEnvironmentNetwork(
  networkCfg: LlmNetworkConfig,
  secrets: readonly string[] = [],
): Promise<EnvironmentNetworkDiagnostics> {
  const proxyEnv = getProxyEnvSnapshot(secrets);
  const dnsOrder =
    typeof dns.getDefaultResultOrder === 'function' ? dns.getDefaultResultOrder() : 'unknown';

  let ipv6Usable = false;
  let ipv6Detail = 'No IPv6 test completed';
  try {
    const addrs = await dns.promises.lookup('generativelanguage.googleapis.com', {
      family: 6,
      all: true,
    });
    if (addrs.length === 0) {
      ipv6Detail = 'No AAAA records returned';
    } else {
      const targetIp = addrs[0]!.address;
      ipv6Usable = await new Promise<boolean>((resolve) => {
        const t0 = Date.now();
        const sock = net.connect({ host: targetIp, port: 443, family: 6, timeout: 3000 }, () => {
          ipv6Detail = `Reachable (${targetIp} in ${Date.now() - t0}ms)`;
          sock.destroy();
          resolve(true);
        });
        sock.on('error', (err) => {
          ipv6Detail = `Unusable (${targetIp}: ${err.message})`;
          sock.destroy();
          resolve(false);
        });
        sock.on('timeout', () => {
          ipv6Detail = `Timed out connecting IPv6 (${targetIp})`;
          sock.destroy();
          resolve(false);
        });
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ipv6Detail = `IPv6 lookup/connect failed (${msg})`;
  }

  return {
    nodeVersion: process.version,
    dnsDefaultResultOrder: dnsOrder,
    preferIpv4Configured: networkCfg.preferIpv4,
    proxyEnv,
    tlsRejectUnauthorizedEnvWarning: process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0',
    ipv6: {
      usable: ipv6Usable,
      detail: ipv6Detail,
    },
  };
}

async function checkTcpConnect(
  host: string,
  port: number,
  timeoutMs: number,
  family?: 4 | 6,
): Promise<StageCheckResult> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const sock = net.connect(
      { host, port, ...(family ? { family } : {}), timeout: timeoutMs },
      () => {
        const remote = sock.remoteAddress ?? host;
        sock.destroy();
        resolve({ ok: true, ms: Date.now() - t0, detail: `TCP connected to ${remote}:${port}` });
      },
    );
    sock.on('error', (err) => {
      const e = err as NodeJS.ErrnoException;
      sock.destroy();
      resolve({
        ok: false,
        ms: Date.now() - t0,
        detail: `${e.code ?? 'TCP_ERROR'}: ${e.message}`,
      });
    });
    sock.on('timeout', () => {
      sock.destroy();
      resolve({
        ok: false,
        ms: Date.now() - t0,
        detail: `ETIMEDOUT: TCP handshake timed out after ${timeoutMs}ms`,
      });
    });
  });
}

async function checkTlsHandshake(
  host: string,
  port: number,
  timeoutMs: number,
  family?: 4 | 6,
): Promise<StageCheckResult> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const sock = tls.connect(
      {
        host,
        port,
        servername: host,
        ...(family ? { family } : {}),
        timeout: timeoutMs,
      },
      () => {
        const proto = sock.getProtocol() ?? 'TLS';
        const authorized = sock.authorized;
        sock.destroy();
        resolve({
          ok: true,
          ms: Date.now() - t0,
          detail: `${proto} handshake OK (authorized=${authorized})`,
        });
      },
    );
    sock.on('error', (err) => {
      const e = err as NodeJS.ErrnoException;
      sock.destroy();
      resolve({
        ok: false,
        ms: Date.now() - t0,
        detail: `${e.code ?? 'TLS_ERROR'}: ${e.message}`,
      });
    });
    sock.on('timeout', () => {
      sock.destroy();
      resolve({
        ok: false,
        ms: Date.now() - t0,
        detail: `ETIMEDOUT: TLS handshake timed out after ${timeoutMs}ms`,
      });
    });
  });
}

export async function runProviderDiagnostics(
  provider: ProviderConfig,
  apiKey: string | null,
  networkCfg: LlmNetworkConfig,
  secrets: readonly string[] = [],
): Promise<ProviderDiagnosticResult> {
  const overallStart = Date.now();
  const baseStage: StageCheckResult = { ok: false, ms: 0, detail: 'Not run' };

  const urlCheck = validateProviderBaseUrl(provider.id, provider.baseUrl);
  const urlStage: StageCheckResult = {
    ok: urlCheck.ok,
    ms: 0,
    detail: urlCheck.ok ? `Valid (${provider.baseUrl})` : urlCheck.message,
  };
  if (!urlCheck.ok) {
    return {
      ok: false,
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      category: 'bad_base_url',
      statusCode: null,
      latencyMs: Date.now() - overallStart,
      targetHost: provider.baseUrl,
      proxyUsed: null,
      message: urlCheck.message,
      fixHint: urlCheck.message,
      stages: {
        urlValidation: urlStage,
        dns: baseStage,
        tcp: baseStage,
        tls: baseStage,
        authRequest: baseStage,
      },
    };
  }

  const parsed = new URL(provider.baseUrl);
  const targetPort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  const transport = createUndiciTransport(
    provider.baseUrl,
    networkCfg,
    provider.localOnly ? Math.max(networkCfg.totalTimeoutMs, 60_000) : networkCfg.totalTimeoutMs,
  );
  const allSecrets = apiKey ? [...secrets, apiKey] : secrets;

  try {
    // Stage 1: DNS (check proxy host if routed via proxy, else target host)
    const connectHost = transport.proxyUrl ? new URL(transport.proxyUrl).hostname : parsed.hostname;
    const connectPort = transport.proxyUrl
      ? Number(
          new URL(transport.proxyUrl).port || (transport.proxyUrl.startsWith('https') ? 443 : 80),
        )
      : targetPort;

    const dnsStart = Date.now();
    let dnsStage: StageCheckResult;
    try {
      const addrs = await dns.promises.lookup(connectHost, {
        all: true,
        order: networkCfg.preferIpv4 ? 'ipv4first' : 'verbatim',
      });
      const v4 = addrs.filter((a) => a.family === 4).map((a) => a.address);
      const v6 = addrs.filter((a) => a.family === 6).map((a) => a.address);
      dnsStage = {
        ok: addrs.length > 0,
        ms: Date.now() - dnsStart,
        detail: `${connectHost} -> ${v4.length} IPv4 (${v4[0] ?? 'none'}), ${v6.length} IPv6 (${v6[0] ?? 'none'})`,
      };
    } catch (err) {
      const c = classifyLlmError(err, {
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: provider.baseUrl,
        model: provider.model,
        elapsedMs: Date.now() - dnsStart,
        secrets: allSecrets,
        proxyUrl: transport.proxyUrl,
      });
      dnsStage = { ok: false, ms: Date.now() - dnsStart, detail: c.message };
      return {
        ok: false,
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        category: c.category,
        statusCode: null,
        latencyMs: Date.now() - overallStart,
        targetHost: parsed.host,
        proxyUsed: transport.proxyUrl,
        message: c.message,
        fixHint: c.fixHint,
        stages: {
          urlValidation: urlStage,
          dns: dnsStage,
          tcp: baseStage,
          tls: baseStage,
          authRequest: baseStage,
        },
      };
    }

    // Stage 2: TCP connect
    const tcpStage = await checkTcpConnect(
      connectHost,
      connectPort,
      networkCfg.connectTimeoutMs,
      networkCfg.preferIpv4 ? 4 : undefined,
    );
    if (!tcpStage.ok) {
      const errObj = new Error(tcpStage.detail) as Error & { code?: string };
      errObj.code = tcpStage.detail.split(':')[0]?.trim();
      const c = classifyLlmError(errObj, {
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: provider.baseUrl,
        model: provider.model,
        elapsedMs: tcpStage.ms,
        secrets: allSecrets,
        proxyUrl: transport.proxyUrl,
      });
      return {
        ok: false,
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        category: c.category,
        statusCode: null,
        latencyMs: Date.now() - overallStart,
        targetHost: parsed.host,
        proxyUsed: transport.proxyUrl,
        message: c.message,
        fixHint: c.fixHint,
        stages: {
          urlValidation: urlStage,
          dns: dnsStage,
          tcp: tcpStage,
          tls: baseStage,
          authRequest: baseStage,
        },
      };
    }

    // Stage 3: TLS handshake
    let tlsStage: StageCheckResult;
    if (parsed.protocol !== 'https:') {
      tlsStage = { ok: true, ms: 0, detail: 'Skipped (plain HTTP local endpoint)' };
    } else if (transport.proxyUrl) {
      tlsStage = { ok: true, ms: 0, detail: 'Delegated via HTTPS CONNECT proxy tunnel' };
    } else {
      tlsStage = await checkTlsHandshake(
        parsed.hostname,
        targetPort,
        networkCfg.connectTimeoutMs,
        networkCfg.preferIpv4 ? 4 : undefined,
      );
      if (!tlsStage.ok) {
        const errObj = new Error(tlsStage.detail) as Error & { code?: string };
        errObj.code = tlsStage.detail.split(':')[0]?.trim();
        const c = classifyLlmError(errObj, {
          providerId: provider.id,
          providerName: provider.name,
          baseUrl: provider.baseUrl,
          model: provider.model,
          elapsedMs: tlsStage.ms,
          secrets: allSecrets,
        });
        return {
          ok: false,
          providerId: provider.id,
          providerName: provider.name,
          model: provider.model,
          category: c.category,
          statusCode: null,
          latencyMs: Date.now() - overallStart,
          targetHost: parsed.host,
          proxyUsed: transport.proxyUrl,
          message: c.message,
          fixHint: c.fixHint,
          stages: {
            urlValidation: urlStage,
            dns: dnsStage,
            tcp: tcpStage,
            tls: tlsStage,
            authRequest: baseStage,
          },
        };
      }
    }

    // Stage 4: Minimal authenticated request (list models + small completion)
    if (!apiKey) {
      const authStage: StageCheckResult = { ok: false, ms: 0, detail: 'No API key configured' };
      return {
        ok: false,
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        category: 'auth',
        statusCode: null,
        latencyMs: Date.now() - overallStart,
        targetHost: parsed.host,
        proxyUsed: transport.proxyUrl,
        message: 'API key not configured',
        fixHint: `Add an API key for ${provider.name} in Settings or .env.`,
        stages: {
          urlValidation: urlStage,
          dns: dnsStage,
          tcp: tcpStage,
          tls: tlsStage,
          authRequest: authStage,
        },
      };
    }

    const reqStart = Date.now();
    const baseClean = provider.baseUrl.replace(/\/+$/, '');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    };
    if (provider.id === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/jobpilot/jobpilot';
      headers['X-Title'] = 'jobpilot';
    }

    let availableModels: string[] | undefined;
    try {
      const modelsResp = await transport.fetch(`${baseClean}/models`, {
        method: 'GET',
        headers,
      });
      if (modelsResp.ok) {
        const body = (await modelsResp.json().catch(() => ({}))) as {
          data?: Array<{ id?: string }>;
        };
        availableModels = (body.data ?? [])
          .map((m) => m.id ?? '')
          .filter(Boolean)
          .slice(0, 30);
      }

      const compResp = await transport.fetch(`${baseClean}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: provider.model,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          max_tokens: 16,
          temperature: 0,
        }),
      });

      const compText = await compResp.text();
      if (!compResp.ok) {
        const fakeErr = {
          name: 'APIError',
          status: compResp.status,
          message: compText.slice(0, 400),
          error: (() => {
            try {
              return JSON.parse(compText) as unknown;
            } catch {
              return { message: compText.slice(0, 400) };
            }
          })(),
        };
        const c = classifyLlmError(fakeErr, {
          providerId: provider.id,
          providerName: provider.name,
          baseUrl: provider.baseUrl,
          model: provider.model,
          elapsedMs: Date.now() - reqStart,
          secrets: allSecrets,
          proxyUrl: transport.proxyUrl,
        });
        let fix = c.fixHint;
        if (
          availableModels &&
          availableModels.length > 0 &&
          (compResp.status === 404 || compResp.status === 400)
        ) {
          const modelListed = availableModels.includes(provider.model);
          if (!modelListed) {
            fix += ` Available models for key: ${availableModels.slice(0, 6).join(', ')}.`;
          }
        }
        return {
          ok: false,
          providerId: provider.id,
          providerName: provider.name,
          model: provider.model,
          category: c.category,
          statusCode: compResp.status,
          latencyMs: Date.now() - overallStart,
          targetHost: parsed.host,
          proxyUsed: transport.proxyUrl,
          message: c.message,
          fixHint: fix,
          availableModels,
          stages: {
            urlValidation: urlStage,
            dns: dnsStage,
            tcp: tcpStage,
            tls: tlsStage,
            authRequest: { ok: false, ms: Date.now() - reqStart, detail: c.message },
          },
        };
      }

      return {
        ok: true,
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        category: null,
        statusCode: compResp.status,
        latencyMs: Date.now() - overallStart,
        targetHost: parsed.host,
        proxyUsed: transport.proxyUrl,
        message: `Connected to ${provider.name} (${provider.model}) in ${Date.now() - overallStart}ms`,
        availableModels,
        stages: {
          urlValidation: urlStage,
          dns: dnsStage,
          tcp: tcpStage,
          tls: tlsStage,
          authRequest: {
            ok: true,
            ms: Date.now() - reqStart,
            detail: `HTTP ${compResp.status} (authenticated, ${availableModels?.length ?? 0} models listed)`,
          },
        },
      };
    } catch (err) {
      const c = classifyLlmError(err, {
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: provider.baseUrl,
        model: provider.model,
        elapsedMs: Date.now() - reqStart,
        secrets: allSecrets,
        proxyUrl: transport.proxyUrl,
      });
      return {
        ok: false,
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        category: c.category,
        statusCode: c.status ?? null,
        latencyMs: Date.now() - overallStart,
        targetHost: parsed.host,
        proxyUsed: transport.proxyUrl,
        message: c.message,
        fixHint: c.fixHint,
        availableModels,
        stages: {
          urlValidation: urlStage,
          dns: dnsStage,
          tcp: tcpStage,
          tls: tlsStage,
          authRequest: { ok: false, ms: Date.now() - reqStart, detail: c.message },
        },
      };
    }
  } finally {
    await transport.close();
  }
}
