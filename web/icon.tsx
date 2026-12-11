import type { ReactNode } from 'react';

const shapes = {
  pill: <><path d="M4.3 12.9 12.9 4.3a4.8 4.8 0 0 1 6.8 6.8l-8.6 8.6a4.8 4.8 0 0 1-6.8-6.8ZM8.6 8.6l6.8 6.8" /></>,
  home: <><path d="m2.8 11 9.2-7.4 9.2 7.4M5.4 10v9.6h13.2V10" /><path d="M9 14.2h1.7l1.1-2.1 1.5 3.9 1.1-1.8H16" /></>,
  logout: <path d="M10 5H5v14h5m3-7h8m-3.5-3.5 3.5 3.5-3.5 3.5" />,
  pulse: <path d="M2 12h5l2.5-6 4.5 12 3-6h5" />,
  elder: <><circle cx="12" cy="7" r="3.2" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></>,
  family: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.8M16 3.2a4 4 0 0 1 0 7.7" /><circle cx="9" cy="7" r="4" /></>,
  care: <><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M9 3h6v4H9zM8 12h8M8 16h5" /></>,
  coach: <path d="M4 19V5m0 14h16M8 15l4-5 4 2 4-6" />,
  medical: <><path d="M8 3v4a4 4 0 1 0 8 0V3M6 3h4m4 0h4M12 11v4a5 5 0 0 0 5 5 4 4 0 0 0 4-4v-1" /><circle cx="21" cy="13" r="2" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  alert: <><path d="M10.3 4.4 2.6 18a1.8 1.8 0 0 0 1.6 2.6h15.6a1.8 1.8 0 0 0 1.6-2.6L13.7 4.4a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4m0 3.5h.01" /></>,
  arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
  chevron: <path d="m10 6 6 6-6 6" />,
  reset: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0 0V3m0 5h5" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4m8-4v4M3 11h18" /></>,
  spark: <><path d="M10 3c.9 5 2 6.1 7 7-5 .9-6.1 2-7 7-.9-5-2-6.1-7-7 5-.9 6.1-2 7-7Zm8 11c.4 2.6 1.4 3.6 4 4-2.6.4-3.6 1.4-4 4-.4-2.6-1.4-3.6-4-4 2.6-.4 3.6-1.4 4-4Z" /></>,
  chat: <path d="M20 11.5a8 8 0 0 1-8.5 7.5 9 9 0 0 1-3-.5L4 20l1.4-4A7 7 0 0 1 3 11.5 8 8 0 0 1 11.5 4a8 8 0 0 1 8.5 7.5Z" />,
  help: <><path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" /></>,
  link: <><path d="M11 13a4 4 0 0 0 5.7.3l4-4a4 4 0 0 0-5.7-5.7l-2.3 2.3M13 11a4 4 0 0 0-5.7-.3l-4 4a4 4 0 0 0 5.7 5.7l2.3-2.3" /></>,
  shield: <><path d="M12 22s7-3 7-10V5l-7-3-7 3v7c0 7 7 10 7 10Z" /><path d="m9 12 2 2 4-4" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  tag: <><path d="M3 12 12 3h8l1 8-9 9z" /><circle cx="16.5" cy="7.5" r="1" /></>,
  heart: <path d="M12 20s-7.5-4.6-9-9.4C2 7.2 4.3 4.5 7.3 4.5c2 0 3.6 1.2 4.7 2.8 1.1-1.6 2.7-2.8 4.7-2.8 3 0 5.3 2.7 4.3 6.1C19.5 15.4 12 20 12 20Z" />,
  drop: <path d="M12 3s6 6.4 6 11a6 6 0 0 1-12 0c0-4.6 6-11 6-11Z" />,
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />,
  flame: <path d="M12 22a7 7 0 0 0 7-7c0-4-3-6-4-10-2 2-2.5 4-2.5 5.5C11 9 10 7.5 10 6c-3 2.5-5 5.5-5 9a7 7 0 0 0 7 7Z" />,
  gauge: <><path d="M4.5 18a9 9 0 1 1 15 0" /><path d="m12 13 4-5" /><circle cx="12" cy="13" r="1.3" /></>,
  bike: <><circle cx="5.5" cy="17" r="3.5" /><circle cx="18.5" cy="17" r="3.5" /><path d="M5.5 17 9 9h6l3.5 8M9 9 12 17h-1M14 5h3l-2 4" /></>,
  arm: <><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="1.5" /><path d="M12 6V3m0 18v-3M6 12H3m18 0h-3" /></>,
  dumbbell: <path d="M6 7v10M3 9.5v5M18 7v10M21 9.5v5M6 12h12" />,
  flow: <><rect x="2.5" y="4" width="6" height="5" rx="1" /><rect x="15.5" y="4" width="6" height="5" rx="1" /><rect x="9" y="15" width="6" height="5" rx="1" /><path d="M8.5 6.5h7M18.5 9v3H12v3M5.5 9v3H12" /></>,
  agent: <><rect x="4" y="7" width="16" height="12" rx="3" /><path d="M12 3v4M9 12h.01M15 12h.01M9.5 15.5h5" /></>,
  chain: <><rect x="2.5" y="8" width="7" height="8" rx="2" /><rect x="14.5" y="8" width="7" height="8" rx="2" /><path d="M9.5 12h5" /></>,
  stop: <><path d="M8.2 2.5h7.6l5.7 5.7v7.6l-5.7 5.7H8.2l-5.7-5.7V8.2Z" /><path d="M9 9h6v6H9z" /></>,
  file: <><path d="M14 3H6v18h12V7Z" /><path d="M14 3v4h4M9 12h6M9 16h6" /></>,
  download: <path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M4 19h16" />,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  play: <path d="M7 4.5v15l12-7.5Z" />,
  body: <><circle cx="12" cy="4.5" r="2" /><path d="M5 8.5h14M12 8.5v6m0 0-3 6.5m3-6.5 3 6.5" /></>,
  grip: <>
    <path d="M5.5 11V7a1.8 1.8 0 0 1 3.6 0V5.5a1.9 1.9 0 0 1 3.8 0v1a1.8 1.8 0 0 1 3.6 0v2a1.7 1.7 0 0 1 3.4 0v5.1c0 2.8-1 4.2-2.7 5.6v2H8v-2c-2-1.1-3-2.8-4-4.8L2.9 12a1.7 1.7 0 0 1 2.6-2l4 3.1" />
    <path d="M9.1 7v2.1m3.8-2.6v2.6m3.6-.6v1.4M9.5 13.1c1.5-1.5 3.2-1.8 5-1.5" />
  </>,
  chairRise: <>
    <circle cx="15.8" cy="4.2" r="2.1" />
    <path d="m13.4 7.7-3.6 5.5 6 1.4-.5 6.1h3.4M13.4 7.7l2 3.1 5.1-.6M2.7 10.4l1.2 6.5h6.3M4.2 17l-.7 4M9.5 17l.6 4" />
  </>,
  lungs: <>
    <path d="M12 2.5v7l-4 3.8m4-3.8 4 3.8" />
    <path d="M9.5 6.8C8.9 5.3 7.7 5.5 6.4 7c-2.1 2.5-3.7 6.7-4 10.4-.2 2.4.7 3.4 2.8 2.9l3.5-1.2c1.2-.4 1.7-1.3 1.7-3.2v-3.5m4.1-5.6c.6-1.5 1.8-1.3 3.1.2 2.1 2.5 3.7 6.7 4 10.4.2 2.4-.7 3.4-2.8 2.9l-3.5-1.2c-1.2-.4-1.7-1.3-1.7-3.2v-3.5" />
  </>,
  muscle: <>
    <path d="M4.4 19.4c-1.2-.9-1.6-2.4-1.3-4.1L5 5.5C5.3 4 6.1 3 7.4 3h2c.9 0 1.5.6 1.8 1.5l.5 1.8c.2.9-.4 1.7-1.4 1.7H8.6l-.4 4.8c1.6-1.2 3.6-1.1 5 .3 1.7-2.3 5.6-2.1 7.2.3 1.5 2.1 1.2 5-.8 6.7-3.4 2.2-11.9 1.8-15.2-.7Z" />
    <path d="M8.2 12.8 8 15m4.3.8c.9-.7 1.9-.9 3.1-.6" />
  </>,
  bodyFat: <>
    <rect x="3.3" y="2.7" width="17.4" height="18.6" rx="3.4" />
    <path d="M7.5 7.1a7.6 7.6 0 0 1 9 0l-1.8 2.6H9.3Z" />
    <path d="m14 12.9-4.1 5.3" /><circle cx="9.3" cy="13.7" r=".7" /><circle cx="14.7" cy="17.4" r=".7" />
  </>,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof shapes;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {shapes[name]}
    </svg>
  );
}
