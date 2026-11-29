interface BrandLogoProps {
  className?: string;
}

export function BrandLogo({ className }: BrandLogoProps) {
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
