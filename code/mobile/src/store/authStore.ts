import { Alert, Platform } from 'react-native';
import { create } from 'zustand';
import {
  API_ENDPOINTS,
  getApiBaseUrl,
  isLocalLoopbackApiUrl,
  resetApiBaseUrl,
  setApiBaseUrl,
} from '@/constants/api';
import {
  getStorageDiagnostic,
  secureDelete,
  secureGet,
  secureSet,
} from '@/lib/secure-storage';
import { clearAllCache } from '@/lib/ttl-cache';

const KEYS = {
  // Atomic session bundle (accessToken + refreshToken + compact user + mustChangePassword)
  // Cuts Android KeyStore calls from 12 down to 2 and eliminates partial-save states
  SESSION_BUNDLE: 'aitutor_session_v2',
  // Non-sensitive login form preferences (rememberMe + lastIdentifier + lastRole)
  LOGIN_PREFS: 'aitutor_login_prefs',
  API_URL_OVERRIDE: 'aitutor_api_url',
  // Legacy separate keys (kept only for seamless migration & cleanup)
  LEGACY_ACCESS_TOKEN: 'aitutor_access_token',
  LEGACY_REFRESH_TOKEN: 'aitutor_refresh_token',
  LEGACY_USER_DATA: 'aitutor_user_data',
  LEGACY_MUST_CHANGE_PWD: 'aitutor_must_change_pwd',
  LEGACY_REMEMBER_ME: 'aitutor_remember_me',
  LEGACY_LAST_IDENTIFIER: 'aitutor_last_identifier',
  LEGACY_LAST_ROLE: 'aitutor_last_role',
} as const;

// Expo SecureStore recommends keeping each value under 2048 UTF-8 bytes on iOS/Android.
const SECURE_STORE_SAFE_BYTES = 1800;

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function toCompactUser(user: MobileUser, minimal = false): MobileUser {
  if (minimal) {
    return {
      id: user.id,
      fullName: user.fullName ?? null,
      studentCode: user.studentCode ?? null,
      role: user.role,
      grade: user.grade ?? null,
      mustChangePassword: Boolean(user.mustChangePassword),
    };
  }

  const safeAvatar =
    user.avatarUrl &&
    !user.avatarUrl.startsWith('data:') &&
    user.avatarUrl.length <= 200
      ? user.avatarUrl
      : null;

  const primaryEnrollment = user.classEnrollments?.[0]?.class
    ? [
        {
          class: {
            id: user.classEnrollments[0].class.id,
            name: user.classEnrollments[0].class.name ?? null,
            grade: user.classEnrollments[0].class.grade ?? null,
          },
        },
      ]
    : undefined;

  return {
    id: user.id,
    email: user.email ?? null,
    fullName: user.fullName ?? null,
    phone: user.phone ?? null,
    studentCode: user.studentCode ?? null,
    role: user.role,
    grade: user.grade ?? null,
    avatarUrl: safeAvatar,
    mustChangePassword: Boolean(user.mustChangePassword),
    school: user.school
      ? { id: user.school.id, name: user.school.name ?? null }
      : null,
    ...(primaryEnrollment ? { classEnrollments: primaryEnrollment } : {}),
  };
}

interface StoredSessionBundle {
  t: string; // accessToken
  r: string | null; // refreshToken
  u: MobileUser; // compact user
  m: boolean; // mustChangePassword
}

interface StoredLoginPrefs {
  rem: boolean;
  id: string;
  rl: LoginRoleOption;
}

