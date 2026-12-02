interface BrandLogoProps {
  className?: string;
  darkBackground?: boolean;
}

export function BrandLogo({ className, darkBackground = false }: BrandLogoProps) {
  if (darkBackground) {
    return (
      <span className={className}>
        <img alt="Opervia" className="block h-auto w-full" src="/brand/opervia-dark.png" />
      </span>
    );
  }

  return (
    <span className={className}>
      <img
        alt="Opervia"
        className="block h-auto w-full dark:hidden"
        src="/brand/opervia-light.png"
      />
      <img
        alt="Opervia"
        className="hidden h-auto w-full dark:block"
        src="/brand/opervia-dark.png"
      />
    </span>
  );
}
