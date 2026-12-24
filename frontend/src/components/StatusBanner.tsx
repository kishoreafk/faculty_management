import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export type StatusBannerVariant = 'error' | 'success' | 'info' | 'warning';

interface StatusBannerProps {
  variant: StatusBannerVariant;
  message?: string | null;
  title?: string;
  onDismiss?: () => void;
  className?: string;
  id?: string;
}

const variantStyles: Record<
  StatusBannerVariant,
  {
    container: string;
    iconColor: string;
    dismissHover: string;
    Icon: typeof AlertCircle;
  }
> = {
  error: {
    container: 'bg-danger-50 border border-danger-200 text-danger-800',
    iconColor: 'text-danger-600',
    dismissHover: 'hover:bg-danger-100 focus:ring-danger-500',
    Icon: AlertCircle,
  },
  success: {
    container: 'bg-success-50 border border-success-200 text-success-800',
    iconColor: 'text-success-600',
    dismissHover: 'hover:bg-success-100 focus:ring-success-500',
    Icon: CheckCircle2,
  },
  info: {
    container: 'bg-primary-50 border border-primary-200 text-primary-800',
    iconColor: 'text-primary-600',
    dismissHover: 'hover:bg-primary-100 focus:ring-primary-500',
    Icon: Info,
  },
  warning: {
    container: 'bg-warning-50 border border-warning-200 text-warning-800',
    iconColor: 'text-warning-600',
    dismissHover: 'hover:bg-warning-100 focus:ring-warning-500',
    Icon: AlertTriangle,
  },
};

export default function StatusBanner({
  variant,
  message,
  title,
  onDismiss,
  className = '',
  id,
}: StatusBannerProps) {
  const isError = variant === 'error';
  const role = isError ? 'alert' : 'status';
  const ariaLive = isError ? 'assertive' : 'polite';
  const { container, iconColor, dismissHover, Icon } = variantStyles[variant];
  const hasContent = Boolean(message && message.trim().length > 0);

  return (
    <div
      id={id}
      role={role}
      aria-live={ariaLive}
      aria-atomic="true"
      className={hasContent ? className : 'sr-only !m-0'}
    >
      {hasContent && (
        <div
          className={`flex items-start gap-3 px-4 py-3 rounded-lg text-sm ${container}`}
        >
          <Icon className={`w-5 h-5 flex-shrink-0 mt-0.5 ${iconColor}`} aria-hidden="true" />
          <div className="flex-1 min-w-0">
            {title && <p className="font-semibold mb-0.5">{title}</p>}
            <p>{message}</p>
          </div>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss message"
              className={`p-1 rounded-md transition-colors focus:outline-none focus:ring-2 focus:ring-offset-1 ${dismissHover}`}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
