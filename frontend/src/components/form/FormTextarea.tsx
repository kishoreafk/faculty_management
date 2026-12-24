import React, { useId } from 'react';

export interface FormTextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hideLabel?: boolean;
  error?: string;
  helperText?: React.ReactNode;
  containerClassName?: string;
  labelClassName?: string;
}

export const FormTextarea = React.forwardRef<HTMLTextAreaElement, FormTextareaProps>(
  (
    {
      id,
      label,
      hideLabel = false,
      error,
      helperText,
      containerClassName,
      labelClassName = 'form-label',
      className = 'form-input',
      'aria-invalid': ariaInvalid,
      'aria-describedby': ariaDescribedBy,
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const textareaId = id ?? generatedId;
    const errorId = `${textareaId}-error`;
    const describedBy = [ariaDescribedBy, error ? errorId : undefined]
      .filter(Boolean)
      .join(' ') || undefined;

    return (
      <div className={containerClassName}>
        {label && (
          <label
            htmlFor={textareaId}
            className={hideLabel ? 'sr-only' : labelClassName}
          >
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={textareaId}
          aria-invalid={ariaInvalid ?? (error ? 'true' : undefined)}
          aria-describedby={describedBy}
          className={className}
          {...props}
        />
        {helperText}
        {error && <p id={errorId} className="form-error">{error}</p>}
      </div>
    );
  }
);

FormTextarea.displayName = 'FormTextarea';
