import { Loader2 } from 'lucide-react';

interface LoadingIndicatorProps {
  message?: string;
  className?: string;
}

export default function LoadingIndicator({
  message = 'Loading...',
  className = 'p-8',
}: LoadingIndicatorProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={`flex items-center justify-center gap-2.5 text-secondary-600 ${className}`}
    >
      <Loader2 className="w-5 h-5 animate-spin text-primary-600 flex-shrink-0" aria-hidden="true" />
      <span className="text-sm font-medium">{message}</span>
    </div>
  );
}
