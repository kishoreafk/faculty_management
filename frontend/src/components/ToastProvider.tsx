import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastVariant = 'success' | 'error' | 'info';

export interface ToastOptions {
  /**
   * Optional auto-dismiss delay in milliseconds for polite (success/info) toasts.
   * Error toasts always persist until explicitly dismissed by the user (WCAG 2.2 SC 2.2.1).
   */
  duration?: number;
  /**
   * When true, prevents polite toasts from auto-dismissing.
   */
  persist?: boolean;
}

interface ToastItem {
  id: number;
  variant: ToastVariant;
  message: string;
}

interface ToastContextValue {
  success: (message: string, options?: ToastOptions) => number;
  error: (message: string, options?: ToastOptions) => number;
  info: (message: string, options?: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const DEFAULT_POLITE_DURATION_MS = 5000;

const noopToastContext: ToastContextValue = {
  success: () => 0,
  error: () => 0,
  info: () => 0,
  dismiss: () => {},
};

const ToastContext = createContext<ToastContextValue>(noopToastContext);

const toastVariantConfig: Record<
  ToastVariant,
  {
    container: string;
    iconColor: string;
    dismissClass: string;
    Icon: typeof CheckCircle2;
  }
> = {
  success: {
    container: 'bg-white border-l-4 border-l-success-600 border border-secondary-200 text-secondary-900',
    iconColor: 'text-success-600',
    dismissClass: 'text-secondary-500 hover:text-secondary-800 hover:bg-secondary-100 focus:ring-success-500',
    Icon: CheckCircle2,
  },
  error: {
    container: 'bg-danger-50 border-l-4 border-l-danger-600 border border-danger-200 text-danger-900',
    iconColor: 'text-danger-600',
    dismissClass: 'text-danger-700 hover:text-danger-900 hover:bg-danger-100 focus:ring-danger-500',
    Icon: AlertCircle,
  },
  info: {
    container: 'bg-white border-l-4 border-l-primary-600 border border-secondary-200 text-secondary-900',
    iconColor: 'text-primary-600',
    dismissClass: 'text-secondary-500 hover:text-secondary-800 hover:bg-secondary-100 focus:ring-primary-500',
    Icon: Info,
  },
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(0);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const addToast = useCallback(
    (variant: ToastVariant, message: string, options?: ToastOptions) => {
      const id = ++nextIdRef.current;
      setToasts((prev) => [...prev, { id, variant, message }]);

      // Error toasts must remain visible until dismissed by the user (WCAG 2.2 SC 2.2.1).
      if (variant !== 'error' && !options?.persist) {
        const duration = options?.duration ?? DEFAULT_POLITE_DURATION_MS;
        if (duration > 0) {
          const timer = setTimeout(() => {
            timersRef.current.delete(id);
            setToasts((prev) => prev.filter((item) => item.id !== id));
          }, duration);
          timersRef.current.set(id, timer);
        }
      }

      return id;
    },
    []
  );

  useEffect(() => {
    return () => {
      timersRef.current.forEach((timer) => clearTimeout(timer));
      timersRef.current.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      success: (message, options) => addToast('success', message, options),
      error: (message, options) => addToast('error', message, options),
      info: (message, options) => addToast('info', message, options),
      dismiss,
    }),
    [addToast, dismiss]
  );

  const errorToasts = toasts.filter((t) => t.variant === 'error');
  const politeToasts = toasts.filter((t) => t.variant !== 'error');

  const renderToast = (item: ToastItem) => {
    const { container, iconColor, dismissClass, Icon } = toastVariantConfig[item.variant];
    return (
      <motion.div
        key={item.id}
        initial={{ opacity: 0, y: 16, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.96 }}
        transition={{ duration: 0.2 }}
        className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-lg shadow-large text-sm ${container}`}
      >
        <Icon className={`w-5 h-5 flex-shrink-0 mt-0.5 ${iconColor}`} aria-hidden="true" />
        <p className="flex-1 min-w-0 font-medium break-words">{item.message}</p>
        <button
          type="button"
          onClick={() => dismiss(item.id)}
          aria-label="Dismiss notification"
          className={`p-1 rounded-md flex-shrink-0 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-1 ${dismissClass}`}
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </motion.div>
    );
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-label="Notifications"
        className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
      >
        {/* Persistent assertive live region for error toasts (WCAG 2.2 Technique ARIA19) */}
        <div
          role="alert"
          aria-live="assertive"
          aria-atomic="false"
          className="flex flex-col gap-2"
        >
          <AnimatePresence>{errorToasts.map(renderToast)}</AnimatePresence>
        </div>

        {/* Persistent polite live region for success/info toasts (WCAG 2.2 Technique G199 / ARIA22) */}
        <div
          role="status"
          aria-live="polite"
          aria-atomic="false"
          className="flex flex-col gap-2"
        >
          <AnimatePresence>{politeToasts.map(renderToast)}</AnimatePresence>
        </div>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
