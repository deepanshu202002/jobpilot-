import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretsVault } from '@jobpilot/core';
import { SettingsRepository, createSqliteDatabase } from '@jobpilot/db';
import { ComposioLoggingPlugin, PluginRegistry } from './index.js';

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
      expect(registry.list()).toEqual([
        { id: 'composio', name: 'Composio Application Logger', enabled: false },
      ]);
    } finally {
      handle.close();
    }
  });
});