function serializeSessionBundle(
  accessToken: string,
  refreshToken: string | null,
  user: MobileUser,
  mustChangePassword: boolean,
): string {
  const fullBundle: StoredSessionBundle = {
    t: accessToken,
    r: refreshToken,
    u: toCompactUser(user, false),
    m: mustChangePassword,
  };
  const encoded = JSON.stringify(fullBundle);
  if (utf8ByteLength(encoded) <= SECURE_STORE_SAFE_BYTES) {
    return encoded;
  }

  const minimalBundle: StoredSessionBundle = {
    t: accessToken,
    r: refreshToken,
    u: toCompactUser(user, true),
    m: mustChangePassword,
  };
  return JSON.stringify(minimalBundle);
}

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64UrlToUtf8(input: string): string {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const bytes: number[] = [];

  for (let i = 0; i < padded.length; i += 4) {
    const c1 = BASE64_CHARS.indexOf(padded[i]);
    const c2 = BASE64_CHARS.indexOf(padded[i + 1]);
    const c3 = padded[i + 2] === '=' ? -1 : BASE64_CHARS.indexOf(padded[i + 2]);
    const c4 = padded[i + 3] === '=' ? -1 : BASE64_CHARS.indexOf(padded[i + 3]);
    if (c1 < 0 || c2 < 0) break;
    bytes.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) bytes.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 >= 0) bytes.push(((c3 & 3) << 6) | c4);
  }

  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

export interface MobileUser {
  id: string;
  email?: string | null;
  fullName?: string | null;
  phone?: string | null;
  studentCode?: string | null;
  role: string;
  grade?: number | null;
  avatarUrl?: string | null;
  mustChangePassword?: boolean;
  school?: { id?: string; name?: string | null; code?: string | null } | null;
  classEnrollments?: {
    class?: {
      id?: string;
      name?: string | null;
      grade?: number | null;
      homeroomTeacher?: { fullName?: string | null; email?: string | null } | null;
    } | null;
  }[];
  studentLinks?: {
    id: string;
    relationship?: string | null;
    parent?: {
      id: string;
      fullName?: string | null;
      phone?: string | null;
      email?: string | null;
    } | null;
  }[];
}

export type MobileRole = 'student' | 'teacher' | 'parent' | null;

function normalizeRole(role?: string | null): MobileRole {
  const lower = (role || '').toLowerCase();
  if (lower === 'student') return 'student';
  if (lower === 'teacher') return 'teacher';
  if (lower === 'parent') return 'parent';
  return null;
}

function isJwtExpired(token: string): boolean {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return true;
    const decoded = JSON.parse(decodeBase64UrlToUtf8(parts[1])) as { exp?: number };
    if (!decoded.exp) return false;
    return decoded.exp * 1000 <= Date.now() + 15_000;
  } catch {
    return false;
  }
}

export type LoginRoleOption = 'student' | 'teacher' | 'parent';

export interface SetSessionOptions {
  rememberMe?: boolean;
  identifier?: string;
}

async function clearPersistedSessionKeys(): Promise<void> {
  await secureDelete(KEYS.SESSION_BUNDLE);
  await secureDelete(KEYS.LEGACY_ACCESS_TOKEN);
  await secureDelete(KEYS.LEGACY_REFRESH_TOKEN);
  await secureDelete(KEYS.LEGACY_USER_DATA);
  await secureDelete(KEYS.LEGACY_MUST_CHANGE_PWD);
}

interface AuthState {
  token: string | null;
  refreshToken: string | null;
  user: MobileUser | null;
  role: MobileRole;
  mustChangePassword: boolean;
  rememberMe: boolean;
  lastIdentifier: string;
  lastRole: LoginRoleOption;
  sessionDiagnostic: string;
  isInitialized: boolean;
  hydrate: () => Promise<void>;
  setSession: (
    accessToken: string | null,
    user: MobileUser | null,
    refreshToken?: string | null,
    mustChangePassword?: boolean,
    options?: SetSessionOptions,
  ) => Promise<void>;
  updateTokens: (accessToken: string, refreshToken?: string | null) => Promise<void>;
  updateUser: (patch: Partial<MobileUser>) => Promise<void>;
  saveCustomApiUrl: (url: string) => Promise<void>;
  resetCustomApiUrl: () => Promise<void>;
  logout: (reason?: string) => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: null,
  refreshToken: null,
  user: null,
  role: null,
  mustChangePassword: false,
  rememberMe: true,
  lastIdentifier: '',
  lastRole: 'student',
  sessionDiagnostic: 'Đang khởi tạo...',
  isInitialized: false,

