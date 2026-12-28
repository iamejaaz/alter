const s = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export const Chevron = ({ field = false }: { field?: boolean }) => (
  <svg
    viewBox="0 0 12 12"
    aria-hidden="true"
    className={`chevron pointer-events-none absolute ${field ? "right-2" : "right-1.5"} top-1/2 -translate-y-1/2 h-2.5 w-2.5 text-[var(--txt-faint)]`}
  >
    <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconPaperclip = () => (
  <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" {...s}>
    <path d="M21.44 11.05l-9.19 9.19a5 5 0 0 1-7.07-7.07l9.19-9.19a3.5 3.5 0 0 1 4.95 4.95l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </svg>
);

export const IconMic = () => (
  <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" {...s}>
    <rect x="9" y="2" width="6" height="12" rx="3" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" />
    <line x1="8" y1="23" x2="16" y2="23" />
  </svg>
);

export const IconPick = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s} strokeWidth={1.8}>
    <path d="M20 10V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M12 12l3.2 8.5 1.8-3.5 3.5-1.8z" />
  </svg>
);
export const IconPhone = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s} strokeWidth={1.8}>
    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
    <path d="M11 18.5h2" />
  </svg>
);
export const IconComment = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s} strokeWidth={1.8}>
    <path d="M20 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3v3.5L11.5 17H20a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1z" />
  </svg>
);
export const IconFolder = () => (
  <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" {...s}>
    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
  </svg>
);

export const IconFolderOpen = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M2 18V5a2 2 0 0 1 2-2h5l2 3h8a2 2 0 0 1 2 2v1" />
    <path d="M2 18.5 5 11a2 2 0 0 1 2-1.3h14a1 1 0 0 1 1 1.4l-3 8a2 2 0 0 1-2 1.4H4a2 2 0 0 1-2-2Z" />
  </svg>
);

export const IconArrowUp = () => (
  <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" {...s}>
    <line x1="12" y1="19" x2="12" y2="5" />
    <path d="M5 12l7-7 7 7" />
  </svg>
);

export const IconPlus = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconSearch = () => (
  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" {...s}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

export const IconSparkles = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" />
    <path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2z" />
  </svg>
);

export const IconExternal = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s} strokeWidth={1.75}>
    <path d="M14 4h6v6m0-6-9 9m-3-7H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2" />
  </svg>
);

export const IconPuzzle = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M10 4a2 2 0 1 1 4 0v1h3a1 1 0 0 1 1 1v3h1a2 2 0 1 1 0 4h-1v3a1 1 0 0 1-1 1h-3v-1a2 2 0 1 0-4 0v1H6a1 1 0 0 1-1-1v-3H4a2 2 0 1 1 0-4h1V6a1 1 0 0 1 1-1h4V4z" />
  </svg>
);

export const IconBellOff = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M6 9a6 6 0 0 1 9.5-4.9M18 9c0 5 2 6 2 7H8M4 16c.5-.8 1.7-1.8 2-5M10 20a2 2 0 0 0 4 0M4 4l16 16" />
  </svg>
);

export const IconClock = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);

export const IconSettings = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);

export const IconChevronRight = () => (
  <svg viewBox="0 0 24 24" className="h-3 w-3 shrink-0" {...s}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);

export const IconPlug = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4" />
  </svg>
);

export const IconCommand = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3H9Z" />
  </svg>
);

export const IconBookmark = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M6 3h12v18l-6-4-6 4z" />
  </svg>
);

export const IconLifebuoy = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="3.5" />
    <path d="M5.6 5.6l3.9 3.9M14.5 14.5l3.9 3.9M18.4 5.6l-3.9 3.9M9.5 14.5l-3.9 3.9" />
  </svg>
);

export const IconBlocks = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <path d="M17.5 14v7M14 17.5h7" />
  </svg>
);

export const IconSidebar = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s} strokeWidth={1.8}>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M9 4v16" />
  </svg>
);

export const IconWork = () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" {...s} strokeWidth={1.5}>
    <rect x="2" y="3" width="16" height="14" rx="3" />
    <path d="M13 6v8" />
  </svg>
);

export const IconGlobe = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s} strokeWidth={1.8}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </svg>
);

export const IconEye = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" {...s} strokeWidth={1.8}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.75" />
  </svg>
);

export const IconClose = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="m6 6 12 12M18 6 6 18" />
  </svg>
);

export const IconReload = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="M20 10a8 8 0 1 0 0 5M20 4v6h-6" />
  </svg>
);

export const IconCheck = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" {...s}>
    <path d="m5 12 4 4L19 6" />
  </svg>
);

export const IconPencil = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" {...s}>
    <path d="m15 5 4 4M3 21l1-5L17 3a2.83 2.83 0 0 1 4 4L8 20Z" />
  </svg>
);

export const IconFork = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" {...s}>
    <circle cx="6" cy="5" r="2" /><circle cx="18" cy="5" r="2" /><circle cx="12" cy="19" r="2" />
    <path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 12v5" />
  </svg>
);
