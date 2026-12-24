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
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const textareaId = id ?? generatedId;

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
          className={className}
          {...props}
        />
        {helperText}
        {error && <p className="form-error">{error}</p>}
      </div>
    );
  }
);

FormTextarea.displayName = 'FormTextarea';
