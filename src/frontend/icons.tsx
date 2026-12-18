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
export function ReleaseIcon(): ReactNode {
  return (
    <svg {...base}>
      <path d="M5 21V4M5 5h11l-2 4 2 4H5" />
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

export function ProtectionIcon(): ReactNode {
  return (
    <svg {...base}>
      <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6l-7-3Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

export function DependencyIcon(): ReactNode {
  return (
    <svg {...base}>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <circle cx="12" cy="18" r="2.5" />
      <path d="M8 7.5 11 15.5M16 7.5 13 15.5" />
    </svg>
  );
}

export function DiscoveryIcon(): ReactNode {
  return (
    <svg {...base}>
      <circle cx="10.5" cy="10.5" r="5.5" />
      <path d="m15 15 5 5M8.5 10.5h4M10.5 8.5v4" />
    </svg>
  );
}
