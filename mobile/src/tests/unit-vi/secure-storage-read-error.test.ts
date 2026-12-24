import { beforeEach, describe, expect, test, vi } from 'vitest';
import { STORAGE_KEY_MNEMONIC } from '@shared/types/IStorage';
import { SecureStorage, getSecureStorageReadError } from '../../class/secure-storage';

const getItemAsync = vi.hoisted(() => vi.fn());

vi.mock('expo-secure-store', () => ({ getItemAsync, setItemAsync: vi.fn(), deleteItemAsync: vi.fn(), WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1 }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null } }));

describe('getSecureStorageReadError', () => {
  beforeEach(() => {
    getItemAsync.mockReset();
  });

  test('gives the error of a failed read', async () => {
    const error = new Error('Could not decrypt the value');
    getItemAsync.mockRejectedValue(error);

    expect(await SecureStorage.getItem(STORAGE_KEY_MNEMONIC)).toBe('');
    expect(getSecureStorageReadError(STORAGE_KEY_MNEMONIC)).toBe(error);
  });

  test('gives nothing once the key is read again without an error', async () => {
    getItemAsync.mockRejectedValueOnce(new Error('Could not decrypt the value'));
    await SecureStorage.getItem(STORAGE_KEY_MNEMONIC);
    getItemAsync.mockResolvedValue('seed');

    expect(await SecureStorage.getItem(STORAGE_KEY_MNEMONIC)).toBe('seed');
    expect(getSecureStorageReadError(STORAGE_KEY_MNEMONIC)).toBeUndefined();
  });
});
