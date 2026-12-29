import { Fragment } from 'react';
import { PageLoader } from './Skeletons';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

export default function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { state, restoring } = useAuth();

  if (restoring) {
    return <PageLoader />;
  }

  if (!state.sessionValid) {
    return <Navigate to="/" replace />;
  }

  // Signed in with Google but no game account linked (or it expired): linking happens in Settings.
  if (state.account && state.account.riot.state !== 'linked') {
    return <Navigate to="/settings" replace />;
  }

  return <Fragment key={state.account?.active_id ?? state.puuid}>{children}</Fragment>;
}
