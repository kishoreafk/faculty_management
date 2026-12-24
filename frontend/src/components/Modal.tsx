import React, { useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'framer-motion';
import IconButton from './IconButton';

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  showCloseButton?: boolean;
  closeButtonAriaLabel?: string;
  maxWidthClassName?: string;
  contentClassName?: string;
  zIndexClassName?: string;
  titleClassName?: string;
  descriptionClassName?: string;
}

export default function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  showCloseButton = false,
  closeButtonAriaLabel = 'Close',
  maxWidthClassName = 'max-w-md',
  contentClassName = '',
  zIndexClassName = 'z-50',
  titleClassName = 'text-xl font-bold',
  descriptionClassName = 'text-sm text-gray-600 mb-4',
}: ModalProps) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  if (open && !wasOpenRef.current && typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      triggerRef.current = active;
    }
  }
  wasOpenRef.current = open;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className={`fixed inset-0 bg-black bg-opacity-50 ${zIndexClassName}`}
              />
            </Dialog.Overlay>
            <div
              className={`fixed inset-0 flex items-center justify-center p-4 pointer-events-none ${zIndexClassName}`}
            >
              <Dialog.Content
                asChild
                forceMount
                aria-modal="true"
                {...(description ? {} : { 'aria-describedby': undefined })}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  const trigger = triggerRef.current;
                  triggerRef.current = null;
                  if (trigger && trigger.isConnected) {
                    trigger.focus();
                  }
                }}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={{ duration: 0.15 }}
                  className={`pointer-events-auto bg-white rounded-lg p-6 w-full shadow-xl focus:outline-none ${maxWidthClassName} ${contentClassName}`}
                >
                  <div className={`flex justify-between items-start ${description ? 'mb-2' : 'mb-4'}`}>
                    <Dialog.Title className={titleClassName}>{title}</Dialog.Title>
                    {showCloseButton && (
                      <Dialog.Close asChild>
                        <IconButton
                          ariaLabel={closeButtonAriaLabel}
                          className="text-gray-500 hover:text-gray-700 text-2xl leading-none rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                        >
                          <span aria-hidden="true">&times;</span>
                        </IconButton>
                      </Dialog.Close>
                    )}
                  </div>
                  {description && (
                    <Dialog.Description className={descriptionClassName}>
                      {description}
                    </Dialog.Description>
                  )}
                  {children}
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
