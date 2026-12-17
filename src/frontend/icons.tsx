import type { ReactNode } from 'react';

/** Four plain line icons for the rail. Decorative: the word is always printed beside each. */
const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

export function LedgerIcon(): ReactNode {
  return (
    <svg {...base}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 10h16M10 4v16" />
    </svg>
  );
}
export function RiskIcon(): ReactNode {
  return (
    <svg {...base}>
      <path d="M12 4 3 20h18L12 4Z" />
      <path d="M12 10v4M12 17.2v.1" />
    </svg>
  );
}
export function ImportIcon(): ReactNode {
  return (
    <svg {...base}>
      <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
    </svg>
  );
}
export function SettingsIcon(): ReactNode {
  return (
    <svg {...base}>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </svg>
  );
}

export function AutomationIcon(): ReactNode {
  return (
    <svg {...base}>
      <path d="M13 3 5 13h6l-1 8 8-10h-6z" />
    </svg>
  );
}
