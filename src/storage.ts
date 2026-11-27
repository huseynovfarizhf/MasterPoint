import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { Session } from './api';

const sessionKey = 'ustatap.session.v1';

export async function readSession(): Promise<Session | null> {
  try {
    const value = Platform.OS === 'web'
      ? globalThis.sessionStorage?.getItem(sessionKey)
      : await SecureStore.getItemAsync(sessionKey);
    return value ? JSON.parse(value) as Session : null;
  } catch {
    return null;
  }
}

export async function writeSession(session: Session | null): Promise<void> {
  const value = session ? JSON.stringify(session) : null;
  if (Platform.OS === 'web') {
    if (value) globalThis.sessionStorage?.setItem(sessionKey, value);
    else globalThis.sessionStorage?.removeItem(sessionKey);
  } else if (value) {
    await SecureStore.setItemAsync(sessionKey, value);
  } else {
    await SecureStore.deleteItemAsync(sessionKey);
  }
}

export async function readPreference<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = await AsyncStorage.getItem('ustatap.' + key);
    return value ? JSON.parse(value) as T : fallback;
  } catch {
    return fallback;
  }
}

export async function writePreference(key: string, value: unknown): Promise<void> {
  await AsyncStorage.setItem('ustatap.' + key, JSON.stringify(value));
}
