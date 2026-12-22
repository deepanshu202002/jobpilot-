import { describe, expect, it } from 'vitest';
import {
  buildAdvancedSiteCredentialPayload,
  validateGoogleAccountForm,
  validateAdvancedSiteForm,
} from './vault-form.js';

describe('Settings Website Login Vault Form Helpers', () => {
  it('validates global Google account email and password with zero URL fields', () => {
    expect(validateGoogleAccountForm({ email: '', password: 'secret', editingExisting: false })).toMatch(
      /email/i,
    );
    expect(
      validateGoogleAccountForm({ email: 'not-an-email', password: 'secret', editingExisting: false }),
    ).toMatch(/valid.*email/i);
    expect(
      validateGoogleAccountForm({ email: 'you@gmail.com', password: '', editingExisting: false }),
    ).toMatch(/password/i);
    expect(
      validateGoogleAccountForm({ email: 'you@gmail.com', password: '', editingExisting: true }),
    ).toBeNull();
    expect(
      validateGoogleAccountForm({
        email: 'you@gmail.com',
        password: 'MyPassword#1',
        editingExisting: false,
      }),
    ).toBeNull();
  });

  it('allows saving advanced site logins without a Login URL while showing inline errors for missing fields', () => {
    expect(
      validateAdvancedSiteForm({
        preset: 'custom',
        domain: '',
        loginUrl: '',
        username: 'user@example.com',
        password: 'pw',
        editingExisting: false,
      }),
    ).toMatch(/domain|website/i);

    expect(
      validateAdvancedSiteForm({
        preset: 'naukri',
        domain: 'naukri.com',
        loginUrl: '',
        username: '',
        password: 'pw',
        editingExisting: false,
      }),
    ).toMatch(/email|username/i);

    expect(
      validateAdvancedSiteForm({
        preset: 'naukri',
        domain: 'naukri.com',
        loginUrl: '',
        username: 'user@example.com',
        password: '',
        editingExisting: false,
      }),
    ).toMatch(/password/i);

    const payload = buildAdvancedSiteCredentialPayload({
      preset: 'custom',
      domain: 'careers.acme.ai',
      label: '',
      siteKey: '',
      loginUrl: '',
      username: 'user@example.com',
      password: 'pw',
    });
    expect(payload.siteKey).toBe('careers-acme-ai');
    expect(payload.domain).toBe('careers.acme.ai');
    expect(payload.loginUrl).toBe('');
    expect(payload.password).toBe('pw');
  });
});
