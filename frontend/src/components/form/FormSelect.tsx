import React, { useId } from 'react';

export interface FormSelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hideLabel?: boolean;
  error?: string;
  helperText?: React.ReactNode;
  containerClassName?: string;
  labelClassName?: string;
  children: React.ReactNode;
}

export const FormSelect = React.forwardRef<HTMLSelectElement, FormSelectProps>(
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
      children,
      'aria-invalid': ariaInvalid,
      'aria-describedby': ariaDescribedBy,
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const selectId = id ?? generatedId;
    const errorId = `${selectId}-error`;
    const describedBy = [ariaDescribedBy, error ? errorId : undefined]
      .filter(Boolean)
      .join(' ') || undefined;

    return (
      <div className={containerClassName}>
        {label && (
          <label
            htmlFor={selectId}
            className={hideLabel ? 'sr-only' : labelClassName}
          >
            {label}
          </label>
        )}
        <select
          ref={ref}
          id={selectId}
          aria-invalid={ariaInvalid ?? (error ? 'true' : undefined)}
          aria-describedby={describedBy}
          className={className}
          {...props}
        >
          {children}
        </select>
        {helperText}
        {error && <p id={errorId} className="form-error">{error}</p>}
      </div>
    );
  }
);

FormSelect.displayName = 'FormSelect';
