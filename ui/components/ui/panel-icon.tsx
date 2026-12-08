/**
 * The requested panel glyph, in one place so every nav item and hover slot
 * draws the identical mark: a window frame with a "publish/forward" arrow.
 */
export function PanelIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      className={className}
    >
      <g fill="none" stroke="currentColor" strokeLinecap="square" strokeLinejoin="miter" strokeWidth="1.5">
        <rect width="18" height="18" x="3" y="3" />
        <path d="M9 3v18m5-12l3 3l-3 3" />
      </g>
    </svg>
  );
}
