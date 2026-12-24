import { forwardRef, ButtonHTMLAttributes } from 'react';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  ariaLabel: string;
}

const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ ariaLabel, type = 'button', children, ...props }, ref) => {
    return (
      <button ref={ref} type={type} aria-label={ariaLabel} {...props}>
        {children}
      </button>
    );
  }
);

IconButton.displayName = 'IconButton';

export default IconButton;
