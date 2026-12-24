import React, { useId } from 'react';

export interface FormCheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: string;
  hideLabel?: boolean;
  error?: string;
  containerClassName?: string;
  labelClassName?: string;
}

export const FormCheckbox = React.forwardRef<HTMLInputElement, FormCheckboxProps>(
  (
    {
      id,
      label,
      hideLabel = false,
      error,
      containerClassName,
      labelClassName = 'text-sm',
      className,
      'aria-invalid': ariaInvalid,
      'aria-describedby': ariaDescribedBy,
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const checkboxId = id ?? generatedId;
    const errorId = `${checkboxId}-error`;
    const describedBy = [ariaDescribedBy, error ? errorId : undefined]
      .filter(Boolean)
      .join(' ') || undefined;
    const resolvedContainerClass =
      containerClassName ?? (hideLabel ? 'inline-flex items-center' : 'flex items-center');
    const resolvedInputClass = className ?? (hideLabel ? 'rounded' : 'mr-2');

    return (
      <div>
        <div className={resolvedContainerClass}>
          <input
            ref={ref}
            id={checkboxId}
            type="checkbox"
            aria-invalid={ariaInvalid ?? (error ? 'true' : undefined)}
            aria-describedby={describedBy}
            className={resolvedInputClass}
            {...props}
          />
          {label && (
            <label
              htmlFor={checkboxId}
              className={hideLabel ? 'sr-only' : labelClassName}
            >
              {label}
            </label>
          )}
        </div>
        {error && <p id={errorId} className="form-error">{error}</p>}
      </div>
    );
  }
);

FormCheckbox.displayName = 'FormCheckbox';
