import { lazy, Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { closePresentation, usePresentedDocName } from '@/gitquire-presentation/presentation-route';

const PresentationView = lazy(() =>
  import('./PresentationView').then((module) => ({ default: module.PresentationView })),
);

export function PresentationHost() {
  const docName = usePresentedDocName();
  if (docName === null) return null;
  return (
    <ErrorBoundary
      key={docName}
      fallbackRender={() => null}
      onError={(error) => {
        console.error('[PresentationHost] presentation failed', error);
        closePresentation();
      }}
    >
      <Suspense fallback={null}>
        <PresentationView docName={docName} />
      </Suspense>
    </ErrorBoundary>
  );
}
