import React, { useId } from 'react';

export interface FormFieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hideLabel?: boolean;
  error?: string;
  helperText?: React.ReactNode;
  containerClassName?: string;
  labelClassName?: string;
}

export const FormField = React.forwardRef<HTMLInputElement, FormFieldProps>(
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
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const inputId = id ?? generatedId;

    return (
      <div className={containerClassName}>
        {label && (
          <label
            htmlFor={inputId}
            className={hideLabel ? 'sr-only' : labelClassName}
          >
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={className}
          {...props}
        />
        {helperText}
        {error && <p className="form-error">{error}</p>}
      </div>
    );
  }
);

FormField.displayName = 'FormField';
