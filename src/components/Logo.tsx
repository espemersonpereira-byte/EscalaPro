import React from 'react';

interface LogoProps {
  size?: number;
  className?: string;
}

export const Logo: React.FC<LogoProps> = ({ size = 40, className = '' }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${className}`}
      aria-label="Logotipo EscalaPro"
    >
      <rect width="512" height="512" rx="116" fill="#1e3a8a" />
      <rect
        x="20"
        y="20"
        width="472"
        height="472"
        rx="98"
        fill="#2563eb"
      />
      <rect
        x="36"
        y="36"
        width="440"
        height="440"
        rx="84"
        stroke="#93c5fd"
        strokeWidth="8"
        strokeOpacity="0.35"
      />
      {/* Cruz Hospitalar SaaS */}
      <path
        d="M212 104H300C311.046 104 320 112.954 320 124V192H388C399.046 192 408 200.954 408 212V300C408 311.046 399.046 320 388 320H320V388C320 399.046 311.046 408 300 408H212C200.954 408 192 399.046 192 388V320H124C112.954 320 104 311.046 104 300V212C104 200.954 112.954 192 124 192H192V124C192 112.954 200.954 104 212 104Z"
        fill="#1d4ed8"
      />
      {/* Indicadores de Grade de Escala */}
      <rect x="218" y="128" width="32" height="32" rx="7" fill="#eff6ff" fillOpacity="0.3" />
      <rect x="262" y="128" width="32" height="32" rx="7" fill="#ffffff" />
      <rect x="128" y="218" width="32" height="32" rx="7" fill="#ffffff" />
      <rect x="128" y="262" width="32" height="32" rx="7" fill="#eff6ff" fillOpacity="0.3" />
      <rect x="352" y="218" width="32" height="32" rx="7" fill="#eff6ff" fillOpacity="0.3" />
      <rect x="352" y="262" width="32" height="32" rx="7" fill="#ffffff" />
      <rect x="218" y="352" width="32" height="32" rx="7" fill="#ffffff" />
      <rect x="262" y="352" width="32" height="32" rx="7" fill="#eff6ff" fillOpacity="0.3" />
      {/* Pulso Clínico */}
      <path
        d="M140 256H202L224 208L256 304L284 232L302 256H372"
        stroke="#ffffff"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
