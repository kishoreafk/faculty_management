import { useState, useEffect, useRef, useCallback } from 'react';
import api from '../utils/api';

export const ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);
export const DEFAULT_POLL_INTERVAL_MS = 30_000;
export const DEFAULT_COOLDOWN_MS = 1_500;

export interface NotificationItem {
  id: number;
  type: 'USER' | 'LEAVE' | 'PRODUCT' | string;
  faculty_name?: string;
  leave_type?: string;
  total_days?: number;
  item_name?: string;
  quantity?: number;
  email?: string;
  created_at: string;
  [key: string]: any;
}

export interface UseNotificationsOptions {
  role?: string | null;
  isOpen: boolean;
  pathname: string;
  pollIntervalMs?: number;
  cooldownMs?: number;
}

export interface UseNotificationsResult {
  notificationCount: number;
  notifications: NotificationItem[];
  isLoadingList: boolean;
  hasLoadedCount: boolean;
  refreshCount: (options?: { force?: boolean }) => Promise<void>;
  refreshList: (options?: { force?: boolean }) => Promise<void>;
}

export function isAdminRole(role?: string | null): boolean {
  return Boolean(role && ADMIN_ROLES.has(role));
}

export function useNotifications({
  role,
  isOpen,
  pathname,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  cooldownMs = DEFAULT_COOLDOWN_MS,
}: UseNotificationsOptions): UseNotificationsResult {
  const [notificationCount, setNotificationCount] = useState(0);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [hasLoadedCount, setHasLoadedCount] = useState(false);

  const isAdmin = isAdminRole(role);
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const isMountedRef = useRef(true);
  const countInFlightRef = useRef(false);
  const listInFlightRef = useRef(false);
  const lastCountFetchAtRef = useRef(0);
  const countRequestIdRef = useRef(0);
  const listRequestIdRef = useRef(0);
  const countAbortControllerRef = useRef<AbortController | null>(null);
  const listAbortControllerRef = useRef<AbortController | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const prevPathnameRef = useRef(pathname);
  const prevIsOpenRef = useRef(isOpen);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const clearPollingInterval = useCallback(() => {
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const abortPendingRequests = useCallback(() => {
    countRequestIdRef.current += 1;
    listRequestIdRef.current += 1;
    if (countAbortControllerRef.current) {
      countAbortControllerRef.current.abort();
      countAbortControllerRef.current = null;
    }
    if (listAbortControllerRef.current) {
      listAbortControllerRef.current.abort();
      listAbortControllerRef.current = null;
    }
    countInFlightRef.current = false;
    listInFlightRef.current = false;
  }, []);

  const refreshCount = useCallback(
    async ({ force = false }: { force?: boolean } = {}) => {
      if (!isMountedRef.current || !isAdminRef.current) {
        return;
      }

      const now = Date.now();
      if (!force) {
        if (countInFlightRef.current) {
          return;
        }
        if (now - lastCountFetchAtRef.current < cooldownMs) {
          return;
        }
      } else if (countAbortControllerRef.current) {
        countAbortControllerRef.current.abort();
        countAbortControllerRef.current = null;
      }

      const controller = new AbortController();
      countAbortControllerRef.current = controller;
      countInFlightRef.current = true;
      lastCountFetchAtRef.current = now;
      const requestId = ++countRequestIdRef.current;

      try {
        const res = await api.get('/dashboard/notifications', {
          signal: controller.signal,
        });
        if (
          isMountedRef.current &&
          isAdminRef.current &&
          requestId === countRequestIdRef.current
        ) {
          const total = typeof res.data?.total === 'number' ? res.data.total : 0;
          setNotificationCount(total);
          setHasLoadedCount(true);
        }
      } catch {
        // Ignore aborted or failed background notification count requests
      } finally {
        if (requestId === countRequestIdRef.current) {
          countInFlightRef.current = false;
          if (countAbortControllerRef.current === controller) {
            countAbortControllerRef.current = null;
          }
        }
      }
    },
    [cooldownMs]
  );

  const refreshList = useCallback(async ({ force = false }: { force?: boolean } = {}) => {
    if (!isMountedRef.current || !isAdminRef.current) {
      return;
    }

    if (!force && listInFlightRef.current) {
      return;
    }

    if (force && listAbortControllerRef.current) {
      listAbortControllerRef.current.abort();
      listAbortControllerRef.current = null;
    }

    const controller = new AbortController();
    listAbortControllerRef.current = controller;
    listInFlightRef.current = true;
    const requestId = ++listRequestIdRef.current;
    setIsLoadingList(true);

    try {
      const res = await api.get('/dashboard/notifications/list', {
        signal: controller.signal,
      });
      if (
        isMountedRef.current &&
        isAdminRef.current &&
        requestId === listRequestIdRef.current
      ) {
        const list = Array.isArray(res.data?.notifications) ? res.data.notifications : [];
        setNotifications(list);
        if (typeof res.data?.total === 'number') {
          setNotificationCount(res.data.total);
          setHasLoadedCount(true);
        }
      }
    } catch {
      // Ignore aborted or failed notification list requests
    } finally {
      if (requestId === listRequestIdRef.current) {
        listInFlightRef.current = false;
        if (listAbortControllerRef.current === controller) {
          listAbortControllerRef.current = null;
        }
        if (isMountedRef.current) {
          setIsLoadingList(false);
        }
      }
    }
  }, []);

  // Main coordinated polling and event listener lifecycle
  useEffect(() => {
    if (!isAdmin) {
      clearPollingInterval();
      abortPendingRequests();
      lastCountFetchAtRef.current = 0;
      setNotificationCount(0);
      setNotifications([]);
      setIsLoadingList(false);
      setHasLoadedCount(false);
      return;
    }

    const startPolling = () => {
      if (intervalRef.current !== null || document.hidden) {
        return;
      }
      intervalRef.current = setInterval(() => {
        if (!document.hidden) {
          void refreshCount();
        }
      }, pollIntervalMs);
    };

    if (!document.hidden) {
      void refreshCount();
      startPolling();
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearPollingInterval();
      } else {
        startPolling();
        void refreshCount();
      }
    };

    const handleFocus = () => {
      if (!document.hidden) {
        startPolling();
        void refreshCount();
      }
    };

    const handleNotificationUpdate = () => {
      void refreshCount({ force: true });
      if (isOpenRef.current) {
        void refreshList({ force: true });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('notificationUpdate', handleNotificationUpdate);

    return () => {
      clearPollingInterval();
      abortPendingRequests();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('notificationUpdate', handleNotificationUpdate);
    };
  }, [isAdmin, pollIntervalMs, refreshCount, refreshList, clearPollingInterval, abortPendingRequests]);

  // Refresh count on route navigation (without duplicating the initial mount fetch)
  useEffect(() => {
    if (prevPathnameRef.current === pathname) {
      return;
    }
    prevPathnameRef.current = pathname;

    if (isAdmin && !document.hidden) {
      void refreshCount();
    }
  }, [pathname, isAdmin, refreshCount]);

  // Lazily fetch the notification list only when the dropdown opens
  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;

    if (isOpen && !wasOpen && isAdmin) {
      void refreshList({ force: true });
    }
  }, [isOpen, isAdmin, refreshList]);

  return {
    notificationCount,
    notifications,
    isLoadingList,
    hasLoadedCount,
    refreshCount,
    refreshList,
  };
}
