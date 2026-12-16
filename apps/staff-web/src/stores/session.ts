import type { Permission } from '@bsp/shared';
import { defineStore } from 'pinia';
import { api } from '@bsp/ui/api';

export interface Me {
  id: string;
  email: string;
  full_name: string;
  kind: 'provider' | 'client';
  roles: string[];
  permissions: Permission[];
  client_org_id: string | null;
  client_org_name: string | null;
  authorities: { id: string; kind: string; site_id: string | null }[];
  must_change_password: boolean;
}

export const useSession = defineStore('session', {
  state: () => ({ me: null as Me | null, loaded: false }),
  getters: {
    isProvider: (s) => s.me?.kind === 'provider',
  },
  actions: {
    can(...perms: Permission[]) {
      return Boolean(this.me && perms.some((p) => this.me!.permissions.includes(p)));
    },
    hasAuthority(kind: string, siteId?: string | null) {
      return Boolean(this.me?.authorities.some((a) => a.kind === kind && (!siteId || !a.site_id || a.site_id === siteId)));
    },
    async load() {
      try {
        this.me = await api.get<Me>('/me');
      } catch {
        this.me = null;
      }
      this.loaded = true;
    },
    /** Staff sign-in (the only login). Any other account is refused by the server like a wrong password. */
    async login(email: string, password: string) {
      await api.post('/auth/login', { email, password });
      await this.load();
    },
    async logout() {
      await api.post('/auth/logout').catch(() => {});
      this.me = null;
    },
  },
});
