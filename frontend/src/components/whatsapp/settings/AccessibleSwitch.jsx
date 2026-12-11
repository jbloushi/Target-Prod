import React from 'react';

export const AccessibleSwitch = ({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  testId,
  size = 'md'
}) => {
  const isChecked = Boolean(checked);
  const trackSize = size === 'sm' ? 'w-9 h-5' : 'w-11 h-6';
  const thumbSize = size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  const translateClass = isChecked
    ? (size === 'sm' ? 'translate-x-4 rtl:-translate-x-4' : 'translate-x-5 rtl:-translate-x-5')
    : 'translate-x-0.5 rtl:-translate-x-0.5';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isChecked}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      onClick={() => {
        if (!disabled && onChange) {
          onChange(!isChecked);
        }
      }}
      className={`relative inline-flex shrink-0 items-center rounded-full border-2 border-transparent transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-1 ${trackSize} ${
        disabled
          ? 'cursor-not-allowed opacity-50 bg-base-300'
          : isChecked
            ? 'cursor-pointer bg-primary'
            : 'cursor-pointer bg-base-300'
      }`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block transform rounded-full bg-white shadow transition-transform duration-150 ${thumbSize} ${translateClass}`}
      />
    </button>
  );
};

export default AccessibleSwitch;
