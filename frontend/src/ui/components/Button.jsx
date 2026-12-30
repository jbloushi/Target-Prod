import React from 'react';

const Button = ({
  children,
  variant = 'primary',
  icon,
  fullWidth,
  loading = false,
  loadingText,
  disabled = false,
  className = '',
  ...props
}) => {
  const variantClass = variant === 'primary'
    ? 'btn-primary'
    : variant === 'secondary'
      ? 'btn-outline'
      : variant === 'ghost'
        ? 'btn-ghost'
        : variant === 'outline'
          ? 'btn-outline'
          : variant === 'icon'
            ? 'btn-square btn-ghost'
            : 'btn-neutral';

  const isDisabled = Boolean(disabled || loading);

  return (
    <button
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={`btn ${variantClass} ${fullWidth ? 'w-full' : ''} font-bold text-xs gap-2 disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
      {...props}
    >
      {loading ? (
        <span className="loading loading-spinner loading-xs" aria-hidden="true" />
      ) : (
        icon && <span className="btn-icon inline-flex items-center">{icon}</span>
      )}
      {loading && loadingText ? loadingText : children}
    </button>
  );
};

export default Button;