  hydrate: async () => {
    try {
      const savedApiUrl = await secureGet(KEYS.API_URL_OVERRIDE);
      if (savedApiUrl) {
        if (!__DEV__ && isLocalLoopbackApiUrl(savedApiUrl)) {
          await secureDelete(KEYS.API_URL_OVERRIDE);
          resetApiBaseUrl();
        } else {
          setApiBaseUrl(savedApiUrl);
        }
      }

      // 1. Read login preferences (atomic key with legacy fallback)
      let rememberMe = true;
      let storedIdentifier = '';
      let lastRole: LoginRoleOption = 'student';

      const prefsRaw = await secureGet(KEYS.LOGIN_PREFS);
      if (prefsRaw) {
        try {
          const prefs = JSON.parse(prefsRaw) as Partial<StoredLoginPrefs>;
          rememberMe = prefs.rem !== false;
          storedIdentifier = rememberMe && typeof prefs.id === 'string' ? prefs.id : '';
          lastRole = rememberMe ? (normalizeRole(prefs.rl) ?? 'student') : 'student';
        } catch {
          // Ignore malformed prefs
        }
      } else {
        const legacyRemember = await secureGet(KEYS.LEGACY_REMEMBER_ME);
        rememberMe = legacyRemember !== 'false';
        if (rememberMe) {
          storedIdentifier = (await secureGet(KEYS.LEGACY_LAST_IDENTIFIER)) ?? '';
          const legacyRoleRaw = await secureGet(KEYS.LEGACY_LAST_ROLE);
          lastRole = normalizeRole(legacyRoleRaw) ?? 'student';
        }
      }

      if (!rememberMe) {
        await clearPersistedSessionKeys();
        set({
          token: null,
          refreshToken: null,
          user: null,
          role: null,
          mustChangePassword: false,
          rememberMe: false,
          lastIdentifier: '',
          lastRole: 'student',
          sessionDiagnostic: 'Không tự đăng nhập (đã tắt Ghi nhớ đăng nhập)',
          isInitialized: true,
        });
        return;
      }

      // 2. Read active session from single atomic bundle (or migrate legacy keys)
      let storedToken: string | null = null;
      let storedRefresh: string | null = null;
      let parsedUser: MobileUser | null = null;
      let storedMustChange = false;
      let migratedFromLegacy = false;

      const bundleRaw = await secureGet(KEYS.SESSION_BUNDLE);
      if (bundleRaw) {
        try {
          const bundle = JSON.parse(bundleRaw) as Partial<StoredSessionBundle>;
          if (typeof bundle.t === 'string' && bundle.u && typeof bundle.u === 'object') {
            storedToken = bundle.t;
            storedRefresh = typeof bundle.r === 'string' ? bundle.r : null;
            parsedUser = bundle.u;
            storedMustChange = Boolean(bundle.m);
          }
        } catch {
          await secureDelete(KEYS.SESSION_BUNDLE);
        }
      }

      if (!storedToken || !parsedUser) {
        const legacyToken = await secureGet(KEYS.LEGACY_ACCESS_TOKEN);
        const legacyUserRaw = await secureGet(KEYS.LEGACY_USER_DATA);
        if (legacyToken && legacyUserRaw) {
          try {
            parsedUser = JSON.parse(legacyUserRaw) as MobileUser;
            storedToken = legacyToken;
            storedRefresh = await secureGet(KEYS.LEGACY_REFRESH_TOKEN);
            storedMustChange = (await secureGet(KEYS.LEGACY_MUST_CHANGE_PWD)) === 'true';
            migratedFromLegacy = true;
          } catch {
            parsedUser = null;
            storedToken = null;
          }
        }
      }

      if (!storedToken || !parsedUser) {
        set({
          token: null,
          refreshToken: null,
          user: null,
          role: null,
          mustChangePassword: false,
          rememberMe,
          lastIdentifier: storedIdentifier,
          lastRole,
          sessionDiagnostic: `Chưa có phiên lưu (${getStorageDiagnostic()})`,
          isInitialized: true,
        });
        return;
      }

      const role = normalizeRole(parsedUser.role);
      if (!role) {
        await get().logout('Phiên lỗi: thiếu vai trò người dùng');
        set({
          rememberMe,
          lastIdentifier: storedIdentifier,
          lastRole,
          isInitialized: true,
        });
        return;
      }

      let activeToken = storedToken;
      let activeRefresh = storedRefresh;

      // Refresh expired access token automatically using stored refresh token
      if (isJwtExpired(storedToken)) {
        if (storedRefresh) {
          try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 15_000);
            let res: Response;
            try {
              res = await fetch(`${getApiBaseUrl()}${API_ENDPOINTS.AUTH.REFRESH}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ refreshToken: storedRefresh }),
                signal: controller.signal,
              });
            } finally {
              clearTimeout(timeout);
            }

            if (res.ok) {
              const refreshed = (await res.json()) as {
                accessToken?: string;
                refreshToken?: string;
              };
              if (refreshed.accessToken) {
                activeToken = refreshed.accessToken;
                activeRefresh = refreshed.refreshToken ?? storedRefresh;
                const nextMustChange =
                  storedMustChange || Boolean(parsedUser.mustChangePassword);
                await secureSet(
                  KEYS.SESSION_BUNDLE,
                  serializeSessionBundle(
                    activeToken,
                    activeRefresh,
                    parsedUser,
                    nextMustChange,
                  ),
                );
              } else {
                await get().logout('Gia hạn phiên lỗi: máy chủ không trả token');
                set({
                  rememberMe,
                  lastIdentifier: storedIdentifier,
                  lastRole: role,
                  isInitialized: true,
                });
                return;
              }
            } else if (res.status === 401 || res.status === 403) {
              // Only wipe session on explicit auth rejection, NOT on transient 5xx/Render cold-start
              await get().logout(
                'Phiên hết hạn hoặc tài khoản vừa đăng nhập ở thiết bị/Web khác',
              );
              set({
                rememberMe,
                lastIdentifier: storedIdentifier,
                lastRole: role,
                isInitialized: true,
              });
              return;
            }
          } catch {
            // Keep existing session offline or while server wakes up; next API call will refresh
          }
        } else {
          await get().logout('Phiên hết hạn (thiếu refresh token)');
          set({
            rememberMe,
            lastIdentifier: storedIdentifier,
            lastRole: role,
            isInitialized: true,
          });
          return;
        }
      } else if (migratedFromLegacy) {
        // Seamlessly migrate legacy multi-key session into the atomic bundle
        const nextMustChange =
          storedMustChange || Boolean(parsedUser.mustChangePassword);
        await secureSet(
          KEYS.SESSION_BUNDLE,
          serializeSessionBundle(activeToken, activeRefresh, parsedUser, nextMustChange),
        );
      }

      set({
        token: activeToken,
        refreshToken: activeRefresh,
        user: parsedUser,
        role,
        mustChangePassword:
          storedMustChange || Boolean(parsedUser.mustChangePassword),
        rememberMe,
        lastIdentifier:
          storedIdentifier ||
          parsedUser.studentCode ||
          parsedUser.phone ||
          parsedUser.email ||
          '',
        lastRole: role,
        sessionDiagnostic: `Khôi phục phiên OK (${getStorageDiagnostic()})`,
        isInitialized: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 60) : getStorageDiagnostic();
      set({
        token: null,
        refreshToken: null,
        user: null,
        role: null,
        mustChangePassword: false,
        sessionDiagnostic: `Lỗi khôi phục (${msg})`,
        isInitialized: true,
      });
    }
  },

  setSession: async (
    accessToken,
    user,
    refreshToken = null,
    mustChangePassword = false,
    options,
  ) => {
    if (!accessToken || !user) {
      await get().logout('Dữ liệu phiên đăng nhập không đầy đủ');
      return;
    }

    const role = normalizeRole(user.role);
    const shouldRemember = options?.rememberMe ?? get().rememberMe;
    const resolvedIdentifier = (
      options?.identifier ||
      user.studentCode ||
      user.phone ||
      user.email ||
      get().lastIdentifier ||
      ''
    ).trim();
    const nextLastRole: LoginRoleOption = role ?? get().lastRole;

    clearAllCache();

    const prefsPayload: StoredLoginPrefs = {
      rem: shouldRemember,
      id: shouldRemember ? resolvedIdentifier : '',
      rl: shouldRemember ? nextLastRole : 'student',
    };
    await secureSet(KEYS.LOGIN_PREFS, JSON.stringify(prefsPayload));

    let persistedOk = true;
    if (shouldRemember) {
      // Single atomic SecureStore write with UTF-8 size cap + read-back verification
      const serialized = serializeSessionBundle(
        accessToken,
        refreshToken,
        user,
        mustChangePassword,
      );
      persistedOk = await secureSet(KEYS.SESSION_BUNDLE, serialized);
    } else {
      await clearPersistedSessionKeys();
    }

    const diag = shouldRemember
      ? persistedOk
        ? `Đã lưu phiên (${getStorageDiagnostic()})`
        : `Không lưu được SecureStore (${getStorageDiagnostic()})`
      : 'Phiên tạm (không lưu)';

    set({
      token: accessToken,
      refreshToken,
      user,
      role,
      mustChangePassword,
      rememberMe: shouldRemember,
      lastIdentifier: shouldRemember ? resolvedIdentifier : '',
      lastRole: shouldRemember ? nextLastRole : 'student',
      sessionDiagnostic: diag,
      isInitialized: true,
    });

    if (shouldRemember && !persistedOk && Platform.OS !== 'web') {
      Alert.alert(
        'Thiết bị chặn lưu phiên bảo mật',
        `Android KeyStore không lưu được phiên đăng nhập (${getStorageDiagnostic()}). Bạn vẫn dùng được ngay lúc này nhưng khi tắt app sẽ phải đăng nhập lại.\n\nGợi ý trên Xiaomi/HyperOS: Vào Cài đặt → Ứng dụng → AI Tutor → Tiết kiệm pin → chọn "Không hạn chế", và đảm bảo máy đã bật khóa màn hình.`,
      );
    }
  },

  updateTokens: async (accessToken, refreshToken) => {
    const state = get();
    const nextRefresh = refreshToken ?? state.refreshToken;
    set({
      token: accessToken,
      refreshToken: nextRefresh,
    });
    if (state.rememberMe && state.user) {
      const ok = await secureSet(
        KEYS.SESSION_BUNDLE,
        serializeSessionBundle(
          accessToken,
          nextRefresh,
          state.user,
          state.mustChangePassword,
        ),
      );
      if (ok) {
        set({ sessionDiagnostic: `Đã gia hạn & lưu phiên (${getStorageDiagnostic()})` });
      }
    }
  },

  updateUser: async (patch) => {
    const state = get();
    if (!state.user) return;
    const nextUser = { ...state.user, ...patch };
    set({ user: nextUser });
    if (state.rememberMe && state.token) {
      await secureSet(
        KEYS.SESSION_BUNDLE,
        serializeSessionBundle(
          state.token,
          state.refreshToken,
          nextUser,
          state.mustChangePassword,
        ),
      );
    }
  },

  saveCustomApiUrl: async (url) => {
    const cleaned = url.trim().replace(/\/+$/, '');
    if (cleaned) {
      setApiBaseUrl(cleaned);
      await secureSet(KEYS.API_URL_OVERRIDE, cleaned);
    }
  },

  resetCustomApiUrl: async () => {
    resetApiBaseUrl();
    await secureDelete(KEYS.API_URL_OVERRIDE);
  },

  logout: async (reason) => {
    clearAllCache();
    const currentToken = get().token;
    if (currentToken) {
      try {
        await fetch(`${getApiBaseUrl()}${API_ENDPOINTS.AUTH.LOGOUT}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentToken}` },
        });
      } catch {
        // Ignore network errors during logout cleanup
      }
    }

    await clearPersistedSessionKeys();

    set({
      token: null,
      refreshToken: null,
      user: null,
      role: null,
      mustChangePassword: false,
      sessionDiagnostic: reason || 'Đã đăng xuất thủ công',
    });
  },
}));
