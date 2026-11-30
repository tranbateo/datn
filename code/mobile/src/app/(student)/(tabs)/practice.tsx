import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  curriculumApi,
  quizApi,
  usersApi,
  type Quiz,
  type QuizAttemptHistoryItem,
  type Subject,
  type SubjectChapter,
} from '@/services/mobile.services';
import { useAuthStore } from '@/store/authStore';
import { getCached, invalidateCache, isCacheFresh, setCached } from '@/lib/ttl-cache';
import {
  ADAPTIVE_CONTENT_STYLE,
  Badge,
  Card,
  EmptyView,
  ErrorView,
  KeyboardSafeView,
  PrimaryButton,
  SkeletonDashboard,
  usePalette,
} from '@/components/ui/mobile-ui';

const QUESTION_COUNTS = [30, 35, 40, 45, 50];

interface PracticeSubjectSnapshot {
  quizzes: Quiz[];
  history: QuizAttemptHistoryItem[];
  chapters: SubjectChapter[];
}

export default function StudentPracticeScreen() {
  const p = usePalette();
  const router = useRouter();
  const params = useLocalSearchParams<{ subjectId?: string }>();
  const { user, updateUser } = useAuthStore();

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const paramSubjectId = params.subjectId || '';
  const [pickedSubject, setPickedSubject] = useState<{
    param: string;
    id: string;
  } | null>(null);

  const pickedSubjectId =
    pickedSubject && pickedSubject.param === paramSubjectId
      ? pickedSubject.id
      : paramSubjectId || null;

  const selectedSubject =
    pickedSubjectId && subjects.some((s) => s.id === pickedSubjectId)
      ? pickedSubjectId
      : params.subjectId && subjects.some((s) => s.id === params.subjectId)
        ? params.subjectId
        : subjects[0]?.id ?? null;

  const [activeTab, setActiveTab] = useState<'exams' | 'history'>('exams');
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [history, setHistory] = useState<QuizAttemptHistoryItem[]>([]);
  const [chapters, setChapters] = useState<SubjectChapter[]>([]);

  // Per-subject selected chapter IDs (empty = all chapters of the subject)
  const [chapterSelectionMap, setChapterSelectionMap] = useState<
    Record<string, string[]>
  >({});
  const [showChapterPicker, setShowChapterPicker] = useState(false);

  const [questionCount, setQuestionCount] = useState(30);
  const [generating, setGenerating] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadingList, setLoadingList] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedChapterIds = selectedSubject
    ? chapterSelectionMap[selectedSubject] || []
    : [];

  const setSelectedChaptersForCurrent = (nextIds: string[]) => {
    if (!selectedSubject) return;
    setChapterSelectionMap((prev) => ({
      ...prev,
      [selectedSubject]: nextIds,
    }));
  };

  const toggleChapter = (chapterId: string) => {
    const exists = selectedChapterIds.includes(chapterId);
    setSelectedChaptersForCurrent(
      exists
        ? selectedChapterIds.filter((id) => id !== chapterId)
        : [...selectedChapterIds, chapterId],
    );
  };

  const selectBySemester = (semester: 0 | 1 | 2) => {
    const ids = chapters
      .filter((ch) => ch.semester === semester)
      .map((ch) => ch.id);
    if (ids.length === 0) return;
    setSelectedChaptersForCurrent(ids);
  };

  const loadSubjects = useCallback(async () => {
    try {
      const profile = user?.grade ? user : await usersApi.getProfile();
      if (profile && !user?.grade) {
        void updateUser(profile);
      }
      const subs = profile?.grade
        ? await curriculumApi.getSubjectsByGrade(profile.grade)
        : [];
      setSubjects(Array.isArray(subs) ? subs : []);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể tải danh sách môn học.');
    } finally {
      setLoading(false);
    }
  }, [user, updateUser]);

  useEffect(() => {
    const run = async () => {
      await loadSubjects();
    };
    void run();
  }, [loadSubjects]);

  const loadSubjectData = useCallback(async (subId: string, force = false) => {
    const cacheKey = `student:practice:${subId}`;
    if (!force && isCacheFresh(cacheKey)) {
      const snap = getCached<PracticeSubjectSnapshot>(cacheKey);
      if (snap) {
        setQuizzes(snap.quizzes);
        setHistory(snap.history);
        setChapters(snap.chapters || []);
        setLoadingList(false);
        setRefreshing(false);
        return;
      }
    }
    try {
      const [qRes, hRes, cRes] = await Promise.all([
        quizApi.getBySubject(subId).catch(() => []),
        quizApi.getHistory(subId).catch(() => []),
        quizApi.getChaptersBySubject(subId).catch(() => []),
      ]);
      const safeQ = Array.isArray(qRes) ? qRes : [];
      const safeH = Array.isArray(hRes) ? hRes : [];
      const safeC = Array.isArray(cRes) ? cRes : [];
      setQuizzes(safeQ);
      setHistory(safeH);
      setChapters(safeC);
      setCached<PracticeSubjectSnapshot>(cacheKey, {
        quizzes: safeQ,
        history: safeH,
        chapters: safeC,
      });
    } finally {
      setLoadingList(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!selectedSubject) return;
      void loadSubjectData(selectedSubject, false);
    }, [selectedSubject, loadSubjectData]),
  );

  const handleGenerateRandom = async () => {
    if (!selectedSubject) return;
    setGenerating(true);
    try {
      const validIds = selectedChapterIds.filter((id) =>
        chapters.some((c) => c.id === id),
      );
      const created = await quizApi.generateRandom({
        subjectId: selectedSubject,
        numQuestions: questionCount,
        lessonIds: validIds.length > 0 ? validIds : undefined,
      });
      invalidateCache('student:practice:');
      router.push({
        pathname: '/(student)/quiz/[quizId]',
        params: { quizId: created.id },
      });
    } catch (err: unknown) {
      Alert.alert(
        'Không thể tạo đề',
        err instanceof Error ? err.message : 'Vui lòng thử lại sau.',
      );
    } finally {
      setGenerating(false);
    }
  };

  if (loading) return <SkeletonDashboard label="Đang tải kho đề kiểm tra..." />;
  if (error) {
    return (
      <ErrorView
        message={error}
        onRetry={() => {
          setLoading(true);
          void loadSubjects();
        }}
      />
    );
  }

  const activeSubject = subjects.find((s) => s.id === selectedSubject);
  const hk1Chapters = chapters.filter((c) => c.semester === 1);
  const hk2Chapters = chapters.filter((c) => c.semester === 2);
  const advChapters = chapters.filter((c) => c.semester === 0);

  const isExactHk1 =
    hk1Chapters.length > 0 &&
    selectedChapterIds.length === hk1Chapters.length &&
    hk1Chapters.every((c) => selectedChapterIds.includes(c.id));
  const isExactHk2 =
    hk2Chapters.length > 0 &&
    selectedChapterIds.length === hk2Chapters.length &&
    hk2Chapters.every((c) => selectedChapterIds.includes(c.id));

  const selectedChapterObjects = chapters.filter((c) =>
    selectedChapterIds.includes(c.id),
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: p.bg }]} edges={['top']}>
      <KeyboardSafeView style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={[styles.scroll, ADAPTIVE_CONTENT_STYLE]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                if (!selectedSubject) return;
                setRefreshing(true);
                void loadSubjectData(selectedSubject, true);
              }}
              tintColor={p.primary}
            />
          }
        >
          <View>
            <Text style={[styles.title, { color: p.text }]}>Luyện tập & Kiểm tra</Text>
            <Text style={{ fontSize: 13, color: p.textMuted, marginTop: 2 }}>
              Trắc nghiệm + Tự luận chuẩn kiến thức • Chọn chương ôn tập linh hoạt
            </Text>
          </View>

          {/* Tab Switch */}
          <View style={[styles.tabBar, { backgroundColor: p.cardMuted, borderColor: p.border }]}>
            <TouchableOpacity
              onPress={() => setActiveTab('exams')}
              style={[styles.tabBtn, activeTab === 'exams' && { backgroundColor: p.card }]}
            >
              <Text
                style={{
                  color: activeTab === 'exams' ? p.primary : p.textMuted,
                  fontWeight: '700',
                  fontSize: 13,
                }}
              >
                Kho đề ({quizzes.length})
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setActiveTab('history')}
              style={[styles.tabBtn, activeTab === 'history' && { backgroundColor: p.card }]}
            >
              <Text
                style={{
                  color: activeTab === 'history' ? p.primary : p.textMuted,
                  fontWeight: '700',
                  fontSize: 13,
                }}
              >
                Đề đã làm ({history.length})
              </Text>
            </TouchableOpacity>
          </View>

          {/* Subject Pills */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {subjects.map((sub) => {
              const active = sub.id === selectedSubject;
              return (
                <TouchableOpacity
                  key={sub.id}
                  onPress={() => {
                    setLoadingList(true);
                    setPickedSubject({ param: paramSubjectId, id: sub.id });
                  }}
                  style={[
                    styles.pill,
                    {
                      backgroundColor: active ? p.indigo : p.card,
                      borderColor: active ? p.indigo : p.border,
                    },
                  ]}
                >
                  <Text style={{ color: active ? '#FFFFFF' : p.text, fontSize: 13, fontWeight: '700' }}>
                    {sub.name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {activeTab === 'exams' ? (
            <>
              {/* Random AI Exam Builder with Multi-Chapter Picker */}
              <View style={[styles.aiBanner, { backgroundColor: p.indigo }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="sparkles" size={16} color="#FDE68A" />
                  <Text style={{ color: '#FDE68A', fontSize: 11, fontWeight: '800', textTransform: 'uppercase' }}>
                    AI Sinh Đề Theo Chương
                  </Text>
                </View>
                <Text style={styles.aiBannerTitle}>
                  Tạo đề môn {activeSubject?.name || ''}
                </Text>

                {/* Question count selector */}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {QUESTION_COUNTS.map((cnt) => (
                    <TouchableOpacity
                      key={cnt}
                      onPress={() => setQuestionCount(cnt)}
                      style={[
                        styles.countChip,
                        {
                          backgroundColor:
                            questionCount === cnt ? '#FFFFFF' : 'rgba(255,255,255,0.18)',
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: questionCount === cnt ? p.indigo : '#FFFFFF',
                          fontWeight: '800',
                          fontSize: 12,
                        }}
                      >
                        {cnt} câu
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>

                {/* Chapter Scope Selector (HK1 / HK2 / Multi-chapter) */}
                {chapters.length > 0 ? (
                  <View style={{ gap: 8 }}>
                    <View style={styles.rowBetween}>
                      <Text style={{ color: '#E0E7FF', fontSize: 12, fontWeight: '700' }}>
                        Phạm vi chương cần ôn:
                      </Text>
                      <Text style={{ color: '#FDE68A', fontSize: 11, fontWeight: '800' }}>
                        {selectedChapterObjects.length === 0
                          ? `Tất cả (${chapters.length} chương)`
                          : `Đã chọn ${selectedChapterObjects.length}/${chapters.length}`}
                      </Text>
                    </View>

                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 6 }}
                    >
                      <TouchableOpacity
                        onPress={() => setSelectedChaptersForCurrent([])}
                        style={[
                          styles.scopeChip,
                          {
                            backgroundColor:
                              selectedChapterIds.length === 0
                                ? '#FFFFFF'
                                : 'rgba(255,255,255,0.16)',
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: selectedChapterIds.length === 0 ? p.indigo : '#FFFFFF',
                            fontSize: 12,
                            fontWeight: '700',
                          }}
                        >
                          Tất cả
                        </Text>
                      </TouchableOpacity>

                      {hk1Chapters.length > 0 ? (
                        <TouchableOpacity
                          onPress={() => selectBySemester(1)}
                          style={[
                            styles.scopeChip,
                            {
                              backgroundColor: isExactHk1
                                ? '#FFFFFF'
                                : 'rgba(255,255,255,0.16)',
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color: isExactHk1 ? p.indigo : '#FFFFFF',
                              fontSize: 12,
                              fontWeight: '700',
                            }}
                          >
                            Học kì 1
                          </Text>
                        </TouchableOpacity>
                      ) : null}

                      {hk2Chapters.length > 0 ? (
                        <TouchableOpacity
                          onPress={() => selectBySemester(2)}
                          style={[
                            styles.scopeChip,
                            {
                              backgroundColor: isExactHk2
                                ? '#FFFFFF'
                                : 'rgba(255,255,255,0.16)',
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color: isExactHk2 ? p.indigo : '#FFFFFF',
                              fontSize: 12,
                              fontWeight: '700',
                            }}
                          >
                            Học kì 2
                          </Text>
                        </TouchableOpacity>
                      ) : null}

                      <TouchableOpacity
                        onPress={() => setShowChapterPicker(true)}
                        style={[
                          styles.scopeChip,
                          {
                            backgroundColor: 'rgba(255,255,255,0.24)',
                            borderWidth: 1,
                            borderColor: 'rgba(255,255,255,0.45)',
                          },
                        ]}
                      >
                        <Ionicons name="list-outline" size={14} color="#FFFFFF" />
                        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>
                          Chọn từng chương
                        </Text>
                      </TouchableOpacity>
                    </ScrollView>

                    {/* Selected chapters summary box (tappable to edit) */}
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => setShowChapterPicker(true)}
                      style={styles.chapterPreviewBtn}
                    >
                      <Ionicons
                        name="checkbox-outline"
                        size={16}
                        color="#FDE68A"
                        style={{ marginTop: 1 }}
                      />
                      <Text style={styles.chapterPreviewText} numberOfLines={2}>
                        {selectedChapterObjects.length === 0
                          ? `Toàn bộ ${chapters.length} chương của môn ${activeSubject?.name || ''} (chạm để chọn riêng từng chương)`
                          : selectedChapterObjects.map((c) => c.title).join(' • ')}
                      </Text>
                      <Ionicons name="chevron-forward" size={16} color="#E0E7FF" />
                    </TouchableOpacity>
                  </View>
                ) : null}

                <PrimaryButton
                  title={
                    generating
                      ? 'AI đang sinh đề đúng chương...'
                      : selectedChapterObjects.length > 0
                        ? `Bắt đầu đề ${questionCount} câu (${selectedChapterObjects.length} chương)`
                        : `Bắt đầu đề ${questionCount} câu`
                  }
                  icon="flash-outline"
                  color="#F59E0B"
                  loading={generating}
                  onPress={() => void handleGenerateRandom()}
                />
              </View>

              {/* Quizzes List */}
              <Text style={[styles.sectionTitle, { color: p.text }]}>
                Đề kiểm tra đã giao & xuất bản
              </Text>

              {loadingList ? (
                <ActivityIndicator size="large" color={p.primary} style={{ marginVertical: 24 }} />
              ) : quizzes.length === 0 ? (
                <EmptyView
                  icon="document-text-outline"
                  title="Chưa có đề kiểm tra"
                  description="Em có thể chọn chương cần ôn rồi bấm tạo đề luyện tập ở khung phía trên."
                />
              ) : (
                <View style={{ gap: 12 }}>
                  {quizzes.map((q) => (
                    <Card key={q.id} style={{ gap: 10 }}>
                      <View style={styles.rowBetween}>
                        <Badge label={`${q.duration} phút`} tone="blue" />
                        {q.questions?.length ? (
                          <Badge label={`${q.questions.length} câu`} tone="indigo" />
                        ) : null}
                      </View>
                      <Text style={[styles.quizTitle, { color: p.text }]}>{q.title}</Text>
                      {q.description ? (
                        <Text style={{ fontSize: 13, color: p.textMuted }} numberOfLines={2}>
                          {q.description}
                        </Text>
                      ) : null}
                      <PrimaryButton
                        title="Vào phòng thi"
                        icon="play-circle-outline"
                        onPress={() =>
                          router.push({
                            pathname: '/(student)/quiz/[quizId]',
                            params: { quizId: q.id },
                          })
                        }
                      />
                    </Card>
                  ))}
                </View>
              )}
            </>
          ) : loadingList ? (
            <ActivityIndicator size="large" color={p.primary} style={{ marginVertical: 24 }} />
          ) : history.length === 0 ? (
            <EmptyView
              icon="time-outline"
              title="Chưa có bài làm đã lưu"
              description="Mọi đề thi em đã hoàn thành sẽ được lưu tại đây để xem lại đáp án và chữa lỗi sai."
            />
          ) : (
            <View style={{ gap: 12 }}>
              {history.map((item) => {
                const passed = item.normalizedScore >= 50;
                return (
                  <Card key={item.attemptId} style={{ gap: 10 }}>
                    <View style={styles.rowBetween}>
                      <Badge
                        label={`${item.normalizedScore}/100 điểm`}
                        tone={passed ? 'emerald' : 'rose'}
                      />
                      <Text style={{ fontSize: 11, color: p.textMuted }}>
                        {item.completedAt
                          ? new Date(item.completedAt).toLocaleString('vi-VN')
                          : ''}
                      </Text>
                    </View>
                    <Text style={[styles.quizTitle, { color: p.text }]}>{item.quizTitle}</Text>
                    <View style={{ flexDirection: 'row', gap: 14 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: p.emerald }}>
                        Đúng: {item.correctCount}/{item.totalQuestions}
                      </Text>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: p.rose }}>
                        Sai: {item.wrongCount}
                      </Text>
                    </View>
                    <PrimaryButton
                      title="Xem lại đề & Chữa câu sai"
                      icon="document-text-outline"
                      color={p.indigo}
                      onPress={() =>
                        router.push({
                          pathname: '/(student)/quiz/[quizId]',
                          params: { quizId: item.quizId, attemptId: item.attemptId },
                        })
                      }
                    />
                  </Card>
                );
              })}
            </View>
          )}
        </ScrollView>
      </KeyboardSafeView>

      {/* Multi-Select Chapters Modal */}
      <Modal
        visible={showChapterPicker}
        animationType="slide"
        transparent
        onRequestClose={() => setShowChapterPicker(false)}
      >
        <Pressable
          style={styles.modalBackdrop}
          onPress={() => setShowChapterPicker(false)}
        >
          <Pressable
            style={[
              styles.modalSheet,
              { backgroundColor: p.card, borderColor: p.border },
            ]}
            onPress={() => undefined}
          >
            <View style={[styles.modalHeader, { borderBottomColor: p.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 17, fontWeight: '800', color: p.text }}>
                  Chọn chương ôn tập — {activeSubject?.name || ''}
                </Text>
                <Text style={{ fontSize: 12, color: p.textMuted, marginTop: 2 }}>
                  Có thể chọn 1, 2 hoặc nhiều chương (AI chỉ sinh đề trong phạm vi đã chọn)
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setShowChapterPicker(false)}
                hitSlop={10}
              >
                <Ionicons name="close" size={24} color={p.textMuted} />
              </TouchableOpacity>
            </View>

            {/* Quick semester buttons inside modal */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingTop: 12 }}>
              <TouchableOpacity
                onPress={() => setSelectedChaptersForCurrent([])}
                style={[
                  styles.modalQuickBtn,
                  {
                    backgroundColor:
                      selectedChapterIds.length === 0 ? p.indigo : p.cardMuted,
                  },
                ]}
              >
                <Text
                  style={{
                    color: selectedChapterIds.length === 0 ? '#FFFFFF' : p.text,
                    fontSize: 12,
                    fontWeight: '700',
                  }}
                >
                  Tất cả ({chapters.length})
                </Text>
              </TouchableOpacity>

              {hk1Chapters.length > 0 ? (
                <TouchableOpacity
                  onPress={() => selectBySemester(1)}
                  style={[
                    styles.modalQuickBtn,
                    { backgroundColor: isExactHk1 ? p.indigo : p.cardMuted },
                  ]}
                >
                  <Text
                    style={{
                      color: isExactHk1 ? '#FFFFFF' : p.text,
                      fontSize: 12,
                      fontWeight: '700',
                    }}
                  >
                    Học kì 1 ({hk1Chapters.length})
                  </Text>
                </TouchableOpacity>
              ) : null}

              {hk2Chapters.length > 0 ? (
                <TouchableOpacity
                  onPress={() => selectBySemester(2)}
                  style={[
                    styles.modalQuickBtn,
                    { backgroundColor: isExactHk2 ? p.indigo : p.cardMuted },
                  ]}
                >
                  <Text
                    style={{
                      color: isExactHk2 ? '#FFFFFF' : p.text,
                      fontSize: 12,
                      fontWeight: '700',
                    }}
                  >
                    Học kì 2 ({hk2Chapters.length})
                  </Text>
                </TouchableOpacity>
              ) : null}

              {advChapters.length > 0 ? (
                <TouchableOpacity
                  onPress={() => selectBySemester(0)}
                  style={[
                    styles.modalQuickBtn,
                    {
                      backgroundColor:
                        selectedChapterIds.length === advChapters.length &&
                        advChapters.every((c) => selectedChapterIds.includes(c.id))
                          ? p.amber
                          : p.cardMuted,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color:
                        selectedChapterIds.length === advChapters.length &&
                        advChapters.every((c) => selectedChapterIds.includes(c.id))
                          ? '#FFFFFF'
                          : p.text,
                      fontSize: 12,
                      fontWeight: '700',
                    }}
                  >
                    Nâng cao ({advChapters.length})
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
              {chapters.map((ch) => {
                const checked = selectedChapterIds.includes(ch.id);
                const semLabel =
                  ch.semester === 1
                    ? 'HK1'
                    : ch.semester === 2
                      ? 'HK2'
                      : 'Nâng cao';
                return (
                  <TouchableOpacity
                    key={ch.id}
                    activeOpacity={0.8}
                    onPress={() => toggleChapter(ch.id)}
                    style={[
                      styles.chapterRow,
                      {
                        backgroundColor: checked ? p.indigoSoft : p.bg,
                        borderColor: checked ? p.indigo : p.border,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.checkbox,
                        {
                          borderColor: checked ? p.indigo : p.border,
                          backgroundColor: checked ? p.indigo : 'transparent',
                        },
                      ]}
                    >
                      {checked ? (
                        <Ionicons name="checkmark" size={14} color="#FFFFFF" />
                      ) : null}
                    </View>
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 13.5,
                        fontWeight: checked ? '700' : '600',
                        color: p.text,
                        lineHeight: 19,
                      }}
                    >
                      {ch.title}
                    </Text>
                    <Badge
                      label={semLabel}
                      tone={ch.semester === 0 ? 'amber' : ch.semester === 1 ? 'blue' : 'indigo'}
                    />
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
              <PrimaryButton
                title={
                  selectedChapterObjects.length === 0
                    ? `Xong — Ôn tất cả (${chapters.length} chương)`
                    : `Xác nhận ${selectedChapterObjects.length} chương đã chọn`
                }
                icon="checkmark-circle-outline"
                color={p.indigo}
                onPress={() => setShowChapterPicker(false)}
              />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 16, gap: 14, paddingBottom: 32 },
  title: { fontSize: 22, fontWeight: '800' },
  tabBar: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  aiBanner: {
    borderRadius: 20,
    padding: 16,
    gap: 10,
  },
  aiBannerTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '800' },
  countChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
  scopeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  chapterPreviewBtn: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.22)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  chapterPreviewText: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '600',
    lineHeight: 18,
  },
  sectionTitle: { fontSize: 16, fontWeight: '800', marginTop: 4 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  quizTitle: { fontSize: 16, fontWeight: '700', lineHeight: 22 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    maxHeight: '82%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 16,
    borderBottomWidth: 1,
  },
  modalQuickBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  chapterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
