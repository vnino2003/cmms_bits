import { ref } from 'vue';
import { api } from '../api';

/** Public identity from Settings and server config (no client data). Fetched once per page load and shared. */
export interface PublicInfo {
  provider_name: string;
  provider_name_set?: boolean;
  provider_address?: string;
  provider_contact?: string;
  corporate_site_url: string;
  /** Configured origins of the two web apps (server config, never derived from the request). */
  public_web_origin?: string;
  staff_web_origin?: string;
  /** Whether the public site shows a "Staff access" link (off unless the server enables it). */
  show_staff_link?: boolean;
  /** Hosted client-demo deployment: fictional data; e-mail held (test_sink) or limited to an allowlist. */
  demo_environment?: boolean;
  demo_email?: 'test_sink' | 'allowlist';
}
const info = ref<PublicInfo | null>(null);
let pending: Promise<void> | null = null;

export function usePublicInfo() {
  if (!info.value && !pending)
    pending = api
      .get<PublicInfo>('/public/info')
      .then((r) => void (info.value = r))
      .catch(() => void (info.value = null))
      .finally(() => (pending = null));
  return info;
}

/** Display name: the configured provider name, or a neutral label while it is still the placeholder. */
export const providerLabel = (i: PublicInfo | null) => (i && i.provider_name_set !== false ? i.provider_name : 'Biomedical equipment services');

/** Only an http(s) origin with no path, query or credentials is accepted from config. */
export function cleanOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const u = new URL(raw);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
    // ".invalid" never resolves (RFC 2606): the way a deployment says "no public website" (client demo).
    if (u.hostname.endsWith('.invalid')) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Absolute link to a fixed path on the other app's configured origin. `path` is always a constant
 * from this code base (never user input); anything that is not a plain absolute path is refused.
 */
function onOrigin(origin: string | null, path: string): string | undefined {
  if (!origin || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) return undefined;
  return origin + path;
}
export const publicSiteUrl = (i: PublicInfo | null, path: string) => onOrigin(cleanOrigin(i?.public_web_origin), path);
export const staffAppUrl = (i: PublicInfo | null, path: string) => onOrigin(cleanOrigin(i?.staff_web_origin), path);
