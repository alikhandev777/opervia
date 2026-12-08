import { logoSource } from './workspace-branding.ts';

interface BrandLogoProps {
  className?: string;
  logoPng?: string | null;
  name?: string;
  darkBackground?: boolean;
}

export function BrandLogo({ className, darkBackground = false, logoPng, name }: BrandLogoProps) {
  if (logoPng) {
    return (
      <span className={className}>
        <img
          alt={name ?? 'Organization logo'}
          className="h-14 w-full rounded-md bg-white object-contain p-1.5"
          src={logoSource(logoPng)}
        />
      </span>
    );
  }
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
