import { ReactNode } from 'react';
import { motion } from 'framer-motion';

export interface SelectableCardProps {
  selected: boolean;
  onSelect: () => void;
  className?: string;
  ariaLabel?: string;
  children: ReactNode;
}

export default function SelectableCard({
  selected,
  onSelect,
  className = '',
  ariaLabel,
  children,
}: SelectableCardProps) {
  return (
    <motion.button
      type="button"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      aria-pressed={selected}
      aria-label={ariaLabel}
      onClick={onSelect}
      className={`block w-full text-left border rounded-lg p-4 cursor-pointer hover:shadow-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 ${
        selected ? 'border-blue-500 bg-blue-50' : ''
      } ${className}`.trim()}
    >
      {children}
    </motion.button>
  );
}
