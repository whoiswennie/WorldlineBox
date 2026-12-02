import { z } from 'zod';

export const MAX_TRUSTED_DOMAINS = 500;
export const networkWebSecuritySettingsSchema = z.strictObject({
  allowAnyWebpage: z.boolean(),
  trustedDomains: z.array(z.string().max(255)).max(MAX_TRUSTED_DOMAINS),
});
export type NetworkWebSecuritySettings = z.infer<typeof networkWebSecuritySettingsSchema>;

export const networkSettingsSnapshotSchema = z.strictObject({
  webSecurity: networkWebSecuritySettingsSchema,
});
export type NetworkSettingsSnapshot = z.infer<typeof networkSettingsSnapshotSchema>;

export const DEFAULT_NETWORK_SETTINGS_SNAPSHOT: NetworkSettingsSnapshot = {
  webSecurity: { allowAnyWebpage: false, trustedDomains: [] },
};

export const networkSettingsMutationResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), snapshot: networkSettingsSnapshotSchema }),
  z.object({ ok: z.literal(false), code: z.enum([
    'invalid-domain', 'trusted-domain-limit', 'unauthorized-sender', 'save-failed',
  ]) }),
]);
export type NetworkSettingsMutationResult = z.infer<typeof networkSettingsMutationResultSchema>;

function unbracketIpv6(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/gu, '');
}

const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp',
  'com.tw', 'org.tw', 'net.tw', 'com.hk', 'org.hk',
  'com.au', 'net.au', 'org.au',
  'co.kr', 'or.kr', 'co.nz', 'com.br', 'com.sg',
]);

/**
 * Reduces a URL or subdomain host (e.g. `space.bilibili.com`, `www.youtube.com`)
 * to its registrable root domain (`bilibili.com`, `youtube.com`) for trust rules.
 */
export function toTrustedRootDomain(raw: string): string | null {
  const normalized = normalizeTrustedDomain(raw);
  if (!normalized) return null;
  if (normalized.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(normalized)) {
    return normalized;
  }
  const labels = normalized.split('.').filter(Boolean);
  if (labels.length <= 2) return normalized;
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

export function normalizeTrustedDomain(raw: string): string | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      trimmed = url.hostname;
    } catch {
      return null;
    }
  } else {
    const slashIdx = trimmed.indexOf('/');
    if (slashIdx >= 0) trimmed = trimmed.slice(0, slashIdx);
    const colonIdx = trimmed.lastIndexOf(':');
    if (colonIdx > 0 && !trimmed.startsWith('[')) {
      const suffix = trimmed.slice(colonIdx + 1);
      if (!/^\d{1,5}$/u.test(suffix)) return null;
      const port = Number(suffix);
      if (port < 1 || port > 65535) return null;
      trimmed = trimmed.slice(0, colonIdx);
    }
  }
  const normalized = unbracketIpv6(trimmed).replace(/^\.+|\.+$/gu, '');
  if (!normalized || normalized.length > 255) {
    return null;
  }
  if (!/^[a-z0-9.-]+$/u.test(normalized) && !/^[0-9a-f:]+$/u.test(normalized)) {
    return null;
  }
  return normalized;
}

export type WebpageTrustDecision =
  | { allowed: true; reason: 'trusted' | 'allow-any'; domain: string }
  | { allowed: false; reason: 'prompt-required'; domain: string }
  | { allowed: false; reason: 'invalid-url' | 'unsupported-scheme' };

/** Checks whether an online webpage URL can load automatically under security policy. */
export function evaluateWebpageTrust(
  rawUrl: string,
  security: Pick<NetworkWebSecuritySettings, 'allowAnyWebpage' | 'trustedDomains'>,
): WebpageTrustDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { allowed: false, reason: 'invalid-url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: 'unsupported-scheme' };
  }
  const domain = unbracketIpv6(parsed.hostname);
  if (!domain) return { allowed: false, reason: 'invalid-url' };
  if (security.allowAnyWebpage) {
    return { allowed: true, reason: 'allow-any', domain };
  }
  const matched = security.trustedDomains.some((trusted) => {
    const normalized = trusted.trim().toLowerCase();
    return normalized.length > 0 && (domain === normalized || domain.endsWith(`.${normalized}`));
  });
  return matched
    ? { allowed: true, reason: 'trusted', domain }
    : { allowed: false, reason: 'prompt-required', domain };
}

export interface WorldlineBoxOnlineSettingsApi {
  get(): Promise<NetworkSettingsSnapshot>;
  setAllowAnyWebpage(allowAnyWebpage: boolean): Promise<NetworkSettingsMutationResult>;
  addTrustedDomain(domain: string): Promise<NetworkSettingsMutationResult>;
  removeTrustedDomain(domain: string): Promise<NetworkSettingsMutationResult>;
  readClipboardOnlineLink?(): Promise<{ url: string; title?: string } | null>;
  resolveOnlineLinkPreview?(url: string): Promise<{
    url: string;
    title?: string;
    kind?: 'webpage' | 'video';
  } | null>;
  resolveEmbedFrameUrl?(embedUrl: string): Promise<string | null>;
}
