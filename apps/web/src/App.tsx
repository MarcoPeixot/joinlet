import { LazyMotion, MotionConfig } from 'motion/react';
import { AppShell } from './app/AppShell';
import { CrashScreen } from './app/CrashScreen';
import { NewVersionNotice } from './app/NewVersionNotice';
import { ChunkBoundary } from './ui/ChunkBoundary';
import { TooltipLayer } from './ui/Tooltip';
import { useUi } from './ui/uiStore';
import { AnalyticsConsent } from './analytics/AnalyticsConsent';

const loadFeatures = () => import('./ui/motionFeatures').then((mod) => mod.default);

export function App() {
  const reduce = useUi((s) => s.reduceMotion);
  return (
    // Under "reduce motion" (the OS's, or Configurações' own) the app keeps its fades but nothing slides or scales.
    <MotionConfig reducedMotion={reduce ? 'always' : 'user'}>
      <LazyMotion features={loadFeatures} strict>
        <ChunkBoundary instead={(error) => <CrashScreen error={error} />}>
          <AppShell />
          {/* One above the other in the corner: both may be there at once, and each waits for an answer.
              Not `fixed`, which is a layer of its own: an open window stays over the notice. */}
          <div className="absolute right-3 bottom-3 flex max-w-[calc(100%-1.5rem)] flex-col items-start gap-2 sm:items-end *:static!">
            <AnalyticsConsent />
            <NewVersionNotice />
          </div>
          <TooltipLayer />
        </ChunkBoundary>
      </LazyMotion>
    </MotionConfig>
  );
}
