import { describe, expect, test } from 'vitest';

import { EStep } from '@shared/hooks/InitializationContext';
import { getRouteForStep, isSeedReadableStep } from '../../utils/navigationUtils';

describe('getRouteForStep', () => {
  test('sends a device without a wallet to onboarding', () => {
    expect(getRouteForStep(EStep.INTRO)).toBe('/onboarding/intro');
  });

  test('sends a wallet with an unreadable seed to its own screen, not to onboarding', () => {
    expect(getRouteForStep(EStep.WALLET_UNREADABLE)).toBe('/onboarding/wallet-unreadable');
  });

  test('keeps the routes of the other steps', () => {
    expect(getRouteForStep(EStep.PASSWORD)).toBe('/onboarding/create-password');
    expect(getRouteForStep(EStep.UNLOCK_PASSWORD)).toBe('/UnlockPassword');
    expect(getRouteForStep(EStep.TOS)).toBe('/onboarding/tos');
    expect(getRouteForStep(EStep.READY)).toBe('/(tabs)/home');
  });
});

describe('isSeedReadableStep', () => {
  test('is false while the wallet is unreadable', () => {
    expect(isSeedReadableStep(EStep.WALLET_UNREADABLE)).toBe(false);
  });

  test('is false for onboarding, which would write a new seed', () => {
    expect(isSeedReadableStep(EStep.INTRO)).toBe(false);
  });

  test('is true for the steps of a wallet that was read', () => {
    expect(isSeedReadableStep(EStep.TOS)).toBe(true);
    expect(isSeedReadableStep(EStep.UNLOCK_PASSWORD)).toBe(true);
    expect(isSeedReadableStep(EStep.READY)).toBe(true);
  });
});
