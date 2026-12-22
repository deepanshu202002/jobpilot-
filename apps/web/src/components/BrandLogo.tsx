export function BrandMark({ size = 24, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect width="32" height="32" rx="9" fill="rgb(var(--color-accent))" />
      <path
        d="M8.5 16.5L23.2 9.2C23.9 8.85 24.65 9.55 24.3 10.25L17.1 24.5C16.75 25.2 15.7 25.1 15.5 24.35L14.1 18.9L8.65 17.5C7.9 17.3 7.8 16.85 8.5 16.5Z"
        fill="white"
      />
      <path d="M14.1 18.9L20.5 12.6" stroke="rgb(var(--color-accent))" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function BrandLogo({
  collapsed = false,
  size = 24,
  className = '',
}: {
  collapsed?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <BrandMark size={size} />
      {!collapsed && (
        <span className="text-base font-bold tracking-tight text-fg">
          job<span className="text-accent">pilot</span>
        </span>
      )}
    </span>
  );
}
