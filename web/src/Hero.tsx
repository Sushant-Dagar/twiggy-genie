import type { ReactNode } from 'react';
import Aurora from './reactbits/Aurora';
import GradientText from './reactbits/GradientText';
import SpotlightCard from './reactbits/SpotlightCard';
import { useDark } from './theme';

export const BRAND = ['#ff7a3d', '#ff3d77', '#ffb020', '#ff7a3d'];

/** The sign-in and group-order pages: a moving backdrop behind one card. */
export function Hero({ title, subtitle, children }: { title: string; subtitle: ReactNode; children: ReactNode }) {
  const dark = useDark();
  return (
    <div className="hero">
      <Aurora className="hero-bg" colorStops={BRAND.slice(0, 3)} lightMode={!dark} height={0.55} speed={0.6} mouseInteraction={false} />
      <div className="auth">
        <SpotlightCard className="card" theme={dark ? 'dark' : 'light'} spotlightColor="#ff7a3d" intensity={0.25}>
          <h1><span aria-hidden="true">🧞 </span><GradientText colors={BRAND}>{title}</GradientText></h1>
          <p className="muted subtitle">{subtitle}</p>
          {children}
        </SpotlightCard>
      </div>
    </div>
  );
}
