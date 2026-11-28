interface BrandLogoProps {
  className?: string;
  markOnly?: boolean;
}

export function BrandLogo({ className, markOnly = false }: BrandLogoProps) {
  return (
    <svg
      aria-label={markOnly ? 'Retail management logo' : 'ERP logo'}
      className={className}
      role="img"
      viewBox={markOnly ? '0 0 188 52' : '0 0 128 40'}
      xmlns="http://www.w3.org/2000/svg"
    >
      {markOnly ? (
        <>
          <path
            d="M9 43V17L29 7l20 10v26M17 43V25h24v18M18 20h4m10 0h4m-18 8h4m10 0h4"
            fill="none"
            stroke="var(--primary)"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="3"
          />
          <path
            d="M76 10h18a6 6 0 0 1 6 6v27H82a6 6 0 0 0-6 6V10Zm0 0v33a6 6 0 0 1 6-6h18m-18-19h12m-12 8h12"
            fill="none"
            stroke="var(--primary)"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="3"
          />
          <path
            d="M139 43V28h10v15m7 0V19h10v24m7 0V11h10v32m-39-22 11-10 10 5 15-14"
            fill="none"
            stroke="var(--primary)"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="3"
          />
          <path
            d="M53 26h16m50 0h16"
            fill="none"
            stroke="var(--primary)"
            strokeLinecap="round"
            strokeWidth="3"
          />
          <circle cx="61" cy="26" r="3" fill="var(--primary)" />
          <circle cx="127" cy="26" r="3" fill="var(--primary)" />
        </>
      ) : (
        <>
          <rect x="1" y="1" width="38" height="38" rx="11" fill="var(--primary)" />
          <rect x="9" y="9" width="9" height="9" rx="2" fill="var(--primary-foreground)" />
          <rect x="21" y="9" width="10" height="4" rx="2" fill="var(--primary-foreground)" />
          <rect x="21" y="16" width="10" height="4" rx="2" fill="var(--primary-foreground)" />
          <rect
            x="9"
            y="21"
            width="9"
            height="10"
            rx="2"
            fill="var(--primary-foreground)"
            opacity="0.75"
          />
          <rect x="21" y="23" width="10" height="8" rx="2" fill="var(--primary-foreground)" />
          <text
            x="49"
            y="27"
            fill="currentColor"
            fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
            fontSize="22"
            fontWeight="700"
            letterSpacing="-0.6"
          >
            ERP
          </text>
        </>
      )}
    </svg>
  );
}
