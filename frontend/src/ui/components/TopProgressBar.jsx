import React from 'react';

const TopProgressBar = ({ active = false, label = 'Refreshing data...', className = '' }) => {
  if (!active) return null;

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-busy="true"
      className={`relative w-full h-1 overflow-hidden bg-primary/15 dark:bg-sky-500/20 ${className}`}
    >
      <div
        className="absolute inset-y-0 w-2/5 rounded-full bg-gradient-to-r from-transparent via-primary to-sky-400"
        style={{ animation: 'tlTopProgressSlide 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite' }}
      />
      <style>{`
        @keyframes tlTopProgressSlide {
          0% { transform: translateX(-120%); }
          100% { transform: translateX(350%); }
        }
      `}</style>
    </div>
  );
};

export default TopProgressBar;
