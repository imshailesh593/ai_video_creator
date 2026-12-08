import { createApi } from '@avp/client';
import type { AuthProvider, DataProvider } from '@refinedev/core';

export const api = createApi('admin');

export const authProvider: AuthProvider = {
  // The login screen handles password and 2FA itself, then calls this.
  login: async () => ({ success: true, redirectTo: '/' }),
  logout: async () => {
    await api.logout();
    return { success: true, redirectTo: '/login' };
  },
  check: async () => {
    try {
      // Succeeds only for an admin who passed 2FA.
      await api.request('GET', '/admin/stats');
      return { authenticated: true };
    } catch {
      return { authenticated: false, redirectTo: '/login' };
    }
  },
  onError: async (error) => (error?.status === 401 ? { logout: true } : {}),
};

const unsupported = () => Promise.reject(new Error('Not supported'));

export const dataProvider: DataProvider = {
  getList: async ({ resource, pagination, filters }) => {
    const query = new URLSearchParams({
      page: String(pagination?.currentPage ?? 1),
      pageSize: String(pagination?.pageSize ?? 20),
    });
    for (const filter of filters ?? []) {
      if ('field' in filter && filter.value) query.set(filter.field, String(filter.value));
    }
    return api.request('GET', `/admin/${resource}?${query}`);
  },
  custom: async ({ url }) => ({ data: await api.request('GET', url) }),
  getApiUrl: () => '/api',
  getOne: unsupported,
  create: unsupported,
  update: unsupported,
  deleteOne: unsupported,
};
