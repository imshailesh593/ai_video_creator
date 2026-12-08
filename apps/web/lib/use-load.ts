'use client';
import { ApiError } from '@avp/client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

/** GET a resource; send signed-out visitors to the login page. */
export function useLoad<T>(path: string) {
  const router = useRouter();
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      setData(await api.request<T>('GET', path));
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace('/login');
      else setError((e as Error).message);
    }
  }, [path, router]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, reload };
}
