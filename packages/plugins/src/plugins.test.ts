import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretsVault } from '@jobpilot/core';
import { SettingsRepository, createSqliteDatabase } from '@jobpilot/db';
import {
  ComposioGoogleBridge,
  ComposioLoggingPlugin,
  PluginRegistry,
  type ComposioClientLike,
} from './index.js';

describe('@jobpilot/plugins', () => {
  it('keeps Composio disabled by default and lists registered plugins', () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const composio = new ComposioLoggingPlugin(settingsRepo, vault);
      const registry = new PluginRegistry();
      registry.register(composio);

      expect(composio.isEnabled()).toBe(false);
      expect(composio.hasApiKey()).toBe(false);
      expect(registry.list()).toEqual([
        { id: 'composio', name: 'Composio Application Logger', enabled: false },
      ]);
    } finally {
      handle.close();
    }
  });

  it('manages Composio Tool Router sessions, Gmail/Calendar OAuth URLs, proxyExecute, and revoke', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(handle.db);
      const vault = new SecretsVault(crypto.randomBytes(32), 'env');
      const composio = new ComposioLoggingPlugin(settingsRepo, vault);
      composio.saveConfig({ enabled: false, apiKey: 'ak_test_composio_123' });

      let gmailActive = false;
      const deletedAccounts: string[] = [];
      let createCalls = 0;

      const mockClient: ComposioClientLike = {
        sessions: {
          create: async () => {
            createCalls += 1;
            return {
              sessionId: `sess_${createCalls}`,
              authorize: async (toolkit) => ({
                id: `ca_req_${toolkit}`,
                redirectUrl: `https://connect.composio.dev/link/${toolkit}`,
              }),
              toolkits: async ({ toolkits } = {}) => ({
                items: (toolkits ?? ['gmail']).map((slug) => ({
                  slug,
                  connection: {
                    isActive: gmailActive,
                    connectedAccount: gmailActive ? { id: 'ca_active_1', status: 'ACTIVE' } : undefined,
                  },
                })),
              }),
              proxyExecute: async (params) => {
                if (params.endpoint.includes('/users/me/profile')) {
                  return {
                    resultType: 'completed',
                    status: 200,
                    data: { emailAddress: 'candidate@gmail.com' },
                  };
                }
                return { resultType: 'completed', status: 200, data: { ok: true } };
              },
            };
          },
          use: async (id) => ({
            sessionId: id,
            authorize: async (toolkit) => ({
              id: `ca_req_${toolkit}`,
              redirectUrl: `https://connect.composio.dev/link/${toolkit}`,
            }),
            toolkits: async ({ toolkits } = {}) => ({
              items: (toolkits ?? ['gmail']).map((slug) => ({
                slug,
                connection: {
                  isActive: gmailActive,
                  connectedAccount: gmailActive ? { id: 'ca_active_1', status: 'ACTIVE' } : undefined,
                },
              })),
            }),
            proxyExecute: async (params) => {
              if (params.endpoint.includes('/users/me/profile')) {
                return {
                  resultType: 'completed',
                  status: 200,
                  data: { emailAddress: 'candidate@gmail.com' },
                };
              }
              return { resultType: 'completed', status: 200, data: { reused: id } };
            },
          }),
        },
        connectedAccounts: {
          delete: async (nanoid) => {
            deletedAccounts.push(nanoid);
            gmailActive = false;
            return { deleted: true };
          },
        },
      };

      const bridge = new ComposioGoogleBridge(composio, settingsRepo, () => mockClient);
      expect(bridge.isAvailable()).toBe(true);

      const auth = await bridge.authorizeToolkit('gmail');
      expect(auth.redirectUrl).toBe('https://connect.composio.dev/link/gmail');
      expect(createCalls).toBe(1);

      expect((await bridge.isToolkitConnected('gmail')).connected).toBe(false);

      gmailActive = true;
      const connectedProbe = await bridge.isToolkitConnected('gmail');
      expect(connectedProbe.connected).toBe(true);
      expect(connectedProbe.accountLabel).toBe('candidate@gmail.com');
      // Reused saved session rather than creating a second session
      expect(createCalls).toBe(1);

      const proxyRes = await bridge.proxyExecute({
        toolkit: 'googlecalendar',
        endpoint: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
        method: 'GET',
      });
      expect(proxyRes.status).toBe(200);
      expect(proxyRes.data).toEqual({ reused: 'sess_1' });

      await bridge.revokeToolkit('gmail');
      expect(deletedAccounts).toEqual(['ca_active_1']);
      expect((await bridge.isToolkitConnected('gmail')).connected).toBe(false);

      composio.saveConfig({ enabled: false, apiKey: 'ck_wrong_consumer_key_123' });
      await expect(bridge.authorizeToolkit('gmail')).rejects.toThrow(
        /Project API key starting with "ak_"/,
      );
    } finally {
      handle.close();
    }
  });
});
