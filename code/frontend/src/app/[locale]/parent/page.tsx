'use client';

import { useState, useEffect } from 'react';
import { parentService, ParentDashboardData } from '@/services/parent.service';
import { formatClassLabel } from '@/services/users.service';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Loader2,
  Calendar,
  Bell,
  Clock,
  TrendingUp,
  AlertTriangle,
  School,
  UserCheck,
  KeyRound,
  Copy,
  Check,
  CheckCircle2,
  Flame,
  BookOpen,
  Award,
  Target,
} from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';

export default function ParentDashboardPage() {
  const [data, setData] = useState<ParentDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedNotifId, setCopiedNotifId] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const t = useTranslations("ParentUI.Dashboard");

  useEffect(() => {
    let active = true;
    parentService
      .getDashboard()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((error) => {
        console.error('Failed to load dashboard', error);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCopyTempPassword = async (notifId: string, pwd: string) => {
    try {
      await navigator.clipboard.writeText(pwd);
      setCopiedNotifId(notifId);
      setTimeout(() => setCopiedNotifId(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleMarkNotificationRead = async (notifId: string) => {
    setMarkingId(notifId);
    try {
      await parentService.markNotificationRead(notifId);
      setData((prev) =>
        prev
          ? {
              ...prev,
              parentNotifications: (prev.parentNotifications || []).map((n) =>
                n.id === notifId ? { ...n, isRead: true } : n,
              ),
            }
          : prev,
      );
    } catch (error) {
      console.error('Failed to mark notification read', error);
    } finally {
      setMarkingId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center min-h-[50vh]">
        <Loader2 className="animate-spin w-10 h-10 text-indigo-500" />
      </div>
    );
  }

  if (!data?.students?.length) {
    return (
      <div className="text-center p-12 bg-white dark:bg-slate-900 rounded-3xl shadow-sm border border-slate-100 dark:border-slate-800 max-w-xl mx-auto space-y-4">
        <h2 className="text-xl font-bold text-slate-800 dark:text-white">{t("noLinkedAccount")}</h2>
        <p className="text-slate-500 dark:text-slate-400 text-sm leading-relaxed">
          Tài khoản Phụ huynh được Nhà trường liên kết tự động theo danh sách lớp học, hoặc Quý phụ huynh có thể nhập mã xác nhận 6 số từ tài khoản của con để liên kết ngay.
        </p>
        <Link
          href="/parent/link"
          className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
        >
          Liên kết tài khoản con bằng mã 6 số →
        </Link>
      </div>
    );
  }

  const unreadParentAlerts = (data.parentNotifications || []).filter(
    (n) => !n.isRead,
  );

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div>
        <h1 className="text-3xl font-bold text-slate-900 dark:text-white tracking-tight">{t("title")}</h1>
        <p className="text-slate-500 dark:text-slate-400 mt-1">{t("subtitle")}</p>
      </div>

      {/* Direct Parent Notifications (e.g. Temporary Password Issued for Linked Child) */}
      {unreadParentAlerts.length > 0 && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 rounded-3xl p-5 space-y-3 shadow-sm">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-bold text-sm">
            <KeyRound className="w-4 h-4 shrink-0" />
            Thông báo quan trọng từ Nhà trường & Giáo viên ({unreadParentAlerts.length})
          </div>
          <div className="space-y-3">
            {unreadParentAlerts.map((notif) => {
              const pwdMatch = notif.body.match(/Mật khẩu tạm:\s*([^\s.]+)/i);
              const extractedTempPwd = pwdMatch?.[1] || null;
              return (
                <div
                  key={notif.id}
                  className="bg-white dark:bg-slate-900 border border-amber-200/70 dark:border-amber-900/50 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-slate-900 dark:text-white text-sm">
                        {notif.title}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {new Date(notif.createdAt).toLocaleString('vi-VN')}
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                      {notif.body}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {extractedTempPwd && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyTempPassword(notif.id, extractedTempPwd)
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-colors"
                      >
                        {copiedNotifId === notif.id ? (
                          <>
                            <Check className="w-3.5 h-3.5" /> Đã sao chép ({extractedTempPwd})
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" /> Chép MK: {extractedTempPwd}
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={markingId === notif.id}
                      onClick={() => handleMarkNotificationRead(notif.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {extractedTempPwd ? 'Đã đưa cho con' : 'Đã đọc'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Tabs defaultValue={data.students[0].student.id} className="w-full">
        {data.students.length > 1 && (
          <TabsList className="mb-6 flex overflow-x-auto">
            {data.students.map(({ student }) => (
              <TabsTrigger key={student.id} value={student.id} className="min-w-[140px]">
                {student.fullName} ({formatClassLabel(student.className, student.grade)})
              </TabsTrigger>
            ))}
          </TabsList>
        )}

        {data.students.map(
          ({
            student,
            summary,
            subjectAnalytics,
            recentQuizzes,
            upcomingEvents,
            recentNotifications,
          }) => {
            const chartData = recentQuizzes
              .map((q) => ({
                name: q.quiz?.title || 'Bài tập',
                score: q.score,
                date: new Date(q.startedAt).toLocaleDateString('vi-VN'),
              }))
              .reverse();

            const studentXp =
              student.gamificationProfile?.xp ??
              student.gamificationProfile?.lifetimeXp ??
              0;
            const studentStreak =
              student.gamificationProfile?.currentStreak ?? 0;

            return (
              <TabsContent
                key={student.id}
                value={student.id}
                className="space-y-6 mt-0 focus-visible:outline-none focus-visible:ring-0"
              >
                {/* Student Header */}
                <div className="bg-indigo-600 dark:bg-indigo-900 rounded-3xl p-6 flex flex-col sm:flex-row sm:items-center gap-6 shadow-lg relative overflow-hidden">
                  <div className="absolute top-0 right-0 p-8 opacity-10">
                    <TrendingUp className="w-48 h-48" />
                  </div>
                  <div className="relative z-10 w-20 h-20 bg-white rounded-full flex items-center justify-center text-indigo-600 text-3xl font-bold border-4 border-indigo-400/30 shadow-inner shrink-0">
                    {(student.fullName || "H").charAt(0)}
                  </div>
                  <div className="relative z-10 text-white space-y-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="text-2xl font-bold">{student.fullName || "Học sinh"}</h2>
                      {student.studentCode && (
                        <span className="bg-white/20 px-2.5 py-0.5 rounded-md text-xs font-mono font-bold">
                          Mã HS: {student.studentCode}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2.5 text-indigo-100 text-sm font-medium">
                      {student.school?.name && (
                        <span className="bg-white/15 px-3 py-1 rounded-full flex items-center gap-1.5">
                          <School className="w-3.5 h-3.5" /> {student.school.name}
                        </span>
                      )}
                      <span className="bg-white/20 px-3 py-1 rounded-full">
                        {formatClassLabel(student.className, student.grade)}
                      </span>
                      {student.homeroomTeacher && (
                        <span className="bg-white/15 px-3 py-1 rounded-full flex items-center gap-1.5">
                          <UserCheck className="w-3.5 h-3.5" /> GVCN:{' '}
                          {student.homeroomTeacher.fullName}
                        </span>
                      )}
                      <span className="bg-white/20 px-3 py-1 rounded-full">
                        {t('level')} {student.gamificationProfile?.level || 1}
                      </span>
                      <span className="bg-white/20 px-3 py-1 rounded-full">
                        {studentXp} XP
                      </span>
                      <span className="bg-white/20 px-3 py-1 rounded-full flex items-center gap-1">
                        <Flame className="w-3.5 h-3.5 text-amber-300" /> Chuỗi{' '}
                        {studentStreak} ngày
                      </span>
                    </div>
                  </div>
                </div>

                {/* Real Academic Summary Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Tổng bài đã hoàn thành
                    </p>
                    <p className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
                      {summary?.totalAttempts ?? 0}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Điểm trung bình toàn kỳ
                    </p>
                    <p className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
                      {summary?.overallAverageScore != null
                        ? `${summary.overallAverageScore}/100`
                        : 'Chưa có'}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-emerald-100 dark:border-emerald-900/40 shadow-sm">
                    <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <Award className="w-3.5 h-3.5" /> Môn nắm vững (≥80)
                    </p>
                    <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-300 mt-1">
                      {summary?.strongCount ?? 0}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-rose-100 dark:border-rose-900/40 shadow-sm">
                    <p className="text-xs font-medium text-rose-700 dark:text-rose-400 flex items-center gap-1">
                      <Target className="w-3.5 h-3.5" /> Môn cần củng cố (&lt;60)
                    </p>
                    <p className="text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1">
                      {summary?.weakCount ?? 0}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  {/* Left Column: Chart + Real Subject Analytics */}
                  <div className="lg:col-span-2 space-y-6">
                    <Card className="rounded-3xl shadow-sm border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
                      <CardHeader>
                        <CardTitle className="text-lg flex items-center gap-2">
                          <TrendingUp className="w-5 h-5 text-indigo-500" />{' '}
                          {t('scoreChart')}
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        {chartData.length > 0 ? (
                          <div className="h-[300px] w-full mt-4">
                            <ResponsiveContainer width="100%" height="100%">
                              <BarChart
                                data={chartData}
                                margin={{
                                  top: 10,
                                  right: 10,
                                  left: -20,
                                  bottom: 0,
                                }}
                              >
                                <CartesianGrid
                                  strokeDasharray="3 3"
                                  vertical={false}
                                  stroke="#e2e8f0"
                                />
                                <XAxis
                                  dataKey="name"
                                  stroke="#64748b"
                                  fontSize={12}
                                  tickLine={false}
                                  axisLine={false}
                                />
                                <YAxis
                                  stroke="#64748b"
                                  fontSize={12}
                                  tickLine={false}
                                  axisLine={false}
                                />
                                <Tooltip
                                  contentStyle={{
                                    borderRadius: '12px',
                                    border: 'none',
                                    boxShadow:
                                      '0 10px 15px -3px rgb(0 0 0 / 0.1)',
                                  }}
                                  cursor={{ fill: '#f1f5f9' }}
                                />
                                <Bar
                                  dataKey="score"
                                  fill="#6366f1"
                                  radius={[6, 6, 0, 0]}
                                  maxBarSize={50}
                                />
                              </BarChart>
                            </ResponsiveContainer>
                          </div>
                        ) : (
                          <div className="h-[260px] flex items-center justify-center border-2 border-dashed border-slate-100 dark:border-slate-800 rounded-2xl">
                            <p className="text-slate-500 dark:text-slate-400 text-sm italic">
                              {t('noExams')}
                            </p>
                          </div>
                        )}
                      </CardContent>
                    </Card>

                    {/* Real Per-Subject Mastery Breakdown */}
                    <Card className="rounded-3xl shadow-sm border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
                      <CardHeader className="pb-3">
                        <CardTitle className="text-lg flex items-center gap-2">
                          <BookOpen className="w-5 h-5 text-indigo-500" />
                          Phân tích năng lực theo từng môn (Khối {student.grade})
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        {subjectAnalytics && subjectAnalytics.length > 0 ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            {subjectAnalytics.map((sub) => {
                              const statusMeta =
                                sub.masteryStatus === 'strong'
                                  ? {
                                      label: 'Nắm vững',
                                      badge:
                                        'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
                                      bar: 'bg-emerald-500',
                                    }
                                  : sub.masteryStatus === 'developing'
                                    ? {
                                        label: 'Đang tiến bộ',
                                        badge:
                                          'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
                                        bar: 'bg-amber-500',
                                      }
                                    : sub.masteryStatus === 'weak'
                                      ? {
                                          label: 'Cần củng cố',
                                          badge:
                                            'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300',
                                          bar: 'bg-rose-500',
                                        }
                                      : {
                                          label: 'Chưa đánh giá',
                                          badge:
                                            'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
                                          bar: 'bg-slate-300 dark:bg-slate-700',
                                        };

                              return (
                                <div
                                  key={sub.subjectId}
                                  className="p-4 rounded-2xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-2.5"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                      {sub.subjectName}
                                    </h4>
                                    <span
                                      className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0 ${statusMeta.badge}`}
                                    >
                                      {statusMeta.label}
                                    </span>
                                  </div>
                                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full transition-all duration-500 ${statusMeta.bar}`}
                                      style={{
                                        width: `${sub.averageScore ?? 0}%`,
                                      }}
                                    />
                                  </div>
                                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                                    <span>
                                      {sub.attemptsCount > 0
                                        ? `${sub.attemptsCount} lượt làm • Cao nhất: ${sub.bestScore}`
                                        : 'Con chưa làm bài kiểm tra môn này'}
                                    </span>
                                    <span className="font-bold text-slate-700 dark:text-slate-200">
                                      {sub.averageScore != null
                                        ? `${sub.averageScore}/100`
                                        : '--'}
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="text-sm text-slate-500 dark:text-slate-400 italic text-center py-6">
                            Chưa có dữ liệu môn học cho khối lớp hiện tại.
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  </div>

                  {/* Right Column: Schedule & Notifications */}
                <div className="space-y-6">
                  {/* Schedule */}
                  <Card className="rounded-3xl shadow-sm border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-lg flex items-center gap-2">
                        <Calendar className="w-5 h-5 text-indigo-500" /> {t("upcomingClasses")}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {upcomingEvents && upcomingEvents.length > 0 ? (
                        upcomingEvents.slice(0, 4).map((event) => (
                          <div key={event.id} className="flex gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                            <div className={`w-1 rounded-full shrink-0 ${event.color || 'bg-indigo-500'}`}></div>
                            <div className="flex-1 min-w-0">
                              <h4 className="font-semibold text-sm text-slate-900 dark:text-white truncate">{event.title}</h4>
                              <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 mt-1">
                                <Clock className="w-3 h-3" />
                                {new Date(event.startTime).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} -
                                {new Date(event.startTime).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' })}
                              </div>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="text-slate-500 dark:text-slate-400 text-sm italic py-4 text-center">{t("noUpcomingClasses")}</p>
                      )}
                    </CardContent>
                  </Card>

                  {/* Notifications */}
                  <Card className="rounded-3xl shadow-sm border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-lg flex items-center gap-2">
                        <Bell className="w-5 h-5 text-amber-500" /> {t("notifications")}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {recentNotifications && recentNotifications.length > 0 ? (
                        recentNotifications.map((notification) => (
                          <div key={notification.id} className="flex gap-3 items-start border-b border-slate-100 dark:border-slate-800 last:border-0 pb-3 last:pb-0">
                            <div className="mt-1 bg-amber-100 dark:bg-amber-900/30 p-1.5 rounded-full text-amber-600 dark:text-amber-400">
                              <AlertTriangle className="w-3.5 h-3.5" />
                            </div>
                            <div>
                              <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">{notification.title}</h4>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">{notification.body}</p>
                              <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-1">
                                {new Date(notification.createdAt).toLocaleDateString('vi-VN')}
                              </p>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="text-slate-500 dark:text-slate-400 text-sm italic py-4 text-center">{t("noNotifications")}</p>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </div>
            </TabsContent>
          );
        })}
      </Tabs>
    </div>
  );
}
