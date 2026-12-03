import { QueryErrorResetBoundary } from '@tanstack/react-query';
import type { ReactNode } from 'react';

export function ResetBoundary({ children }: { children: (reset: () => void) => ReactNode }) {
  return <QueryErrorResetBoundary>{({ reset }) => <>{children(reset)}</>}</QueryErrorResetBoundary>;
}
