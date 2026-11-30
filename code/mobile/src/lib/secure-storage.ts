import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

// In-memory fallback ONLY for web preview (never AsyncStorage per BR-AUTH-002)
const webMemoryFallback = new Map<string, string>();

// Explicit SecureStoreOptions populate every @Field of Expo SDK 57 @OptimizedRecord
// and isolate our keys under dedicated Android KeyStore aliases so a corrupted legacy
// `key_v1` entry never permanently breaks persistence on Xiaomi/HyperOS devices.
const PRIMARY_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'aitutor_auth_v2',
  requireAuthentication: false,
  authenticationPrompt: ' ',
};

const FALLBACK_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'aitutor_auth_v3',
  requireAuthentication: false,
  authenticationPrompt: ' ',
};

const LEGACY_OPTIONS: SecureStore.SecureStoreOptions = {};

const ALIAS_SLOTS: { tag: string; options: SecureStore.SecureStoreOptions }[] = [
  { tag: 'v2', options: PRIMARY_OPTIONS },
  { tag: 'v3', options: FALLBACK_OPTIONS },
  { tag: 'v1', options: LEGACY_OPTIONS },
];

// Single global FIFO queue across authStore + themeStore so Android KeyStore
// never sees concurrent AES-GCM cipher/alias creation calls on startup or login.
let secureStoreQueue: Promise<unknown> = Promise.resolve();
let lastStorageDiagnostic = 'init';

export function getStorageDiagnostic(): string {
  return lastStorageDiagnostic;
}

function formatErr(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message.replace(/\s+/g, ' ').trim().slice(0, 90);
  }
  return String(err).replace(/\s+/g, ' ').trim().slice(0, 90);
}

function enqueueSecureOp<T>(op: () => Promise<T>): Promise<T> {
  const next = secureStoreQueue.then(op, op);
  secureStoreQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function tryGetWithOptions(
  key: string,
  options: SecureStore.SecureStoreOptions,
): Promise<{ value: string | null; error?: string }> {
  let asyncErr: string | undefined;
  try {
    const val = await SecureStore.getItemAsync(key, options);
    if (val !== null) return { value: val };
  } catch (err) {
    asyncErr = formatErr(err);
  }

  let syncErr: string | undefined;
  try {
    if (typeof SecureStore.getItem === 'function') {
      const syncVal = SecureStore.getItem(key, options);
      if (syncVal !== null) return { value: syncVal };
    }
  } catch (err) {
    syncErr = formatErr(err);
  }

  const combinedErr = asyncErr || syncErr;
  if (combinedErr) {
    // Self-heal corrupted KeyStore entry (e.g. HyperOS/MIUI BadPadding/invalidated key)
    try {
      await SecureStore.deleteItemAsync(key, options);
    } catch {
      // Ignore cleanup failures
    }
    return { value: null, error: combinedErr };
  }

  return { value: null };
}

async function trySetAndVerify(
  key: string,
  value: string,
  options: SecureStore.SecureStoreOptions,
  tag: string,
): Promise<{ ok: boolean; error?: string }> {
  let asyncErr: string | undefined;
  try {
    await SecureStore.setItemAsync(key, value, options);
    const verified = await SecureStore.getItemAsync(key, options);
    if (verified === value) {
      lastStorageDiagnostic = `OK:${tag}-async`;
      return { ok: true };
    }
    asyncErr = 'readback-null';
  } catch (err) {
    asyncErr = formatErr(err);
  }

  // Fallback to synchronous native SecureStore bridge
  try {
    if (typeof SecureStore.setItem === 'function') {
      SecureStore.setItem(key, value, options);
      const verifiedSync =
        typeof SecureStore.getItem === 'function'
          ? SecureStore.getItem(key, options)
          : await SecureStore.getItemAsync(key, options);
      if (verifiedSync === value) {
        lastStorageDiagnostic = `OK:${tag}-sync`;
        return { ok: true };
      }
      return { ok: false, error: asyncErr || 'sync-readback-null' };
    }
  } catch (err) {
    return { ok: false, error: `${asyncErr || 'async-err'} | sync:${formatErr(err)}` };
  }

  return { ok: false, error: asyncErr || 'write-failed' };
}

export async function secureGet(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    return webMemoryFallback.get(key) ?? null;
  }
  return enqueueSecureOp(async () => {
    let firstErr: string | undefined;
    for (const slot of ALIAS_SLOTS) {
      const res = await tryGetWithOptions(key, slot.options);
      if (res.value !== null) {
        lastStorageDiagnostic = `OK:${slot.tag}-read`;
        return res.value;
      }
      if (res.error && !firstErr) {
        firstErr = `${slot.tag}:${res.error}`;
      }
    }

    if (firstErr) {
      lastStorageDiagnostic = `READ_ERR:${firstErr}`;
    } else if (lastStorageDiagnostic === 'init') {
      lastStorageDiagnostic = 'EMPTY';
    }
    return null;
  });
}

export async function secureSet(key: string, value: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    webMemoryFallback.set(key, value);
    lastStorageDiagnostic = 'OK:web-mem';
    return true;
  }
  return enqueueSecureOp(async () => {
    let firstErr: string | undefined;
    for (const slot of ALIAS_SLOTS) {
      const result = await trySetAndVerify(key, value, slot.options, slot.tag);
      if (result.ok) {
        // Remove stale copies from higher-priority aliases that failed so reads stay consistent
        for (const other of ALIAS_SLOTS) {
          if (other.tag === slot.tag) break;
          try {
            await SecureStore.deleteItemAsync(key, other.options);
          } catch {
            // Ignore cleanup errors
          }
        }
        return true;
      }
      if (result.error && !firstErr) {
        firstErr = `${slot.tag}:${result.error}`;
      }
    }

    lastStorageDiagnostic = `WRITE_ERR:${firstErr || 'unknown'}`;
    return false;
  });
}

export async function secureDelete(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    webMemoryFallback.delete(key);
    return;
  }
  await enqueueSecureOp(async () => {
    for (const slot of ALIAS_SLOTS) {
      try {
        await SecureStore.deleteItemAsync(key, slot.options);
      } catch {
        // Ignore cleanup errors for absent aliases
      }
    }
  });
}
