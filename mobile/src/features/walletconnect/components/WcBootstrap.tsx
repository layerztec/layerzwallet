import { router } from 'expo-router';
import { useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { shouldSurfacePrompt } from '@/src/features/walletconnect/modules/wc-gate';
import { wcService } from '@/src/features/walletconnect/modules/wc-service';
import { AuthStateContext } from '@/src/hooks/AuthStateContext';
import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';

/**
 * Render-nothing bootstrap (mounted next to TunnelBootstrap in _layout):
 * - boots WalletKit only once initialization reaches READY (for encrypted wallets the master seed does not exist
 *   before the unlock screen: an earlier boot would fail resolveAccount and never retry) and only when a previous
 *   run had active sessions;
 * - surfaces service prompts as the approval modal route, but never over the biometric lock: a consent sheet must
 *   not be approvable by whoever holds a locked device. Deferred prompts expire on their own timers.
 */
export function WcBootstrap() {
  const { step } = useContext(InitializationContext);
  const { isAuthenticated } = useContext(AuthStateContext);
  const state = useSyncExternalStore(wcService.subscribe, wcService.snapshot, wcService.snapshot);
  const pushedFor = useRef<object | null>(null);

  useEffect(() => {
    if (step !== EStep.READY) return;
    void wcService.bootstrapIfHadSessions();
    // A start that failed (offline at launch) is tried again on each return to the app. Does nothing once it runs.
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void wcService.bootstrapIfHadSessions();
    });
    return () => subscription.remove();
  }, [step]);

  useEffect(() => {
    const prompt = state.prompt;
    if (!shouldSurfacePrompt(!!prompt, isAuthenticated, step) || !prompt) return;
    if (pushedFor.current === prompt) return;
    pushedFor.current = prompt;
    try {
      router.push('/WalletConnectApproveModal');
    } catch {
      // Navigator not ready for this route — reject rather than ghost it.
      prompt.resolve(false);
    }
  }, [state.prompt, isAuthenticated, step]);

  return null;
}
