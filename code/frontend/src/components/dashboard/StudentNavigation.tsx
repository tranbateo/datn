"use client";
import { notify } from "@/lib/toast";

import { APP_ROUTES } from '@/constants/routes';
import { usePathname } from "next/navigation";
import { Link, useRouter } from "@/i18n/routing";
import { Home, Bot, Calendar, BookOpen, BarChart2, Bell, LogOut, Edit3, MessageSquareWarning, X, CheckCircle2 } from "lucide-react";
import { useState, useEffect } from "react";
import { ThemeToggle } from "../ThemeToggle";
import { logout } from "@/app/[locale]/(auth)/actions";
import { useTranslations } from "next-intl";
import { fetchApi } from "@/lib/api-client";
import {
  formatClassLabel,
  getFallbackAvatar,
  usersService,
  getCachedProfileSync,
  clearProfileCache,
} from "@/services/users.service";

const PROFILE_CACHE_KEY = "eduai_student_profile_cache";
const PROFILE_TTL_MS = 120_000;

export function StudentNavigation() {
  const pathname = usePathname();
  const router = useRouter();
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState<"idle" | "submitting" | "success">("idle");
  const [feedbackCategory, setFeedbackCategory] = useState("ai");
  const [feedbackContent, setFeedbackContent] = useState("");
  const t = useTranslations("User.Navigation");
  const tNotif = useTranslations("User.Notifications");
  const tFeedback = useTranslations("Admin.FeedbackModal");
  const [hasUnread, setHasUnread] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [userProfile, setUserProfile] = useState<any | null>(() => getCachedProfileSync());
  const [profileLoading, setProfileLoading] = useState<boolean>(() => !getCachedProfileSync());

  const refreshNotifications = async () => {
    try {
      const notificationsData = await fetchApi('/notifications').catch(() => []);
      const notifList = Array.isArray(notificationsData) ? notificationsData : [];
      setNotifications(notifList);
      setHasUnread(notifList.some((n: any) => !n.isRead));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const fetchUserData = async () => {
      try {
        const cached = sessionStorage.getItem(PROFILE_CACHE_KEY);
        let profileLoadedFromCache = false;
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed?.profile && Date.now() - (parsed.ts || 0) < PROFILE_TTL_MS) {
            setUserProfile(parsed.profile);
            setProfileLoading(false);
            profileLoadedFromCache = true;
          }
        }

        const [profileData, notificationsData] = await Promise.all([
          profileLoadedFromCache
            ? Promise.resolve(null)
            : usersService.getProfile().catch(() => null),
          fetchApi('/notifications').catch(() => []),
        ]);

        if (profileData) {
          setUserProfile(profileData);
          sessionStorage.setItem(
            PROFILE_CACHE_KEY,
            JSON.stringify({ profile: profileData, ts: Date.now() }),
          );
        }
        setProfileLoading(false);

        const notifList = Array.isArray(notificationsData) ? notificationsData : [];
        setNotifications(notifList);
        setHasUnread(notifList.some((n: any) => !n.isRead));
      } catch (error) {
        console.error("Failed to fetch user data", error);
        setProfileLoading(false);
      }
    };
    fetchUserData();
    const handleProfileUpdated = (evt: Event) => {
      const updated = (evt as CustomEvent).detail;
      if (updated && typeof updated === "object") {
        setUserProfile((prev: any) => {
          const merged = prev ? { ...prev, ...updated } : updated;
          try {
            sessionStorage.setItem(
              PROFILE_CACHE_KEY,
              JSON.stringify({ profile: merged, ts: Date.now() }),
            );
          } catch {
            // ignore
          }
          return merged;
        });
      } else {
        void usersService.getProfile().then((fresh) => setUserProfile(fresh)).catch(() => {});
      }
    };
    window.addEventListener("eduai:profile-updated", handleProfileUpdated);
    const timer = setInterval(() => {
      void refreshNotifications();
    }, 30_000);
    return () => {
      window.removeEventListener("eduai:profile-updated", handleProfileUpdated);
      clearInterval(timer);
    };
  }, []);

  const handleMarkAllRead = async () => {
    try {
      await fetchApi('/notifications/read-all', { method: 'PATCH' });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setHasUnread(false);
    } catch {
      // ignore
    }
  };

  const handleMarkSingleRead = async (notifId: string) => {
    setNotifications((prev) => {
      const next = prev.map((n) => (n.id === notifId ? { ...n, isRead: true } : n));
      setHasUnread(next.some((n: any) => !n.isRead));
      return next;
    });
    try {
      await fetchApi(`/notifications/${notifId}/read`, { method: 'PATCH' });
    } catch {
      // ignore
    }
  };

  const handleSubmitFeedback = async () => {
    if (!feedbackContent.trim()) return;
    setFeedbackStatus("submitting");
    try {
      await fetchApi('/users/feedback', {
        method: 'POST',
        body: JSON.stringify({
          category: feedbackCategory,
          content: feedbackContent.trim(),
        }),
      });
      setFeedbackContent("");
      setFeedbackStatus("success");
    } catch (error: any) {
      notify(error?.message || "Không thể gửi phản hồi");
      setFeedbackStatus("idle");
    }
  };

  const isActive = (path: string) => {
    if (path === "/dashboard") {
      return pathname.endsWith("/dashboard");
    }
    return pathname.includes(path);
  };

  const navItems = [
    { name: t("home"), href: "/dashboard", icon: Home },
    { name: t("aiTutor"), href: "/dashboard/ai-tutor", icon: Bot },
    { name: "Bài giảng", href: "/dashboard/courses", icon: BookOpen },
    { name: t("schedule"), href: "/dashboard/schedule", icon: Calendar },
    { name: t("practice"), href: "/dashboard/practice", icon: Edit3 },
    { name: t("progress"), href: "/dashboard/progress", icon: BarChart2 },
  ];

  const activeClassName = userProfile?.classEnrollments?.[0]?.class?.name;

  return (
    <>
      {/* --- MOBILE TOP HEADER --- */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-50 bg-white/90 dark:bg-gray-900/90 backdrop-blur-md border-b border-gray-100 dark:border-gray-800 h-16 px-4 flex items-center justify-between">
        
        {/* Left: Avatar & Greeting */}
        <div className="flex items-center gap-3 relative">
          <button 
            onClick={() => setShowProfileMenu(!showProfileMenu)}
            className="w-10 h-10 rounded-full overflow-hidden border-2 border-gray-200 dark:border-gray-700 hover:border-blue-500 transition-colors shrink-0 relative"
          >
            <img
              src={userProfile?.avatarUrl || getFallbackAvatar(userProfile?.fullName)}
              alt="Avatar"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = getFallbackAvatar(userProfile?.fullName);
              }}
              className="w-full h-full object-cover bg-gray-100"
            />
            <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 border-2 border-white dark:border-gray-900 rounded-full"></div>
          </button>

          <div className="flex flex-col">
            {profileLoading && !userProfile ? (
              <div className="space-y-1.5">
                <div className="h-3.5 w-24 bg-gray-200 dark:bg-gray-700 rounded animate-pulse" />
                <div className="h-2.5 w-16 bg-gray-100 dark:bg-gray-800 rounded animate-pulse" />
              </div>
            ) : (
              <>
                <span className="font-bold text-blue-600 dark:text-blue-500 text-sm truncate max-w-[120px]">{userProfile?.fullName || 'Học sinh'}</span>
                <span className="text-[10px] text-gray-500 dark:text-gray-400 font-medium">
                  {activeClassName || userProfile?.grade ? formatClassLabel(activeClassName, userProfile?.grade) : t("greetingMobile")}
                </span>
              </>
            )}
          </div>

          {/* Profile Dropdown */}
          {showProfileMenu && (
            <div className="absolute top-12 left-0 w-48 bg-white dark:bg-gray-800 rounded-2xl shadow-xl border border-gray-100 dark:border-gray-700 overflow-hidden py-2 animate-in fade-in zoom-in-95 duration-200">
              <Link 
                href={APP_ROUTES.SETTINGS} 
                onClick={() => setShowProfileMenu(false)}
                className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                <Edit3 className="w-4 h-4" />
                {t("editProfile")}
              </Link>
              <form action={logout}>
                <button
                  type="submit"
                  onClick={() => { clearProfileCache(); sessionStorage.clear(); }}
                  className="w-full flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors text-left"
                >
                  <LogOut className="w-4 h-4" />
                  {t("logout")}
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Right: Notifications & ThemeToggle */}
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <button 
            onClick={() => {
              const next = !showNotifications;
              setShowNotifications(next);
              if (next) void refreshNotifications();
            }}
            className="relative w-8 h-8 flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition-colors"
          >
            <Bell className="w-5 h-5" />
            {hasUnread && <span className="absolute top-1.5 right-2 w-1.5 h-1.5 bg-red-500 rounded-full"></span>}
          </button>
          
          {/* Notifications Dropdown (Mobile) */}
          {showNotifications && (
            <div className="absolute top-14 right-4 w-80 bg-white dark:bg-gray-800 rounded-2xl shadow-xl border border-gray-100 dark:border-gray-700 overflow-hidden py-2 animate-in fade-in zoom-in-95 duration-200">
              <div className="px-4 py-2 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center">
                <span className="font-bold text-gray-900 dark:text-white">{tNotif("title")}</span>
                {notifications.length > 0 && (
                  <button onClick={handleMarkAllRead} className="text-xs text-blue-600 dark:text-blue-400 hover:underline">
                    {tNotif("markAllRead")}
                  </button>
                )}
              </div>
              <div className="max-h-64 overflow-y-auto">
                {notifications.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-gray-500">Chưa có thông báo mới.</div>
                ) : (
                  notifications.slice(0, 6).map((n: any) => (
                    <div
                      key={n.id}
                      onClick={() => {
                        if (!n.isRead) void handleMarkSingleRead(n.id);
                        setShowNotifications(false);
                        const text = `${n.title || ""} ${n.body || n.message || ""}`.toLowerCase();
                        if (/bài tập|kiểm tra|luyện tập|quiz|điểm/.test(text)) {
                          router.push(APP_ROUTES.PRACTICE);
                        } else if (/lịch|sự kiện|nhắc nhở: sắp đến giờ/.test(text)) {
                          router.push(APP_ROUTES.SCHEDULE);
                        } else if (/thăng cấp|xp|chuỗi|huy hiệu/.test(text)) {
                          router.push(APP_ROUTES.PROGRESS);
                        }
                      }}
                      className={`px-4 py-3 border-b border-gray-100 dark:border-gray-700 cursor-pointer transition-colors ${
                        n.isRead
                          ? "hover:bg-gray-50 dark:hover:bg-gray-700/50"
                          : "bg-blue-50/50 dark:bg-blue-950/25 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-medium text-gray-900 dark:text-white">{n.title}</p>
                        {!n.isRead && <span className="w-2 h-2 rounded-full bg-blue-600 shrink-0 mt-1.5" />}
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{n.body || n.message}</p>
                      <p className="text-[10px] text-blue-500 mt-1">
                        {n.createdAt ? new Date(n.createdAt).toLocaleString("vi-VN") : ""}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* --- DESKTOP / TABLET SIDEBAR --- */}
      <aside className="hidden md:flex flex-col w-64 h-screen fixed left-0 top-0 z-50 bg-white dark:bg-card-bg border-r border-gray-100 dark:border-card-border overflow-y-auto">
        <Link href={APP_ROUTES.HOME} className="p-6 flex items-center gap-3 hover:opacity-80 transition-opacity">
          <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center text-white">
            <Bot className="w-6 h-6" />
          </div>
          <div>
            <h1 className="font-bold text-gray-900 dark:text-white text-lg leading-tight">AI Tutor</h1>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {userProfile?.school?.name || t("slogan")}
            </p>
          </div>
        </Link>

        <nav className="flex-1 px-4 space-y-2 mt-4">
          {navItems.map((item) => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.name}
                href={item.href}
                className={`flex items-center gap-3 px-4 py-3 rounded-xl font-medium transition-colors ${
                  active
                    ? "bg-blue-600 text-white shadow-md shadow-blue-500/20"
                    : "text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800"
                }`}
              >
                <item.icon className="w-5 h-5" />
                {item.name}
              </Link>
            );
          })}
        </nav>

        {/* User Profile Snippet in Sidebar */}
        <div className="p-4 mt-auto border-t border-gray-100 dark:border-gray-800">
          {userProfile?.mustChangePassword && (
            <Link
              href={APP_ROUTES.SETTINGS}
              className="mb-2 block px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-100 transition-colors"
            >
              Mật khẩu khởi tạo: Nhấn để đổi mật khẩu bảo mật (FR-AUTH-002)
            </Link>
          )}
          <Link href={APP_ROUTES.SETTINGS} className="flex items-center gap-3 p-3 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer transition-colors border border-transparent dark:border-gray-800">
            <div className="w-10 h-10 rounded-full shrink-0 relative overflow-hidden">
              <img
                src={userProfile?.avatarUrl || getFallbackAvatar(userProfile?.fullName)}
                alt="Avatar"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = getFallbackAvatar(userProfile?.fullName);
                }}
                className="w-full h-full bg-gray-100 object-cover"
              />
            </div>
            <div className="flex-1 min-w-0">
              {profileLoading && !userProfile ? (
                <div className="space-y-1.5">
                  <div className="h-3.5 w-24 bg-gray-200 dark:bg-gray-700 rounded animate-pulse" />
                  <div className="h-3 w-20 bg-gray-100 dark:bg-gray-800 rounded animate-pulse" />
                </div>
              ) : (
                <>
                  <p className="text-sm font-bold text-gray-900 dark:text-white truncate">{userProfile?.fullName || 'Học sinh'}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                    {userProfile?.studentCode ? `${userProfile.studentCode} • ` : ""}
                    {activeClassName || userProfile?.grade ? formatClassLabel(activeClassName, userProfile?.grade) : t("role")}
                  </p>
                </>
              )}
            </div>
          </Link>
          <form action={logout} className="mt-2">
            <button
              type="submit"
              onClick={() => { clearProfileCache(); sessionStorage.clear(); }}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-gray-600 dark:text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20 dark:hover:text-red-400 rounded-xl transition-colors"
            >
              <LogOut className="w-4 h-4" />
              {t("logout")}
            </button>
          </form>
        </div>
      </aside>

      {/* --- DESKTOP TOP RIGHT TOOLBAR --- */}
      <div className="hidden md:flex fixed top-4 right-6 z-50 items-center gap-2 bg-white/80 dark:bg-gray-900/80 backdrop-blur-md px-3 py-2 rounded-full shadow-sm border border-gray-100 dark:border-gray-800">
        
        <ThemeToggle />
        <button 
          onClick={() => setShowFeedbackModal(true)}
          className="relative w-8 h-8 flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition-colors tooltip"
          title={tFeedback("buttonText")}
        >
          <MessageSquareWarning className="w-5 h-5" />
        </button>
        <div className="relative">
          <button 
            onClick={() => {
              const next = !showNotifications;
              setShowNotifications(next);
              if (next) void refreshNotifications();
            }}
            className="relative w-8 h-8 flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition-colors"
          >
            <Bell className="w-5 h-5" />
            {hasUnread && <span className="absolute top-1.5 right-2 w-1.5 h-1.5 bg-red-500 rounded-full"></span>}
          </button>
          
          {/* Notifications Dropdown (Desktop) */}
          {showNotifications && (
            <div className="absolute top-12 right-0 w-80 bg-white dark:bg-gray-800 rounded-2xl shadow-xl border border-gray-100 dark:border-gray-700 overflow-hidden py-2 animate-in fade-in slide-in-from-top-2 duration-200 z-[100]">
              <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center bg-gray-50/50 dark:bg-gray-800/50">
                <span className="font-bold text-gray-900 dark:text-white">{tNotif("title")}</span>
                {notifications.length > 0 && (
                  <button onClick={handleMarkAllRead} className="text-xs text-blue-600 dark:text-blue-400 hover:underline">
                    {tNotif("markAllRead")}
                  </button>
                )}
              </div>
              <div className="max-h-80 overflow-y-auto">
                {notifications.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-gray-500">Chưa có thông báo mới.</div>
                ) : (
                  notifications.slice(0, 8).map((n: any) => (
                    <div
                      key={n.id}
                      onClick={() => {
                        if (!n.isRead) void handleMarkSingleRead(n.id);
                        setShowNotifications(false);
                        const text = `${n.title || ""} ${n.body || n.message || ""}`.toLowerCase();
                        if (/bài tập|kiểm tra|luyện tập|quiz|điểm/.test(text)) {
                          router.push(APP_ROUTES.PRACTICE);
                        } else if (/lịch|sự kiện|nhắc nhở: sắp đến giờ/.test(text)) {
                          router.push(APP_ROUTES.SCHEDULE);
                        } else if (/thăng cấp|xp|chuỗi|huy hiệu/.test(text)) {
                          router.push(APP_ROUTES.PROGRESS);
                        }
                      }}
                      className={`px-4 py-3 border-b border-gray-100 dark:border-gray-700 cursor-pointer transition-colors ${
                        n.isRead
                          ? "hover:bg-gray-50 dark:hover:bg-gray-700/50"
                          : "bg-blue-50/50 dark:bg-blue-950/25 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-bold text-gray-900 dark:text-white">{n.title}</p>
                        {!n.isRead && <span className="w-2 h-2 rounded-full bg-blue-600 shrink-0 mt-1.5" />}
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{n.body || n.message}</p>
                      <p className="text-[10px] font-medium text-blue-500 mt-1.5 uppercase tracking-wider">
                        {n.createdAt ? new Date(n.createdAt).toLocaleString("vi-VN") : ""}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* --- MOBILE BOTTOM NAVIGATION --- */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-white dark:bg-card-bg border-t border-gray-100 dark:border-card-border pb-safe">
        <div className="flex justify-around items-center h-16 px-2">
          {navItems.map((item) => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.name}
                href={item.href}
                className={`flex flex-col items-center justify-center w-16 h-full gap-1 transition-colors ${
                  active ? "text-blue-600 dark:text-blue-400" : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                }`}
              >
                <div className={`p-1.5 rounded-full ${active ? "bg-blue-50 dark:bg-blue-900/30" : ""}`}>
                  <item.icon className={`w-5 h-5 ${active ? "fill-blue-600/20" : ""}`} />
                </div>
                <span className="text-[10px] font-medium leading-none">{item.name}</span>
              </Link>
            );
          })}
        </div>
      </nav>

      {/* --- FEEDBACK MODAL --- */}
      {showFeedbackModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-gray-900/50 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center bg-gray-50/50 dark:bg-gray-800/50">
              <div>
                <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                  <MessageSquareWarning className="w-5 h-5 text-amber-500" />
                  {tFeedback("title")}
                </h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{tFeedback("subtitle")}</p>
              </div>
              <button 
                onClick={() => { setShowFeedbackModal(false); setFeedbackStatus("idle"); }}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6">
              {feedbackStatus === "success" ? (
                <div className="text-center py-6">
                  <div className="w-16 h-16 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 rounded-full flex items-center justify-center mx-auto mb-4">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                  <h4 className="text-lg font-bold text-gray-900 dark:text-white mb-2">{tFeedback("successTitle")}</h4>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{tFeedback("successMessage")}</p>
                  <button 
                    onClick={() => { setShowFeedbackModal(false); setFeedbackStatus("idle"); }}
                    className="mt-6 w-full py-2.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 font-semibold rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
                  >
                    Đóng
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">{tFeedback("categoryLabel")}</label>
                    <select
                      value={feedbackCategory}
                      onChange={(e) => setFeedbackCategory(e.target.value)}
                      className="w-full px-4 py-2.5 bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-white outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                    >
                      <option value="ai">{tFeedback("catAI")}</option>
                      <option value="content">{tFeedback("catContent")}</option>
                      <option value="system">{tFeedback("catSystem")}</option>
                      <option value="other">{tFeedback("catOther")}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">{tFeedback("contentLabel")}</label>
                    <textarea 
                      rows={4}
                      value={feedbackContent}
                      onChange={(e) => setFeedbackContent(e.target.value)}
                      placeholder={tFeedback("contentPlaceholder")}
                      className="w-full px-4 py-3 bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-white outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 resize-none"
                    ></textarea>
                  </div>
                </div>
              )}
            </div>

            {feedbackStatus !== "success" && (
              <div className="px-6 py-4 border-t border-gray-100 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/50 flex justify-end gap-3">
                <button 
                  onClick={() => setShowFeedbackModal(false)}
                  className="px-4 py-2 text-sm font-semibold text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
                >
                  {tFeedback("cancel")}
                </button>
                <button 
                  onClick={handleSubmitFeedback}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50"
                  disabled={feedbackStatus === "submitting" || !feedbackContent.trim()}
                >
                  {feedbackStatus === "submitting" ? (
                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
                  ) : null}
                  {tFeedback("submit")}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
