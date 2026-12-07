import React, { useEffect, useState } from 'react';
import { Logo } from './Logo';

interface SplashScreenProps {
  onComplete: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({ onComplete }) => {
  const [progress, setProgress] = useState(12);

  useEffect(() => {
    const t1 = setTimeout(() => setProgress(48), 350);
    const t2 = setTimeout(() => setProgress(86), 850);
    const t3 = setTimeout(() => setProgress(100), 1250);
    const t4 = setTimeout(() => onComplete(), 1500);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
      clearTimeout(t4);
    };
  }, [onComplete]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0C3A3E] text-white px-6 select-none">
      <div className="flex flex-col items-center max-w-xs w-full text-center">
        <div className="mb-6">
          <Logo size={84} />
        </div>

        <h1 className="font-display text-3xl font-bold tracking-tight text-white">
          Escala<span className="text-[#A9CED0]">Pro</span>
        </h1>
        <p className="mt-1.5 text-sm text-white/70 font-medium">
          Gestão Inteligente de Escalas Hospitalares
        </p>

        <div className="w-full h-1 bg-white/20 rounded-full overflow-hidden mt-8">
          <div
            className="h-full bg-white rounded-full"
            style={{ width: `${progress}%` }}
          />
        </div>

        <p className="mt-3 text-xs text-white/60 tabular-nums">
          Sincronizando banco local e protocolos hospitalares · {progress}%
        </p>
      </div>
    </div>
  );
};
