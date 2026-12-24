import { API_ENDPOINTS } from '@/constants/api';
import { fetchApi } from '@/lib/api-client';

export interface Question {
  id: string;
  quizId: string;
  content: string;
  options: string[] | string;
  questionType?: 'MULTIPLE_CHOICE' | 'ESSAY';
  difficulty?: 'EASY' | 'MEDIUM' | 'HARD' | 'ADVANCED';
  correctOption?: string;
  explanation?: string;
}

export interface Quiz {
  id: string;
  subjectId: string;
  subject?: { id: string; name: string; grade?: number | null } | null;
  grade: number;
  title: string;
  description: string;
  duration: number;
  status?: string;
  createdAt: string;
  questions?: Question[];
}

export interface QuestionResult {
  questionNumber?: number;
  questionId: string;
  questionContent?: string;
  questionType?: 'MULTIPLE_CHOICE' | 'ESSAY';
  difficulty?: 'EASY' | 'MEDIUM' | 'HARD' | 'ADVANCED';
  options?: string[];
  selectedOption: string | null;
  correctOption: string;
  isCorrect: boolean;
  errorAnalysis?: string | null;
  correction?: string | null;
  formulas?: string[];
  correctionSteps?: string[];
  rememberTip?: string | null;
  explanation?: string | null;
}

export interface QuizAttemptResponse {
  attemptId: string;
  quizId?: string;
  quizTitle?: string;
  subjectId?: string | null;
  subjectName?: string;
  score: number;
  normalizedScore?: number;
  totalQuestions: number;
  xpEarned: number;
  completedAt?: string;
  questionResults?: QuestionResult[];
}

export interface QuizAttemptHistoryItem {
  attemptId: string;
  quizId: string;
  quizTitle: string;
  quizDescription: string;
  subjectId: string | null;
  subjectName: string;
  grade: number | null;
  duration: number;
  normalizedScore: number;
  correctCount: number;
  wrongCount: number;
  totalQuestions: number;
  startedAt: string;
  completedAt: string;
}

export interface QuizAttemptDetailResponse {
  attemptId: string;
  quizId: string;
  quizTitle: string;
  quizDescription: string;
  subjectId?: string | null;
  subjectName: string;
  duration: number;
  score: number;
  normalizedScore: number;
  totalQuestions: number;
  completedAt: string;
  quiz: Quiz;
  questionResults: QuestionResult[];
}

export interface SubjectChapter {
  id: string;
  title: string;
  order: number;
  courseId: string;
  courseTitle: string;
  isAdvanced: boolean;
  semester: 0 | 1 | 2;
}

export const quizService = {
  async getQuizzesBySubject(subjectId: string): Promise<Quiz[]> {
    return fetchApi(API_ENDPOINTS.QUIZ.BY_SUBJECT(subjectId));
  },

  async getChaptersBySubject(subjectId: string): Promise<SubjectChapter[]> {
    return fetchApi(API_ENDPOINTS.QUIZ.CHAPTERS_BY_SUBJECT(subjectId));
  },

  async getQuizById(quizId: string): Promise<Quiz> {
    return fetchApi(API_ENDPOINTS.QUIZ.DETAIL(quizId));
  },

  async generateRandomQuiz(params: {
    subjectId?: string;
    courseId?: string;
    numQuestions?: number;
    topic?: string;
    lessonIds?: string[];
  }): Promise<Quiz> {
    return fetchApi(API_ENDPOINTS.QUIZ.GENERATE_RANDOM, {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  async getMyAttemptHistory(
    subjectId?: string,
  ): Promise<QuizAttemptHistoryItem[]> {
    return fetchApi(API_ENDPOINTS.QUIZ.MY_ATTEMPTS(subjectId));
  },

  async getAttemptDetail(
    attemptId: string,
  ): Promise<QuizAttemptDetailResponse> {
    return fetchApi(API_ENDPOINTS.QUIZ.ATTEMPT_DETAIL(attemptId));
  },

  async submitQuiz(
    quizId: string,
    answers: {
      questionId: string;
      selectedOption?: string;
      textAnswer?: string;
    }[],
    exitReason?: string,
    attemptId?: string,
  ): Promise<QuizAttemptResponse> {
    return fetchApi(API_ENDPOINTS.QUIZ.SUBMIT(quizId), {
      method: 'POST',
      body: JSON.stringify({ answers, exitReason, attemptId }),
    });
  },
};
