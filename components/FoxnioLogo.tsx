import { useId } from "react";

// Geometric Foxnio fox-emblem mark inside a dark graphite rounded tile with warm coral-amber gradient.
export default function FoxnioLogo({
  size = 24,
  label = "FOXNIO logo",
}: {
  size?: number;
  label?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const gradId = `foxnio-g-${uid}`;
  const bgId = `foxnio-bg-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={label}
      style={{ display: "block", flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1f1f24" />
          <stop offset="100%" stopColor="#141417" />
        </linearGradient>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f59e0b" />
          <stop offset="50%" stopColor="#f2845c" />
          <stop offset="100%" stopColor="#ea580c" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${bgId})`} stroke="rgba(255,255,255,0.12)" strokeWidth="1.5" />
      <path
        d="M15 15.5L25.5 23.8C27.6 23.1 29.8 22.8 32 22.8C34.2 22.8 36.4 23.1 38.5 23.8L49 15.5L51.2 31.8C51.4 43.2 43 50.5 32 50.5C21 50.5 12.6 43.2 12.8 31.8L15 15.5Z"
        fill={`url(#${gradId})`}
        fillOpacity="0.16"
        stroke={`url(#${gradId})`}
        strokeWidth="3.2"
        strokeLinejoin="round"
      />
      <circle cx="25.2" cy="34.5" r="2.9" fill={`url(#${gradId})`} />
      <circle cx="38.8" cy="34.5" r="2.9" fill={`url(#${gradId})`} />
    </svg>
  );
}
