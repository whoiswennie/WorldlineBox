import path from 'node:path';

import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  MAX_TRUSTED_DOMAINS,
  networkWebSecuritySettingsSchema,
  normalizeTrustedDomain,
  type NetworkSettingsMutationResult,
  type NetworkSettingsSnapshot,
  type NetworkWebSecuritySettings,
} from '../shared/network-settings';
import { readAtomicJsonFile, writeAtomicJsonFile } from './atomic-json-file';

export class OnlineWebSettingsStore {
  readonly #file: string;
  #security: NetworkWebSecuritySettings = structuredClone(DEFAULT_NETWORK_SETTINGS_SNAPSHOT.webSecurity);

  constructor(userDataPath: string, private readonly onError: (error: unknown) => void) {
    this.#file = path.join(userDataPath, 'online-web-settings.json');
    try {
      const stored = readAtomicJsonFile(this.#file);
      if (stored !== undefined) this.#security = networkWebSecuritySettingsSchema.parse(JSON.parse(stored));
    } catch (error) {
      this.onError(error);
    }
  }

  getSnapshot(): NetworkSettingsSnapshot {
    return { webSecurity: structuredClone(this.#security) };
  }

  #save(security: NetworkWebSecuritySettings): NetworkSettingsMutationResult {
    try {
      writeAtomicJsonFile(this.#file, JSON.stringify(security));
      this.#security = security;
      return { ok: true, snapshot: this.getSnapshot() };
    } catch (error) {
      this.onError(error);
      return { ok: false, code: 'save-failed' };
    }
  }

  setAllowAnyWebpage(allowAnyWebpage: boolean): NetworkSettingsMutationResult {
    return this.#save({ ...this.#security, allowAnyWebpage });
  }

  addTrustedDomain(raw: string): NetworkSettingsMutationResult {
    const domain = normalizeTrustedDomain(raw);
    if (!domain) return { ok: false, code: 'invalid-domain' };
    const domains = this.#security.trustedDomains;
    if (domains.includes(domain)) return { ok: true, snapshot: this.getSnapshot() };
    if (domains.length >= MAX_TRUSTED_DOMAINS) return { ok: false, code: 'trusted-domain-limit' };
    return this.#save({ ...this.#security, trustedDomains: [...domains, domain] });
  }

  removeTrustedDomain(raw: string): NetworkSettingsMutationResult {
    const domain = normalizeTrustedDomain(raw);
    if (!domain) return { ok: false, code: 'invalid-domain' };
    return this.#save({
      ...this.#security,
      trustedDomains: this.#security.trustedDomains.filter(value => value !== domain),
    });
  }
}
