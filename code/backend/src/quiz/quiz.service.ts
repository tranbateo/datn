/* eslint-disable @typescript-eslint/no-base-to-string */
/* eslint-disable @typescript-eslint/restrict-template-expressions */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-call */
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma, Role } from '@prisma/client';
import { GamificationService } from '../gamification/gamification.service';
import { SubmitQuizDto } from './dto/submit-quiz.dto';
import { GenerateQuizDto } from './dto/generate-quiz.dto';
import { SupabaseVectorStore } from '@langchain/community/vectorstores/supabase';
import { createClient } from '@supabase/supabase-js';
import {
  AiChatModelAdapter,
  createChatModelAdapter,
  createEmbeddingsAdapter,
  extractBalancedJson,
  isSelfHostedAiEnabled,
  stripReasoningBlocks,
} from '../common/ai-provider.adapter';
import {
  chunkExamQuestionBlocks,
  cleanExtractedQuestionContent,
  extractPdfPagesWithOcrFallback,
  parseJsonArrayResilient,
  sanitizeMathAndMarkdownText,
  splitExamAndAnswerSections,
  stripExamEndMarkers,
} from '../common/pdf-ocr.util';
import {
  buildQuestionCanonicalKey,
  buildRandomizedFullExamQuestions,
  calculateDurationFromQuestionCount,
  cleanStackedQuestionTags,
  evaluateAndCorrectQuestion,
  extractCorrectionSteps,
  extractFormulasAndRules,
  isCrossSubjectFormulaCorruption,
  normalizeAndValidateLlmQuestion,
  normalizeVietnameseText,
} from './quiz-random-generator.helper';

interface UserContext {
  id?: string;
  userId?: string;
  role: Role;
  schoolId?: string | null;
  grade?: number | null;
}

@Injectable()
export class QuizService {
  private vectorStore: SupabaseVectorStore;
  private llm: AiChatModelAdapter;

  constructor(
    private prisma: PrismaService,
    private gamificationService: GamificationService,
  ) {
    const client = createClient(
      process.env.SUPABASE_URL || 'https://placeholder.supabase.co',
      process.env.SUPABASE_PRIVATE_KEY || 'placeholder-key',
    );

    const embeddings = createEmbeddingsAdapter();

    this.vectorStore = new SupabaseVectorStore(embeddings, {
      client,
      tableName: 'documents',
      queryName: 'match_documents',
    });

    this.llm = createChatModelAdapter({
      temperature: 0.2,
      maxOutputTokens: 4096,
    });
  }

  private parseOptionsArray(rawOptions: unknown): string[] {
    if (Array.isArray(rawOptions)) {
      return rawOptions.map((o) => String(o));
    }
    if (typeof rawOptions === 'string') {
      try {
        const parsed = JSON.parse(rawOptions);
        return Array.isArray(parsed) ? parsed.map((o) => String(o)) : [];
      } catch {
        return rawOptions.trim() ? [rawOptions] : [];
      }
    }
    return [];
  }

  private detectDifficultyFromContent(
    content: string,
  ): 'EASY' | 'MEDIUM' | 'HARD' | 'ADVANCED' | null {
    // Chỉ gắn nhãn mức độ khi câu hỏi thực sự có thẻ mức độ tường minh (đề ma trận AI 4 mức độ),
    // KHÔNG tự gắn giả "Mức 1: Nhận biết (Dễ)" cho đề PDF hoặc đề thủ công giáo viên tự nhập.
    if (/\[[^\]]*(?:Mức\s*4|Vận dụng cao)[^\]]*\]/i.test(content)) {
      return 'ADVANCED';
    }
    if (/\[[^\]]*(?:Mức\s*3|Vận dụng|Nâng cao)[^\]]*\]/i.test(content)) {
      return 'HARD';
    }
    if (/\[[^\]]*(?:Mức\s*2|Thông hiểu)[^\]]*\]/i.test(content)) {
      return 'MEDIUM';
    }
    if (/\[[^\]]*(?:Mức\s*1|Nhận biết)[^\]]*\]/i.test(content)) {
      return 'EASY';
    }
    return null;
  }

  private sanitizeQuizForStudent(quiz: any, user?: UserContext) {
    const mapQuestionMeta = (q: any, hideAnswer: boolean) => {
      const parsedOpts = this.parseOptionsArray(q.options).map((o) =>
        sanitizeMathAndMarkdownText(o),
      );
      const rawContentStr = String(q.content || '');
      const difficulty = this.detectDifficultyFromContent(rawContentStr);
      const cleanedContent = cleanExtractedQuestionContent(
        cleanStackedQuestionTags(rawContentStr),
      );
      const isEssay =
        parsedOpts.length === 0 || rawContentStr.includes('[Tự luận');

      if (hideAnswer) {
        return {
          id: q.id,
          quizId: q.quizId,
          content: cleanedContent,
          options: parsedOpts,
          questionType: isEssay ? 'ESSAY' : 'MULTIPLE_CHOICE',
          difficulty,
        };
      }

      return {
        ...q,
        content: cleanedContent,
        options: parsedOpts,
        correctOption: sanitizeMathAndMarkdownText(
          String(q.correctOption || ''),
        ),
        explanation: q.explanation
          ? sanitizeMathAndMarkdownText(String(q.explanation))
          : q.explanation,
        questionType: isEssay ? 'ESSAY' : 'MULTIPLE_CHOICE',
        difficulty,
      };
    };

    const hideAnswers = Boolean(
      user && (user.role === Role.STUDENT || user.role === Role.PARENT),
    );
    // BR-QUIZ-001: Student/Parent are not allowed to see correctOption or explanation before submitting
    return {
      ...quiz,
      questions: (quiz.questions || []).map((q: any) =>
        mapQuestionMeta(q, hideAnswers),
      ),
    };
  }

  async create(data: any, user?: UserContext) {
    const subjectId = data.subjectId || data.subject?.connect?.id;
    if (data.grade && subjectId) {
      const subject = await this.prisma.subject.findUnique({
        where: { id: subjectId },
      });
      if (subject && subject.grade !== data.grade) {
        throw new BadRequestException(
          `Môn ${subject.name} (lớp ${subject.grade}) không phù hợp với bài kiểm tra lớp ${data.grade}`,
        );
      }
    }

    const createData: Prisma.QuizCreateInput = {
      title: data.title,
      description: data.description,
      grade: data.grade,
      duration: data.duration,
      isGraduation: data.isGraduation || false,
      status: data.status || 'DRAFT',
      ...(subjectId ? { subject: { connect: { id: subjectId } } } : {}),
      ...(user?.schoolId ? { school: { connect: { id: user.schoolId } } } : {}),
      ...(data.questions ? { questions: data.questions } : {}),
    };

    return this.prisma.quiz.create({ data: createData });
  }

  private async resolveStudentOfficialGrade(
    user?: UserContext,
  ): Promise<number | null> {
    if (!user || user.role !== Role.STUDENT) return null;
    if (typeof user.grade === 'number') return user.grade;
    const userId = user.id || user.userId;
    if (!userId) return null;
    const student = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        grade: true,
        classEnrollments: {
          where: { status: 'ACTIVE' },
          take: 1,
          select: { class: { select: { grade: true } } },
        },
      },
    });
    return (
      student?.classEnrollments?.[0]?.class?.grade ?? student?.grade ?? null
    );
  }

  private async assertTeacherCanManageQuiz(
    existingQuiz: {
      schoolId: string | null;
      subjectId: string | null;
      grade: number | null;
    },
    user?: UserContext,
  ) {
    if (!user || user.role === Role.ADMIN) return;
    if (
      user.schoolId &&
      existingQuiz.schoolId &&
      existingQuiz.schoolId !== user.schoolId
    ) {
      throw new ForbiddenException(
        'Không có quyền thao tác bài kiểm tra của trường khác.',
      );
    }
    if (user.role === Role.SCHOOL_ADMIN && !existingQuiz.schoolId) {
      throw new ForbiddenException(
        'Quản trị trường không thể sửa/xóa bài kiểm tra chuẩn toàn hệ thống.',
      );
    }
    if (user.role === Role.TEACHER) {
      if (!existingQuiz.schoolId) {
        throw new ForbiddenException(
          'Giáo viên không có quyền chỉnh sửa hoặc xóa đề chuẩn dùng chung của hệ thống.',
        );
      }
      const teacherId = user.id || user.userId;
      if (teacherId && existingQuiz.subjectId) {
        const [teachesSubject, homeroomForGrade] = await Promise.all([
          this.prisma.classSubjectTeacher.findFirst({
            where: { teacherId, subjectId: existingQuiz.subjectId },
            select: { id: true },
          }),
          existingQuiz.grade
            ? this.prisma.class.findFirst({
                where: {
                  homeroomTeacherId: teacherId,
                  grade: existingQuiz.grade,
                },
                select: { id: true },
              })
            : Promise.resolve(null),
        ]);
        if (!teachesSubject && !homeroomForGrade) {
          throw new ForbiddenException(
            'Bạn không được phân công giảng dạy môn học này nên không thể chỉnh sửa hoặc xóa bài kiểm tra.',
          );
        }
      }
    }
  }

  async findAll(user?: UserContext) {
    const where: Prisma.QuizWhereInput = {};
    if (user?.role === Role.STUDENT || user?.role === Role.PARENT) {
      where.status = { in: ['PUBLISHED', 'ASSIGNED'] };
      where.NOT = { title: { startsWith: 'Đề ngẫu nhiên #' } };
      if (user.schoolId) {
        where.OR = [{ schoolId: user.schoolId }, { schoolId: null }];
      }
      if (user.role === Role.STUDENT) {
        const studentGrade = await this.resolveStudentOfficialGrade(user);
        if (typeof studentGrade === 'number') {
          where.grade = studentGrade;
        }
      }
    } else if (user && user.role !== Role.ADMIN && user.schoolId) {
      where.schoolId = user.schoolId;
    }

    const quizzes = await this.prisma.quiz.findMany({
      where,
      include: { questions: true, subject: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return quizzes.map((q) => this.sanitizeQuizForStudent(q, user));
  }

  async getChaptersBySubject(subjectId: string, user?: UserContext) {
    if (user?.role === Role.STUDENT) {
      const [studentGrade, subject] = await Promise.all([
        this.resolveStudentOfficialGrade(user),
        this.prisma.subject.findUnique({
          where: { id: subjectId },
          select: { grade: true },
        }),
      ]);
      if (
        typeof studentGrade === 'number' &&
        subject &&
        subject.grade !== studentGrade
      ) {
        throw new ForbiddenException(
          `Môn học này thuộc Khối ${subject.grade}, không thuộc khối lớp hiện tại của bạn.`,
        );
      }
    }

    const courseWhere: Prisma.CourseWhereInput = { subjectId };
    if (user?.role !== Role.ADMIN && user?.schoolId) {
      courseWhere.OR = [{ schoolId: user.schoolId }, { schoolId: null }];
    }

    const courses = await this.prisma.course.findMany({
      where: courseWhere,
      include: {
        lessons: {
          orderBy: { order: 'asc' },
          select: { id: true, title: true, order: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const flatLessons = courses.flatMap((c) =>
      c.lessons.map((l) => ({
        id: l.id,
        title: l.title,
        order: l.order,
        courseId: c.id,
        courseTitle: c.title,
        isAdvanced:
          /nâng cao|bồi dưỡng|chuyên đề nâng cao/i.test(l.title || '') ||
          /nâng cao|bồi dưỡng/i.test(c.title || ''),
      })),
    );

    const coreLessons = flatLessons.filter((l) => !l.isAdvanced);
    const hk1Cutoff = Math.ceil(coreLessons.length / 2);
    const hk1Ids = new Set(coreLessons.slice(0, hk1Cutoff).map((l) => l.id));

    return flatLessons.map((l) => ({
      id: l.id,
      title: l.title,
      order: l.order,
      courseId: l.courseId,
      courseTitle: l.courseTitle,
      isAdvanced: l.isAdvanced,
      semester: l.isAdvanced ? 0 : hk1Ids.has(l.id) ? 1 : 2,
    }));
  }

  async findBySubject(subjectId: string, user?: UserContext) {
    if (user?.role === Role.STUDENT) {
      const [studentGrade, subject] = await Promise.all([
        this.resolveStudentOfficialGrade(user),
        this.prisma.subject.findUnique({
          where: { id: subjectId },
          select: { grade: true },
        }),
      ]);
      if (
        typeof studentGrade === 'number' &&
        subject &&
        subject.grade !== studentGrade
      ) {
        throw new ForbiddenException(
          `Môn học này thuộc Khối ${subject.grade}, không thuộc khối lớp hiện tại của bạn.`,
        );
      }
    }

    const where: Prisma.QuizWhereInput = { subjectId };
    if (user?.role === Role.STUDENT || user?.role === Role.PARENT) {
      where.status = { in: ['PUBLISHED', 'ASSIGNED'] };
      // Tách đề ngẫu nhiên tự luyện để không bao giờ đẩy mất đề chính thức giáo viên giao khỏi danh sách
      where.NOT = { title: { startsWith: 'Đề ngẫu nhiên #' } };
      if (user.schoolId) {
        where.OR = [{ schoolId: user.schoolId }, { schoolId: null }];
      }
    } else if (user && user.role !== Role.ADMIN && user.schoolId) {
      where.OR = [{ schoolId: user.schoolId }, { schoolId: null }];
    }

    const quizzes = await this.prisma.quiz.findMany({
      where,
      include: { questions: true, subject: true },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    return quizzes.map((q) => this.sanitizeQuizForStudent(q, user));
  }

  async findOne(id: string, user?: UserContext) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id },
      include: { questions: true, subject: true },
    });
    if (!quiz) throw new NotFoundException('Không tìm thấy bài kiểm tra.');

    if (user?.role === Role.STUDENT || user?.role === Role.PARENT) {
      if (quiz.status === 'DRAFT' || quiz.status === 'CLOSED') {
        throw new ForbiddenException(
          'Bài kiểm tra này hiện chưa mở hoặc đã đóng.',
        );
      }
    }
    if (user?.role === Role.STUDENT && quiz.grade) {
      const studentGrade = await this.resolveStudentOfficialGrade(user);
      if (typeof studentGrade === 'number' && studentGrade !== quiz.grade) {
        throw new ForbiddenException(
          `Bài kiểm tra này dành cho Khối ${quiz.grade}, không thuộc khối lớp hiện tại của bạn.`,
        );
      }
    }
    if (
      user &&
      user.role !== Role.ADMIN &&
      user.schoolId &&
      quiz.schoolId &&
      quiz.schoolId !== user.schoolId
    ) {
      throw new ForbiddenException(
        'Không có quyền truy cập bài kiểm tra của trường khác.',
      );
    }

    return this.sanitizeQuizForStudent(quiz, user);
  }

  async update(id: string, data: Prisma.QuizUpdateInput, user?: UserContext) {
    const existingQuiz = await this.prisma.quiz.findUnique({ where: { id } });
    if (!existingQuiz) {
      throw new NotFoundException('Không tìm thấy bài kiểm tra.');
    }
    await this.assertTeacherCanManageQuiz(existingQuiz, user);

    if (data.grade || data.subject?.connect?.id) {
      const newGrade =
        data.grade !== undefined ? data.grade : existingQuiz?.grade;
      const newSubjectId = data.subject?.connect?.id;

      if (newGrade && newSubjectId) {
        const subject = await this.prisma.subject.findUnique({
          where: { id: newSubjectId },
        });
        if (subject && subject.grade !== newGrade) {
          throw new BadRequestException(
            `Môn ${subject.name} (lớp ${subject.grade}) không phù hợp với bài kiểm tra lớp ${newGrade}`,
          );
        }
      }
    }
    return this.prisma.quiz.update({
      where: { id },
      data,
    });
  }

  async remove(id: string, user?: UserContext) {
    const existingQuiz = await this.prisma.quiz.findUnique({ where: { id } });
    if (!existingQuiz) {
      throw new NotFoundException('Không tìm thấy bài kiểm tra.');
    }
    await this.assertTeacherCanManageQuiz(existingQuiz, user);
    return this.prisma.quiz.delete({
      where: { id },
    });
  }

  /**
   * Gọi trực tiếp mô hình AI (Qwen3-8B trên Colab / Gemini) để sinh thêm bộ câu hỏi mới
   * từ tài liệu bài giảng RAG (bao gồm cả Trắc nghiệm 4 lựa chọn và Tự luận, phân hóa Dễ -> Khó).
   */
  private async generateFreshQuestionsViaLlm(params: {
    subjectName: string;
    grade: number;
    topic?: string;
    lessons: { title: string; content: string | null }[];
    excludedChapterTitles?: string[];
    batchSize?: number;
    strictScope?: boolean;
  }): Promise<
    {
      content: string;
      options: string[];
      correctOption: string;
      explanation: string;
    }[]
  > {
    const {
      subjectName,
      grade,
      topic,
      lessons,
      excludedChapterTitles = [],
      batchSize = 6,
      strictScope = false,
    } = params;
    const contextSnippet = lessons
      .slice(0, strictScope ? 12 : 4)
      .map((l) => `### ${l.title}\n${l.content || ''}`)
      .join('\n\n')
      .substring(0, strictScope ? 4500 : 2500);

    const selectedChaptersList = lessons.map((l) => `- ${l.title}`).join('\n');
    const strictRuleBlock = strictScope
      ? [
          `PHẠM VI BẮT BUỘC — CHỈ ĐƯỢC RA CÂU HỎI THUỘC CÁC CHƯƠNG/BÀI SAU:`,
          selectedChaptersList,
          excludedChapterTitles.length > 0
            ? `TUYỆT ĐỐI KHÔNG ra bất kỳ câu hỏi nào thuộc các chương KHÔNG được chọn sau: ${excludedChapterTitles.slice(0, 8).join('; ')}.`
            : '',
          `Mọi câu hỏi (cả Trắc nghiệm lẫn Tự luận) phải bám sát 100% kiến thức của đúng các chương đã chọn ở trên.`,
        ]
          .filter(Boolean)
          .join('\n')
      : '';

    const essayQuota = Math.max(1, Math.round(batchSize * 0.25));
    const mcQuota = Math.max(1, batchSize - essayQuota);

    const prompt = [
      `Bạn là giáo viên bộ môn ${subjectName} lớp ${grade} tại Việt Nam (chương trình GDPT 2018 - Kết nối tri thức).`,
      strictRuleBlock,
      `Dựa vào tài liệu học tập dưới đây, hãy sáng tạo ${batchSize} câu hỏi MỚI hoàn toàn gồm ${mcQuota} câu Trắc nghiệm 4 lựa chọn và ${essayQuota} câu Tự luận ngắn, phân bổ đủ 4 mức độ (Mức 1: Nhận biết - Dễ, Mức 2: Thông hiểu - Trung bình, Mức 3: Vận dụng - Khá, Mức 4: Vận dụng cao - Khó)${topic ? ` tập trung vào "${topic}"` : ''}.`,
      `YÊU CẦU BẮT BUỘC VỀ GIẢI THÍCH (explanation): Luôn viết bằng tiếng Việt chuẩn, dùng ký hiệu Unicode trực quan (², ³, ₀, ₁, ₂, ×, ·, ÷, √, ≠, ≤, ≥, ⇒, ⇔), KHÔNG dùng LaTeX. Nếu câu hỏi có sử dụng công thức tính toán (Toán, Vật lí, Hóa học, Sinh học, Công nghệ, Tin học, Địa lí) hoặc cấu trúc ngữ pháp (Tiếng Anh), bắt buộc trình bày theo mẫu: "Công thức: ... Bước 1: ... Bước 2: ... Lưu ý: ...".`,
      `Tài liệu tham khảo:\n"""\n${contextSnippet || `Chương trình ${subjectName} lớp ${grade} GDPT 2018`}\n"""`,
      `Trả về duy nhất mảng JSON thuần túy (không markdown thừa) theo đúng schema:`,
      `[{"content": "[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Nội dung câu hỏi...", "options": ["Phương án A", "Phương án B", "Phương án C", "Phương án D"], "correctOption": "Phương án A", "explanation": "Công thức: ... Bước 1: ... Bước 2: ... Lưu ý: ..."}, {"content": "[Mức 4: Vận dụng cao - Khó] [Tự luận] Câu hỏi tự luận...", "options": [], "correctOption": "Đáp án/Lời giải chuẩn", "explanation": "Công thức: ... Bước 1: ... Bước 2: ... Lưu ý: ..."}]`,
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const llmCall = this.llm.invoke(prompt);
      const timeoutMs = strictScope ? 24000 : 12000;
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('LLM timeout')), timeoutMs),
      );
      const response = await Promise.race([llmCall, timeoutPromise]);
      const contentStr =
        typeof response.content === 'string'
          ? response.content
          : JSON.stringify(response.content);
      const rawContent = stripReasoningBlocks(contentStr).trim();
      const parsed = JSON.parse(extractBalancedJson(rawContent));
      if (!Array.isArray(parsed)) return [];
      const seenKeys = new Set<string>();
      const validItems: {
        content: string;
        options: string[];
        correctOption: string;
        explanation: string;
      }[] = [];

      for (const rawItem of parsed) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const normalized = normalizeAndValidateLlmQuestion(
          rawItem as Record<string, unknown>,
        );
        if (!normalized) continue;
        const key = buildQuestionCanonicalKey(normalized.content);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        validItems.push(normalized);
      }

      return validItems;
    } catch {
      return [];
    }
  }

  /**
   * Tạo đề luyện tập ngẫu nhiên mới (30 - 50 câu, gồm cả Trắc nghiệm & Tự luận,
   * phân hóa 4 mức độ từ Dễ -> Khó, thời gian tự động 30 - 60 phút theo số lượng câu).
   * Hỗ trợ lọc chặt theo danh sách chương/bài học (lessonIds) mà học sinh chọn (1, 2 hoặc nhiều chương).
   */
  async generateRandomPracticeExam(dto: GenerateQuizDto, user?: UserContext) {
    let subjectId = dto.subjectId || null;
    let subjectName = 'Tổng hợp';
    let grade = user?.grade || 8;
    let schoolId = user?.schoolId || null;

    if (dto.courseId) {
      const course = await this.prisma.course.findUnique({
        where: { id: dto.courseId },
        include: { subject: true },
      });
      if (course) {
        subjectId = course.subjectId || subjectId;
        subjectName = course.subject?.name || course.title;
        grade = course.grade || grade;
        schoolId = course.schoolId || schoolId;
      }
    }

    if (subjectId) {
      const subj = await this.prisma.subject.findUnique({
        where: { id: subjectId },
      });
      if (subj) {
        subjectName = subj.name;
        grade = subj.grade;
      }
    }

    if (user?.role === Role.STUDENT) {
      const studentGrade = await this.resolveStudentOfficialGrade(user);
      if (typeof studentGrade === 'number' && grade !== studentGrade) {
        throw new ForbiddenException(
          `Bạn chỉ có thể tạo đề luyện tập trong phạm vi Khối ${studentGrade} của mình.`,
        );
      }
    }

    // Nếu không truyền numQuestions hoặc truyền < 30 khi tạo đề ngẫu nhiên, bốc ngẫu nhiên từ 30 đến 50 câu
    const randomQuestionCounts = [30, 35, 40, 45, 50];
    const resolvedNumQuestions =
      dto.numQuestions && dto.numQuestions >= 30 && dto.numQuestions <= 50
        ? dto.numQuestions
        : randomQuestionCounts[
            Math.floor(Math.random() * randomQuestionCounts.length)
          ];

    const duration = calculateDurationFromQuestionCount(resolvedNumQuestions);

    // Lấy toàn bộ bài học (chương) của môn học trong phạm vi trường của học sinh
    const courses = await this.prisma.course.findMany({
      where: {
        ...(subjectId ? { subjectId } : { grade }),
        ...(schoolId ? { OR: [{ schoolId }, { schoolId: null }] } : {}),
      },
      include: {
        lessons: { orderBy: { order: 'asc' } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const allLessons = courses.flatMap((c) => c.lessons);
    const requestedLessonIds = Array.isArray(dto.lessonIds)
      ? Array.from(
          new Set(dto.lessonIds.map((id) => String(id).trim()).filter(Boolean)),
        )
      : [];

    let selectedLessons = allLessons;
    let unselectedLessons: typeof allLessons = [];
    let isScoped = false;

    if (requestedLessonIds.length > 0 && allLessons.length > 0) {
      const requestedSet = new Set(requestedLessonIds);
      const matched = allLessons.filter((l) => requestedSet.has(l.id));
      if (matched.length > 0 && matched.length < allLessons.length) {
        selectedLessons = matched;
        unselectedLessons = allLessons.filter((l) => !requestedSet.has(l.id));
        isScoped = true;
      } else if (matched.length > 0) {
        // Student explicitly selected all chapters of the subject
        selectedLessons = matched;
      }
    } else if (dto.topic?.trim() && allLessons.length > 0) {
      // Backward compatibility: filter lessons by free-text topic keywords
      const normTopic = normalizeVietnameseText(dto.topic.trim());
      const topicTerms = normTopic
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 2);
      const matched = allLessons.filter((l) => {
        const hay = normalizeVietnameseText(`${l.title} ${l.content || ''}`);
        return topicTerms.some((term) => hay.includes(term));
      });
      if (matched.length > 0 && matched.length < allLessons.length) {
        const matchedIds = new Set(matched.map((m) => m.id));
        selectedLessons = matched;
        unselectedLessons = allLessons.filter((l) => !matchedIds.has(l.id));
        isScoped = true;
      } else {
        isScoped = true;
      }
    }

    // Ưu tiên lấy câu hỏi gốc do Giáo viên / Hệ thống chuẩn tạo (tránh nhân bản vòng lặp từ các "Đề ngẫu nhiên #...")
    let existingQuestions = await this.prisma.quizQuestion.findMany({
      where: {
        quiz: {
          ...(subjectId ? { subjectId } : { grade }),
          status: { in: ['PUBLISHED', 'ASSIGNED'] },
          NOT: { title: { startsWith: 'Đề ngẫu nhiên #' } },
          ...(schoolId ? { OR: [{ schoolId }, { schoolId: null }] } : {}),
        },
      },
      take: 100,
    });

    if (existingQuestions.length < 5) {
      existingQuestions = await this.prisma.quizQuestion.findMany({
        where: {
          quiz: {
            ...(subjectId ? { subjectId } : { grade }),
            status: { in: ['PUBLISHED', 'ASSIGNED'] },
            ...(schoolId ? { OR: [{ schoolId }, { schoolId: null }] } : {}),
          },
        },
        take: 100,
      });
    }

    const seedQuestions = existingQuestions
      .map((q) =>
        normalizeAndValidateLlmQuestion({
          content: q.content,
          options: this.parseOptionsArray(q.options),
          correctOption: q.correctOption,
          explanation: q.explanation || '',
        }),
      )
      .filter(
        (q): q is NonNullable<typeof q> => q !== null && q.options.length >= 2,
      );

    const selectedChapterTitles = selectedLessons.map((l) => l.title);
    const scopeTopicLabel = isScoped
      ? selectedChapterTitles.length > 0
        ? selectedChapterTitles.join(' • ')
        : dto.topic?.trim() || ''
      : dto.topic?.trim() || '';

    // Gọi trực tiếp mô hình AI sinh câu hỏi MỚI bám chặt đúng các chương đã chọn
    const llmBatchSize = isScoped
      ? Math.min(18, Math.max(12, Math.ceil(resolvedNumQuestions * 0.45)))
      : 6;
    const liveAiQuestions = await this.generateFreshQuestionsViaLlm({
      subjectName,
      grade,
      topic: scopeTopicLabel || undefined,
      lessons: selectedLessons,
      excludedChapterTitles: unselectedLessons.map((l) => l.title),
      batchSize: llmBatchSize,
      strictScope: isScoped,
    });

    const generatedQuestions = buildRandomizedFullExamQuestions({
      subjectName,
      grade,
      numQuestions: resolvedNumQuestions,
      priorityAiQuestions: liveAiQuestions,
      seedQuestions,
      lessons: selectedLessons,
      unselectedLessons,
      strictScope: isScoped,
      topic: scopeTopicLabel || undefined,
    });

    const examCode = Math.floor(1000 + Math.random() * 9000);
    const mcCount = generatedQuestions.filter(
      (q) => q.questionType === 'MULTIPLE_CHOICE',
    ).length;
    const essayCount = generatedQuestions.filter(
      (q) => q.questionType === 'ESSAY',
    ).length;

    let topicSuffix = '';
    if (isScoped && selectedChapterTitles.length > 0) {
      if (selectedChapterTitles.length === 1) {
        const shortCh =
          selectedChapterTitles[0].length > 52
            ? `${selectedChapterTitles[0].slice(0, 49)}...`
            : selectedChapterTitles[0];
        topicSuffix = ` - ${shortCh}`;
      } else {
        topicSuffix = ` - Ôn ${selectedChapterTitles.length} chương`;
      }
    } else if (dto.topic?.trim()) {
      topicSuffix = ` - Chủ đề: ${dto.topic.trim()}`;
    }

    const chapterDesc =
      isScoped && selectedChapterTitles.length > 0
        ? ` Phạm vi ôn tập: ${selectedChapterTitles.join('; ')}.`
        : '';

    const quizTitle = `Đề ngẫu nhiên #${examCode} - ${subjectName} ${grade}${topicSuffix} (${resolvedNumQuestions} câu)`;
    const quizDescription = `Đề tổng hợp ${resolvedNumQuestions} câu (${mcCount} câu Trắc nghiệm + ${essayCount} câu Tự luận) phân hóa 4 mức độ từ Dễ đến Khó (Nhận biết, Thông hiểu, Vận dụng, Vận dụng cao). Thời gian làm bài: ${duration} phút.${chapterDesc}`;

    const createdQuiz = await this.prisma.quiz.create({
      data: {
        schoolId,
        subjectId,
        grade,
        title: quizTitle,
        description: quizDescription,
        duration,
        status: 'PUBLISHED',
        questions: {
          create: generatedQuestions.map((q) => ({
            content: q.content,
            options: q.options,
            correctOption: q.correctOption,
            explanation: q.explanation,
          })),
        },
      },
      include: {
        questions: true,
        subject: true,
      },
    });

    return this.sanitizeQuizForStudent(createdQuiz, user);
  }

  /**
   * AI tự động giải đáp án đúng & viết hướng dẫn giải chi tiết cho các câu hỏi
   * giáo viên nhập thủ công (cả Trắc nghiệm lẫn Tự luận) mà không cần giáo viên tự điền đáp án.
   */
  async solveManualQuestionsWithAi(params: {
    subjectName?: string | null;
    grade?: number | null;
    questions: Array<{
      content: string;
      options?: string[];
      correctOption?: string | number | null;
      explanation?: string | null;
    }>;
  }): Promise<
    Array<{
      content: string;
      options: string[];
      correctOption: string;
      explanation: string;
      solvedByAi: boolean;
    }>
  > {
    const subjectLabel = params.subjectName || 'Tổng hợp';
    const gradeLabel = params.grade ? `Lớp ${params.grade}` : 'THCS';

    const results: Array<{
      content: string;
      options: string[];
      correctOption: string;
      explanation: string;
      solvedByAi: boolean;
    }> = [];

    for (const q of params.questions || []) {
      const cleanContent = sanitizeMathAndMarkdownText(
        String(q.content || '').trim(),
      );
      const cleanOptions = Array.isArray(q.options)
        ? q.options
            .map((o) => sanitizeMathAndMarkdownText(String(o || '').trim()))
            .filter(Boolean)
        : [];
      const isMultipleChoice = cleanOptions.length >= 2;

      const providedAnswer =
        q.correctOption !== undefined &&
        q.correctOption !== null &&
        String(q.correctOption).trim() !== ''
          ? sanitizeMathAndMarkdownText(String(q.correctOption).trim())
          : '';
      const providedExplanation = sanitizeMathAndMarkdownText(
        String(q.explanation || '').trim(),
      );

      // Always resolve index -> actual option text if teacher passed numeric index
      let resolvedProvided = providedAnswer;
      if (isMultipleChoice && /^\d+$/.test(providedAnswer)) {
        const idx = Number(providedAnswer);
        if (idx >= 0 && idx < cleanOptions.length) {
          resolvedProvided = cleanOptions[idx];
        }
      }

      try {
        const prompt = isMultipleChoice
          ? [
              `Bạn là giáo viên giỏi môn ${subjectLabel} (${gradeLabel}) chương trình GDPT 2018 Việt Nam.`,
              `Hãy giải câu hỏi trắc nghiệm sau, xác định CHÍNH XÁC phương án đúng và viết lời giải chi tiết từng bước (Công thức -> Bước 1 -> Bước 2 -> Kết luận) bằng tiếng Việt.`,
              `TUYỆT ĐỐI KHÔNG dùng dấu $ hay mã LaTeX (\\frac, \\sqrt, \\cdot). Dùng ký hiệu Unicode trực quan (1/2, (-3)/4, ², ³, √, ×, ·, ≥, ≤, ⇒, ∠, °).`,
              `Câu hỏi: ${cleanContent}`,
              `Các phương án:`,
              ...cleanOptions.map(
                (opt, i) => `${String.fromCharCode(65 + i)}. ${opt}`,
              ),
              `CHỈ trả về JSON hợp lệ theo định dạng sau (không kèm markdown thừa):`,
              `{"correctIndex": 0, "explanation": "Công thức: ... Bước 1: ... Bước 2: ..."}`,
            ].join('\n')
          : [
              `Bạn là giáo viên giỏi môn ${subjectLabel} (${gradeLabel}) chương trình GDPT 2018 Việt Nam.`,
              `Hãy giải câu hỏi tự luận sau và cung cấp đáp án chuẩn kèm hướng dẫn từng bước bằng tiếng Việt.`,
              `TUYỆT ĐỐI KHÔNG dùng dấu $ hay mã LaTeX (\\frac, \\sqrt, \\cdot). Dùng ký hiệu Unicode trực quan (1/2, (-3)/4, ², ³, √, ×, ·, ≥, ≤, ⇒, ∠, °).`,
              `Câu hỏi: ${cleanContent}`,
              `CHỈ trả về JSON hợp lệ theo định dạng sau (không kèm markdown thừa):`,
              `{"correctAnswer": "Đáp án chuẩn ngắn gọn", "explanation": "Hướng dẫn giải chi tiết từng bước (Bước 1..., Bước 2...) để AI đối chiếu chấm bài và sửa lỗi cho học sinh"}`,
            ].join('\n');

        const aiResp = await Promise.race([
          this.llm.invoke([
            {
              role: 'system',
              content:
                'Bạn là trợ lý giáo viên chấm bài và giải đề chính xác. Luôn trả về đúng một đối tượng JSON hợp lệ bằng tiếng Việt, dùng ký hiệu Unicode (không dùng dấu $ hay LaTeX).',
            },
            { role: 'user', content: prompt },
          ]),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('AI_SOLVE_TIMEOUT')), 25000),
          ),
        ]);

        const rawText = stripReasoningBlocks(
          typeof aiResp.content === 'string'
            ? aiResp.content
            : Array.isArray(aiResp.content)
              ? aiResp.content.map((c) => c.text || '').join('')
              : '',
        );

        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (isMultipleChoice) {
            const idx = Number(parsed.correctIndex);
            const aiCorrect = sanitizeMathAndMarkdownText(
              Number.isInteger(idx) && idx >= 0 && idx < cleanOptions.length
                ? cleanOptions[idx]
                : resolvedProvided || cleanOptions[0],
            );
            const aiExplanation = sanitizeMathAndMarkdownText(
              String(parsed.explanation || '').trim() ||
                providedExplanation ||
                `Đáp án đúng là: ${aiCorrect}.`,
            );
            results.push({
              content: cleanContent,
              options: cleanOptions,
              correctOption: aiCorrect,
              explanation: aiExplanation,
              solvedByAi: true,
            });
            continue;
          } else {
            const aiCorrect = sanitizeMathAndMarkdownText(
              String(parsed.correctAnswer || '').trim() ||
                resolvedProvided ||
                'Đáp án do AI đánh giá theo lời giải chuẩn',
            );
            const aiExplanation = sanitizeMathAndMarkdownText(
              String(parsed.explanation || '').trim() ||
                providedExplanation ||
                aiCorrect,
            );
            results.push({
              content: cleanContent,
              options: [],
              correctOption: aiCorrect,
              explanation: aiExplanation,
              solvedByAi: true,
            });
            continue;
          }
        }
      } catch {
        // Fallback below if LLM fails or times out
      }

      results.push({
        content: cleanContent,
        options: cleanOptions,
        correctOption:
          resolvedProvided ||
          (isMultipleChoice ? cleanOptions[0] : 'Đáp án mẫu do AI đánh giá'),
        explanation:
          providedExplanation ||
          'AI sẽ tự động đối chiếu và phân tích lỗi sai khi học sinh nộp bài.',
        solvedByAi: false,
      });
    }

    return results;
  }

  /**
   * Trích xuất danh sách câu hỏi từ file PDF đề kiểm tra (Trắc nghiệm & Tự luận).
   * - Nếu PDF là bản scan ảnh (không có lớp chữ): tự động OCR qua Gemini Document Vision.
   * - Nếu đề PDF đã có đáp án / lời giải: giữ nguyên đáp án chuẩn từ đề.
   * - Nếu đề PDF CHƯA có đáp án hoặc lời giải: AI tự động giải đáp án đúng & viết hướng dẫn giải chi tiết từng bước
   *   để sau khi học sinh làm bài, AI tự chấm và chỉ lỗi sai / hướng dẫn sửa bài chính xác.
   */
  async parseQuizFromPdf(params: {
    fileBuffer: Buffer;
    fileName: string;
    subjectName?: string | null;
    grade?: number | null;
    autoSolveMissing?: boolean;
    onProgress?: (stage: string, progress: number) => void;
  }): Promise<{
    fileName: string;
    suggestedTitle: string;
    totalPages: number;
    usedOcr: boolean;
    hasExplicitAnswerSection: boolean;
    examPageCount: number;
    answerPageCount: number;
    extractedCount: number;
    answeredFromPdfCount: number;
    solvedByAiCount: number;
    questions: Array<{
      content: string;
      questionType: 'MULTIPLE_CHOICE' | 'ESSAY';
      options: string[];
      correctOption: string;
      explanation: string;
      hasAnswerInPdf: boolean;
      solvedByAi: boolean;
    }>;
  }> {
    const autoSolveMissing = params.autoSolveMissing !== false;
    const subjectLabel = params.subjectName || 'Tổng hợp';
    const gradeLabel = params.grade ? `Lớp ${params.grade}` : 'THCS';
    const report = (stage: string, progress: number) => {
      params.onProgress?.(stage, progress);
    };

    // 1. Trích xuất văn bản PDF (lọc marker giả "-- 1 of 6 --", tự động OCR Gemini PDF -> fallback Groq Vision nếu là PDF scan ảnh)
    report(
      'Đang đọc nội dung file PDF (tự động kích hoạt AI OCR nếu là đề scan ảnh)...',
      20,
    );
    const { pages, totalPages, usedOcr } = await extractPdfPagesWithOcrFallback(
      params.fileBuffer,
      params.fileName,
      80,
    );

    const sanitizedPages = pages.map((p) => ({
      pageNumber: p.pageNumber,
      text: sanitizeMathAndMarkdownText(p.text),
    }));

    const fullText = sanitizedPages
      .map((p) => `--- Trang ${p.pageNumber} ---\n${p.text}`)
      .join('\n\n')
      .trim();

    if (!fullText) {
      throw new BadRequestException(
        'Không thể đọc văn bản từ file PDF này (file dạng ảnh scan nhưng chưa có khóa GEMINI_API_KEY hoặc GROQ_API_KEY khả dụng để OCR). Vui lòng kiểm tra cấu hình AI hoặc tải file PDF có văn bản chuẩn.',
      );
    }

    // 2. Tách rạch ròi PHẦN ĐỀ BÀI (bên trên: Trắc nghiệm + Tự luận) và PHẦN ĐÁP ÁN / HƯỚNG DẪN CHẤM (bên dưới)
    const {
      examText,
      answerKeyText,
      hasExplicitAnswerSection,
      examPageNumbers,
      answerPageNumbers,
    } = splitExamAndAnswerSections(sanitizedPages);

    const examPageDesc =
      examPageNumbers.length > 0
        ? `trang ${examPageNumbers[0]}${examPageNumbers.length > 1 ? `-${examPageNumbers[examPageNumbers.length - 1]}` : ''}`
        : `${sanitizedPages.length} trang`;
    const answerPageDesc =
      answerPageNumbers.length > 0
        ? `trang ${answerPageNumbers[0]}${answerPageNumbers.length > 1 ? `-${answerPageNumbers[answerPageNumbers.length - 1]}` : ''}`
        : '';

    report(
      hasExplicitAnswerSection
        ? `Đã tách riêng phần Đề bài (${examPageDesc}) và phần Đáp án/Hướng dẫn chấm (${answerPageDesc})! AI đang trích xuất câu hỏi & đối chiếu đáp án...`
        : usedOcr
          ? `Đã OCR xong ${sanitizedPages.length}/${totalPages} trang PDF scan! AI đang tách câu hỏi & giải đáp án...`
          : `Đã đọc xong ${sanitizedPages.length} trang PDF! AI đang tách câu hỏi & giải đáp án...`,
      50,
    );

    // 3. Chia PHẦN ĐỀ BÀI thành các lô nhỏ cân đối (5-6 câu/lô theo đúng ranh giới Câu/Bài)
    // để JSON đầu ra KHÔNG BAO GIỜ bị cắt cụt trần 4096 tokens và đảm bảo không sót bất kỳ câu nào!
    const isLocal8B = isSelfHostedAiEnabled();
    const chunks = chunkExamQuestionBlocks(
      examText,
      isLocal8B ? 4 : 6,
      isLocal8B ? 2400 : 3500,
    ).slice(0, isLocal8B ? 8 : 10);

    const answerReferenceSnippet = answerKeyText
      ? answerKeyText.slice(0, isLocal8B ? 3500 : 9500)
      : '';

    type ExtractedPdfQuestion = {
      content: string;
      questionType: 'MULTIPLE_CHOICE' | 'ESSAY';
      options: string[];
      correctOption: string;
      explanation: string;
      hasAnswerInPdf: boolean;
      solvedByAi: boolean;
    };

    const resolveLetterOption = (rawAns: string, options: string[]): string => {
      const clean = sanitizeMathAndMarkdownText(rawAns).trim();
      if (!clean || options.length === 0) return clean;
      const exact = options.find(
        (o) => o.trim().toLowerCase() === clean.toLowerCase(),
      );
      if (exact) return exact;
      const letterMatch = clean.match(/^(?:đáp án\s*)?([A-D])(?:[.):\s]|$)/i);
      if (letterMatch) {
        const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
        if (idx >= 0 && idx < options.length) return options[idx];
      }
      if (/^[0-3]$/.test(clean)) {
        const idx = Number(clean);
        if (idx >= 0 && idx < options.length) return options[idx];
      }
      return clean;
    };

    // Tạo bảng tra cứu đáp án nhanh từ phần Đáp án (phục vụ khôi phục câu bị sót hoặc fallback)
    const pdfMcqAnswerMap = new Map<number, string>();
    const answerLookupSource = answerKeyText || fullText;
    for (const m of answerLookupSource.matchAll(
      /\b(\d{1,2})\s*[.-:)]\s*([A-D])\b/g,
    )) {
      pdfMcqAnswerMap.set(Number(m[1]), m[2].toUpperCase());
    }
    const answerRowLines = answerLookupSource
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = 0; i < answerRowLines.length - 1; i++) {
      if (
        /^(?:•\s*)?(?:câu|bài)\b/i.test(answerRowLines[i]) &&
        /đáp\s*án/i.test(answerRowLines[i + 1])
      ) {
        const nums = (answerRowLines[i].match(/\b\d{1,2}\b/g) || []).map(
          Number,
        );
        const letters = (answerRowLines[i + 1].match(/\b[A-D]\b/g) || []).map(
          (ch) => ch.toUpperCase(),
        );
        const pairLen = Math.min(nums.length, letters.length);
        for (let j = 0; j < pairLen; j++) {
          pdfMcqAnswerMap.set(nums[j], letters[j]);
        }
      }
    }

    const parseSingleBlockDeterministic = (
      rawBlockText: string,
      qNum = 0,
    ): ExtractedPdfQuestion | null => {
      const cleanedRaw = stripExamEndMarkers(rawBlockText).trim();
      const withoutPrefix = cleanedRaw
        .replace(
          /^(?:(?:#{1,4}\s*)?(?:\*{1,2})?)(?:Câu|Bài|Question)\s+\d{1,2}\s*(?:\([^)]{1,35}\))?\s*[.:)-]?\s*/i,
          '',
        )
        .trim();

      const explanationSplit = withoutPrefix.split(
        /(?:Lời giải|Hướng dẫn giải|Giải thích)\s*[:.]/i,
      );
      const mainBody = (explanationSplit[0] || '').trim();
      const pdfExplanation = sanitizeMathAndMarkdownText(
        (explanationSplit[1] || '').trim(),
      );

      const inlineAnswerMatch = mainBody.match(
        /(?:^|\n)\s*Đáp\s*án(?:\s+đúng)?\s*[:.]\s*([A-D]|[^\n]+)/i,
      );
      const bodyNoAns = mainBody
        .replace(/(?:^|\n)\s*Đáp\s*án(?:\s+đúng)?\s*[:.]\s*[^\n]+/gi, '')
        .trim();

      const optMatches = Array.from(
        bodyNoAns.matchAll(
          /(?:^|\n|\s{2,})([A-D])[.)]\s+([\s\S]*?)(?=(?:\n|\s{2,})[A-D][.)]\s+|$)/g,
        ),
      );

      let stem = bodyNoAns;
      const options: string[] = [];
      if (optMatches.length >= 2) {
        const firstOptIdx = bodyNoAns.indexOf(optMatches[0][0]);
        if (firstOptIdx > 0) {
          stem = bodyNoAns.slice(0, firstOptIdx).trim();
        }
        for (const om of optMatches.slice(0, 4)) {
          const txt = sanitizeMathAndMarkdownText(
            om[2].replace(/\s+/g, ' ').trim(),
          );
          if (txt) options.push(txt);
        }
      }

      stem = cleanExtractedQuestionContent(stem);
      if (!stem || stem.length < 4) return null;

      const isMcq = options.length >= 2;
      const rawAns =
        inlineAnswerMatch?.[1]?.trim() ||
        (isMcq && qNum ? pdfMcqAnswerMap.get(qNum) || '' : '');
      const resolvedCorrect = isMcq
        ? resolveLetterOption(rawAns, options)
        : sanitizeMathAndMarkdownText(rawAns);
      const hasAnswerInPdf = Boolean(resolvedCorrect);

      return {
        content: stem,
        questionType: isMcq ? 'MULTIPLE_CHOICE' : 'ESSAY',
        options: isMcq ? options : [],
        correctOption: resolvedCorrect,
        explanation: pdfExplanation,
        hasAnswerInPdf,
        solvedByAi: false,
      };
    };

    const isBlockMatchedInList = (
      blockText: string,
      extractedList: ExtractedPdfQuestion[],
    ): boolean => {
      const candidate = parseSingleBlockDeterministic(blockText);
      const candidateStem = candidate?.content || blockText;
      const candidateKey = buildQuestionCanonicalKey(candidateStem);
      if (!candidateKey) return true;

      const candidateTokens = candidateKey
        .split(/\s+/)
        .filter((w) => w.length >= 2);
      if (candidateTokens.length === 0) return true;

      return extractedList.some((item) => {
        const itemKey = buildQuestionCanonicalKey(item.content);
        if (!itemKey) return false;
        if (
          itemKey === candidateKey ||
          itemKey.includes(candidateKey.slice(0, 36)) ||
          candidateKey.includes(itemKey.slice(0, 36))
        ) {
          return true;
        }
        const itemTokenSet = new Set(itemKey.split(/\s+/));
        const hitCount = candidateTokens.filter((t) =>
          itemTokenSet.has(t),
        ).length;
        return hitCount / candidateTokens.length >= 0.45;
      });
    };

    const isThinOrMissingExplanation = (exp: string): boolean => {
      const clean = exp.trim();
      if (!clean || clean.length < 35) return true;
      if (
        /^(?:đáp\s*án|chọn|theo\s+(?:bảng\s+)?đáp\s*án|kết\s+quả)(?:\s+đúng)?(?:\s+là)?\s*[:.]?\s*[A-D0-9\s.,/-]{0,18}\.?$/i.test(
          clean,
        )
      ) {
        return true;
      }
      return false;
    };

    const parseChunkWithLlm = async (
      chunk: (typeof chunks)[number],
    ): Promise<ExtractedPdfQuestion[]> => {
      const expectedLabels = chunk.blocks.map((b) => b.label);
      const expectedCountLine =
        expectedLabels.length > 0
          ? `CHÚ Ý QUAN TRỌNG: Khối <PHAN_DE_BAI> dưới đây có ĐÚNG ${expectedLabels.length} câu/bài cần trích xuất ĐẦY ĐỦ 100%, TUYỆT ĐỐI KHÔNG BỎ SÓT BẤT KỲ CÂU NÀO (kể cả câu hỏi có hình vẽ/bảng biểu hay câu cuối cùng): [${expectedLabels.join(', ')}].`
          : `Hãy trích xuất ĐẦY ĐỦ 100% mọi câu hỏi có trong <PHAN_DE_BAI>, tuyệt đối không bỏ sót câu nào.`;

      const answerSectionBlock = answerReferenceSnippet
        ? [
            `<PHAN_DAP_AN_VA_HUONG_DAN_CHAM>`,
            answerReferenceSnippet,
            `</PHAN_DAP_AN_VA_HUONG_DAN_CHAM>`,
          ].join('\n')
        : `<PHAN_DAP_AN_VA_HUONG_DAN_CHAM>(File PDF này không có mục Đáp án tách riêng ở cuối; kiểm tra xem đáp án có in ngay trong đề hay không, nếu chưa có thì AI tự giải chi tiết.)</PHAN_DAP_AN_VA_HUONG_DAN_CHAM>`;

      const prompt = [
        `Bạn là chuyên gia số hóa đề kiểm tra và giáo viên giỏi môn ${subjectLabel} (${gradeLabel}) chương trình GDPT 2018 Việt Nam.`,
        `Hệ thống đã tách riêng file PDF "${params.fileName}" thành 2 khối: <PHAN_DE_BAI> (một phần câu hỏi thi) và <PHAN_DAP_AN_VA_HUONG_DAN_CHAM> (bảng đáp án / biểu điểm chấm ở cuối đề).`,
        expectedCountLine,
        ``,
        `QUY TẮC BẮT BUỘC:`,
        `1. CHỈ TRÍCH XUẤT CÂU HỎI TỪ <PHAN_DE_BAI> theo đúng thứ tự. Tuyệt đối KHÔNG tạo câu hỏi mới từ <PHAN_DAP_AN_VA_HUONG_DAN_CHAM>, KHÔNG kèm dòng "----HẾT----". Khối <PHAN_DAP_AN_VA_HUONG_DAN_CHAM> CHỈ dùng để tra cứu đáp án chuẩn & lời giải (chú ý đôi khi đề ghi "Câu 6" ở cuối Tự luận còn bảng chấm ghi "Bài 4" — đối chiếu theo nội dung bài toán!).`,
        `2. NHẬN DIỆN ĐẦY ĐỦ 4 DẠNG CÂU HỎI ĐỀ THI VIỆT NAM:`,
        `   - Trắc nghiệm 4 lựa chọn (Phần I): "questionType": "MULTIPLE_CHOICE", tách sạch 4 phương án vào "options" (bỏ "A.", "B.", "C.", "D.").`,
        `   - Trắc nghiệm Đúng/Sai (Phần II, mệnh đề a, b, c, d): "questionType": "ESSAY", "options": [], giữ đủ dữ kiện và các ý a), b), c), d) bằng \\n; ghi kết quả Đúng/Sai vào "correctOption" (VD: "a) Sai; b) Sai; c) Đúng; d) Đúng").`,
        `   - Trả lời ngắn (Phần III): "questionType": "ESSAY", "options": [], ghi đáp số chuẩn ngắn gọn vào "correctOption".`,
        `   - Tự luận (B. TỰ LUẬN: Bài 1, Bài 2, Bài 3, Câu 6...): "questionType": "ESSAY", "options": [], giữ đủ các ý nhỏ a), b), c), d) bằng \\n trong "content"; ghi kết quả tóm tắt các ý vào "correctOption" và lời giải đầy đủ từng bước vào "explanation".`,
        `3. GHÉP ĐÁP ÁN CHUẨN TỪ PDF & GIẢI CHI TIẾT 100% BẰNG TIẾNG VIỆT:`,
        `   - Nếu câu hỏi có đáp án trong <PHAN_DAP_AN_VA_HUONG_DAN_CHAM> hoặc in ngay trong đề: đặt "hasAnswerInPdf": true và BẮT BUỘC lấy CHÍNH XÁC đáp án/số liệu từ PDF vào "correctOption" (với Trắc nghiệm, đổi chữ cái A/B/C/D sang NỘI DUNG đầy đủ của phương án đúng!).`,
        `   - Nếu PDF đã có lời giải chi tiết (như phần Tự luận) thì trình bày lại sạch đẹp từng bước bằng tiếng Việt vào "explanation".`,
        autoSolveMissing
          ? `   - Nếu PDF chỉ có chữ cái đáp án (VD: 1-A, 2-C...) mà chưa có lời giải chi tiết: GIỮ NGUYÊN đáp án chuẩn từ PDF ở "correctOption" VÀ tự viết lời giải chi tiết từng bước (Công thức -> Bước 1 -> Bước 2 -> Kết luận) vào "explanation".`
          : `   - Nếu PDF không có lời giải chi tiết, giữ trống "explanation".`,
        autoSolveMissing
          ? `   - Nếu câu hỏi HOÀN TOÀN CHƯA có đáp án trong PDF: đặt "hasAnswerInPdf": false, AI tự giải chính xác để điền "correctOption" và "explanation" từng bước bằng tiếng Việt.`
          : `   - Nếu câu hỏi chưa có đáp án trong PDF: đặt "hasAnswerInPdf": false, để trống "correctOption" và "explanation".`,
        `4. TUYỆT ĐỐI CẤM LATEX ($) & THẺ ẢNH GIẢ & TIẾNG ANH THỪA:`,
        `   - KHÔNG dùng dấu $, $$, \\frac, \\sqrt, \\cdot, ![...](image), | :--- |. Dùng Unicode: 1/2, (-3)/4, 3², 3²⁰²³, ×, ·, ÷, √, °, ∠ABC, ⇒, ⇔, ≤, ≥, ≠, ℕ, ℤ.`,
        `   - Viết 100% bằng TIẾNG VIỆT chuẩn sư phạm (trừ khi môn là Tiếng Anh).`,
        `5. CHỈ trả về duy nhất một MẢNG JSON hợp lệ (không thêm văn bản ngoài JSON):`,
        `[{"content": "...", "questionType": "MULTIPLE_CHOICE", "options": ["...", "...", "...", "..."], "correctOption": "...", "explanation": "Công thức: ... Bước 1: ... Bước 2: ...", "hasAnswerInPdf": true}]`,
        ``,
        `<PHAN_DE_BAI>`,
        chunk.text,
        `</PHAN_DE_BAI>`,
        ``,
        answerSectionBlock,
      ].join('\n');

      const response = await Promise.race([
        this.llm.invoke([
          {
            role: 'system',
            content:
              'Bạn là hệ thống tách đề thi PDF (Trắc nghiệm + Tự luận), ghép đáp án chuẩn từ Hướng dẫn chấm và viết lời giải sư phạm chi tiết 100% tiếng Việt bằng Unicode (tuyệt đối không dùng dấu $ hay LaTeX). Không được bỏ sót bất kỳ câu hỏi nào. Chỉ trả về một mảng JSON hợp lệ.',
          },
          { role: 'user', content: prompt },
        ]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('PDF_PARSE_TIMEOUT')), 75_000),
        ),
      ]);

      const rawStr =
        typeof response.content === 'string'
          ? response.content
          : Array.isArray(response.content)
            ? response.content.map((c) => c.text || '').join('')
            : '';

      const parsedItems = parseJsonArrayResilient(rawStr);
      const chunkResults: ExtractedPdfQuestion[] = [];
      const localSeen = new Set<string>();

      for (const item of parsedItems) {
        const rawContent = cleanExtractedQuestionContent(
          cleanStackedQuestionTags(String(item.content || '').trim()).replace(
            /^(?:Câu|Bài|Question)\s+\d{1,2}\s*(?:\([^)]{1,35}\))?\s*[.:)-]\s*/i,
            '',
          ),
        );
        if (!rawContent || rawContent.length < 4) continue;
        const key = buildQuestionCanonicalKey(rawContent);
        if (key && localSeen.has(key)) continue;

        const cleanOptions: string[] = Array.isArray(item.options)
          ? item.options
              .map((o: unknown) =>
                sanitizeMathAndMarkdownText(
                  String(o || '')
                    .replace(/^[A-Da-d][.):-]\s*/i, '')
                    .trim(),
                ),
              )
              .filter(Boolean)
          : [];
        const isMcq = cleanOptions.length >= 2;
        const hasAnswerInPdf = Boolean(item.hasAnswerInPdf);
        const rawCorrect = sanitizeMathAndMarkdownText(
          String(item.correctOption || '').trim(),
        );
        const resolvedCorrect = isMcq
          ? resolveLetterOption(rawCorrect, cleanOptions)
          : rawCorrect;
        const explanation = sanitizeMathAndMarkdownText(
          String(item.explanation || '').trim(),
        );

        if (key) localSeen.add(key);
        chunkResults.push({
          content: rawContent,
          questionType: isMcq ? 'MULTIPLE_CHOICE' : 'ESSAY',
          options: isMcq ? cleanOptions : [],
          correctOption: resolvedCorrect,
          explanation,
          hasAnswerInPdf,
          solvedByAi: !hasAnswerInPdf && Boolean(resolvedCorrect),
        });
      }

      // KIỂM CHỨNG & KHÔI PHỤC TỰ ĐỘNG CÂU HỎI BỊ SÓT:
      // Đối chiếu từng khối câu hỏi gốc trong chunk.blocks — nếu LLM lỡ bỏ sót câu nào (VD: câu có hình vẽ), lập tức khôi phục đầy đủ!
      if (chunk.blocks.length > 0) {
        const recoveredInOrder: ExtractedPdfQuestion[] = [];
        const usedExtracted = new Set<number>();

        for (const blk of chunk.blocks) {
          const matchIdx = chunkResults.findIndex(
            (q, qIdx) =>
              !usedExtracted.has(qIdx) &&
              isBlockMatchedInList(blk.rawText, [q]),
          );
          if (matchIdx >= 0) {
            usedExtracted.add(matchIdx);
            recoveredInOrder.push(chunkResults[matchIdx]);
          } else {
            const recovered = parseSingleBlockDeterministic(
              blk.rawText,
              blk.number,
            );
            if (recovered) {
              recoveredInOrder.push(recovered);
            }
          }
        }

        // Giữ thêm bất kỳ câu hợp lệ nào LLM tách được ngoài danh sách (phòng trường hợp 1 block gộp 2 câu)
        chunkResults.forEach((q, qIdx) => {
          if (!usedExtracted.has(qIdx)) {
            recoveredInOrder.push(q);
          }
        });

        return recoveredInOrder;
      }

      return chunkResults;
    };

    // Chạy trích xuất song song có kiểm soát (concurrency = 2 trên Groq/Gemini, 1 trên Qwen3-8B) vẫn giữ đúng thứ tự đề thi
    const chunkOutputs: ExtractedPdfQuestion[][] = new Array<
      ExtractedPdfQuestion[]
    >(chunks.length);
    const parseConcurrency = isLocal8B ? 1 : 2;
    let chunkCursor = 0;

    await Promise.all(
      Array.from(
        { length: Math.min(parseConcurrency, Math.max(1, chunks.length)) },
        async () => {
          while (chunkCursor < chunks.length) {
            const idx = chunkCursor++;
            const chunk = chunks[idx];
            try {
              const items = await parseChunkWithLlm(chunk);
              if (items.length > 0) {
                chunkOutputs[idx] = items;
              } else {
                chunkOutputs[idx] = chunk.blocks
                  .map((b) =>
                    parseSingleBlockDeterministic(b.rawText, b.number),
                  )
                  .filter((q): q is ExtractedPdfQuestion => q !== null);
              }
            } catch {
              chunkOutputs[idx] = chunk.blocks
                .map((b) => parseSingleBlockDeterministic(b.rawText, b.number))
                .filter((q): q is ExtractedPdfQuestion => q !== null);
            }
          }
        },
      ),
    );

    const extractedQuestions: ExtractedPdfQuestion[] = [];
    const seenKeys = new Set<string>();
    for (const group of chunkOutputs) {
      for (const q of group || []) {
        const key = buildQuestionCanonicalKey(q.content);
        if (key && seenKeys.has(key)) continue;
        if (key) seenKeys.add(key);
        extractedQuestions.push(q);
      }
    }

    // 4. Fallback cuối cùng nếu toàn bộ chunk đều trống (file PDF có định dạng lạ không bắt được theo lô)
    if (extractedQuestions.length === 0) {
      const blocks = examText
        .split(
          /(?=(?:^|\n)\s*(?:(?:#{1,4}\s*)?(?:\*{1,2})?)(?:Câu|Bài|Question)\s+\d{1,2}\b(?:\s*\([^)]{1,35}\))?(?:\s*[.:)-]|(?=\s*\()))/gi,
        )
        .map((b) => b.trim())
        .filter((b) =>
          /^(?:(?:#{1,4}\s*)?(?:\*{1,2})?)(?:Câu|Bài|Question)\s+\d+/i.test(b),
        );

      for (const block of blocks.slice(0, 50)) {
        const numMatch = block.match(/(?:Câu|Bài|Question)\s+(\d{1,2})/i);
        const qNum = numMatch ? Number(numMatch[1]) : 0;
        const parsed = parseSingleBlockDeterministic(block, qNum);
        if (!parsed) continue;
        const key = buildQuestionCanonicalKey(parsed.content);
        if (key && seenKeys.has(key)) continue;
        if (key) seenKeys.add(key);
        extractedQuestions.push(parsed);
      }
    }

    if (extractedQuestions.length === 0) {
      throw new BadRequestException(
        'Không nhận diện được câu hỏi nào trong file PDF. Vui lòng kiểm tra cấu trúc đề thi (VD: "Câu 1: ... A. ... B. ... C. ... D. ...").',
      );
    }

    // 5. Nếu bật autoSolveMissing và vẫn còn câu chưa có đáp án HOẶC chưa có lời giải chi tiết từng bước
    // -> Giải bổ sung theo lô bằng ID chuỗi cố định ("Q1", "Q2"...) để TUYỆT ĐỐI KHÔNG BAO GIỜ lệch/trượt đáp án giữa các câu,
    //    đồng thời truyền kèm <PHAN_DAP_AN_VA_HUONG_DAN_CHAM> để đối chiếu chính xác 100% số liệu trong PDF!
    if (autoSolveMissing) {
      const missingIndices: number[] = [];
      extractedQuestions.forEach((q, idx) => {
        if (
          !q.correctOption.trim() ||
          isThinOrMissingExplanation(q.explanation)
        ) {
          missingIndices.push(idx);
        }
      });

      if (missingIndices.length > 0) {
        report(
          `AI đang hoàn thiện đáp án & lời giải chi tiết từng bước cho ${missingIndices.length} câu hỏi...`,
          80,
        );
        const batchSize = isLocal8B ? 4 : 6;
        const limitedMissing = missingIndices.slice(0, 30);

        for (
          let bStart = 0;
          bStart < limitedMissing.length;
          bStart += batchSize
        ) {
          const chunkIndices = limitedMissing.slice(bStart, bStart + batchSize);
          try {
            const answerRefForBatch = answerReferenceSnippet
              ? `\n<PHAN_DAP_AN_VA_HUONG_DAN_CHAM_PDF>\n${answerReferenceSnippet}\n</PHAN_DAP_AN_VA_HUONG_DAN_CHAM_PDF>\n`
              : '';

            const batchPrompt = [
              `Bạn là giáo viên giỏi môn ${subjectLabel} (${gradeLabel}) Việt Nam.`,
              `Hãy giải chi tiết các câu hỏi sau để AI chấm bài và sửa lỗi cặn kẽ khi học sinh làm sai.`,
              `QUY TẮC BẮT BUỘC:`,
              `1. Mỗi câu hỏi có mã định danh cố định "Q1", "Q2", ... BẮT BUỘC trả đúng trường "id" khớp chính xác với mã câu đó để KHÔNG BAO GIỜ bị lệch đáp án sang câu khác!`,
              `2. Nếu câu nào có dòng "[Đáp án chuẩn từ PDF đã khóa: ...]" HOẶC có đáp án trong <PHAN_DAP_AN_VA_HUONG_DAN_CHAM_PDF> thì BẮT BUỘC giữ đúng đáp án/số liệu chuẩn từ PDF (đặt "matchedFromPdf": true) và viết lời giải chi tiết từng bước dẫn tới đúng kết quả đó.`,
              `3. Viết 100% bằng TIẾNG VIỆT chuẩn sư phạm (trừ khi môn là Tiếng Anh). TUYỆT ĐỐI KHÔNG dùng dấu $ hay LaTeX (\\frac, \\sqrt, \\cdot). Dùng Unicode (1/2, (-3)/4, ², ³, √, ×, ·, ≥, ≤, ⇒, ∠, °).`,
              `4. CHỈ trả về MẢNG JSON hợp lệ (KHÔNG thêm văn bản ngoài JSON):`,
              `[{"id": "Q1", "matchedFromPdf": true, "correctOption": "Nội dung đầy đủ đáp án đúng (hoặc kết quả chuẩn với tự luận)", "explanation": "Công thức: ... Bước 1: ... Bước 2: ... Kết luận: ..."}]`,
              answerRefForBatch,
              ...chunkIndices.map((origIdx, localIdx) => {
                const item = extractedQuestions[origIdx];
                const qId = `Q${localIdx + 1}`;
                const optsStr =
                  item.options.length > 0
                    ? item.options
                        .map(
                          (o, oi) => `  ${String.fromCharCode(65 + oi)}. ${o}`,
                        )
                        .join('\n')
                    : '  (Câu hỏi tự luận / trả lời ngắn)';
                const lockedLine = item.correctOption.trim()
                  ? `\n  [Đáp án chuẩn từ PDF đã khóa: "${item.correctOption.trim()}"]`
                  : '';
                return `[ID=${qId}] ${item.content}\n${optsStr}${lockedLine}`;
              }),
            ].join('\n');

            const resp = await Promise.race([
              this.llm.invoke([
                {
                  role: 'system',
                  content:
                    'Bạn là trợ lý giáo viên giải đề chính xác 100% tiếng Việt, dùng ký hiệu toán học Unicode (tuyệt đối không dùng dấu $ hay LaTeX). Bắt buộc trả đúng trường "id" ("Q1", "Q2"...) tương ứng từng câu hỏi. Chỉ trả về một mảng JSON hợp lệ.',
                },
                { role: 'user', content: batchPrompt },
              ]),
              new Promise<never>((_, reject) =>
                setTimeout(
                  () => reject(new Error('BATCH_SOLVE_TIMEOUT')),
                  45_000,
                ),
              ),
            ]);

            const rawText =
              typeof resp.content === 'string'
                ? resp.content
                : Array.isArray(resp.content)
                  ? resp.content.map((c) => c.text || '').join('')
                  : '';
            const parsedArr = parseJsonArrayResilient(rawText);
            if (parsedArr.length > 0) {
              const hasAnyStringId = parsedArr.some(
                (p) => typeof p?.id === 'string' && /^Q\d+$/i.test(p.id.trim()),
              );

              chunkIndices.forEach((origIdx, localIdx) => {
                const expectedId = `Q${localIdx + 1}`;
                const matched = hasAnyStringId
                  ? parsedArr.find(
                      (p) =>
                        typeof p?.id === 'string' &&
                        p.id.trim().toUpperCase() === expectedId,
                    )
                  : parsedArr.length === chunkIndices.length
                    ? parsedArr[localIdx]
                    : undefined;
                if (!matched) return;
                const target = extractedQuestions[origIdx];
                const rawAns = sanitizeMathAndMarkdownText(
                  String(
                    matched.correctOption || matched.correctAnswer || '',
                  ).trim(),
                );
                const resolvedAns =
                  target.options.length > 0
                    ? resolveLetterOption(rawAns, target.options)
                    : rawAns;
                const exp = sanitizeMathAndMarkdownText(
                  String(matched.explanation || '').trim(),
                );
                const matchedFromPdf = Boolean(
                  matched.matchedFromPdf && hasExplicitAnswerSection,
                );
                if (!target.correctOption.trim() && resolvedAns) {
                  target.correctOption = resolvedAns;
                  if (matchedFromPdf) {
                    target.hasAnswerInPdf = true;
                  } else {
                    target.solvedByAi = true;
                  }
                }
                if (isThinOrMissingExplanation(target.explanation) && exp) {
                  target.explanation = exp;
                  if (!target.hasAnswerInPdf && !matchedFromPdf) {
                    target.solvedByAi = true;
                  }
                }
              });
            }
          } catch {
            // Non-fatal: keep partial results so teacher can still inspect & click "AI giải câu còn trống"
          }
        }
      }
    }

    report('Hoàn tất phân tích đề kiểm tra!', 100);

    const baseTitle = params.fileName
      .replace(/\.pdf$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim();

    const answeredFromPdfCount = extractedQuestions.filter(
      (q) => q.hasAnswerInPdf,
    ).length;
    const solvedByAiCount = extractedQuestions.filter(
      (q) => q.solvedByAi,
    ).length;

    return {
      fileName: params.fileName,
      suggestedTitle: baseTitle
        ? `Đề kiểm tra: ${baseTitle}`
        : `Đề kiểm tra ${subjectLabel} (${gradeLabel})`,
      totalPages,
      usedOcr,
      hasExplicitAnswerSection,
      examPageCount: examPageNumbers.length || sanitizedPages.length,
      answerPageCount: answerPageNumbers.length,
      extractedCount: extractedQuestions.length,
      answeredFromPdfCount,
      solvedByAiCount,
      questions: extractedQuestions,
    };
  }

  /**
   * AI chấm bài tự luận thông minh (nhận diện đúng/sai theo ngữ nghĩa, phân tích lỗi sai & hướng dẫn sửa).
   */
  private async gradeEssayWithAi(params: {
    subjectName: string;
    grade?: number | null;
    questionContent: string;
    referenceAnswer: string;
    referenceExplanation?: string | null;
    studentAnswer: string;
  }): Promise<{
    isCorrect: boolean;
    errorAnalysis: string | null;
    correction: string | null;
    formulas: string[];
    correctionSteps: string[];
    rememberTip: string | null;
  } | null> {
    try {
      const prompt = [
        `Bạn là giáo viên chấm bài môn ${params.subjectName}${params.grade ? ` (Lớp ${params.grade})` : ''}.`,
        `Đề bài: ${params.questionContent}`,
        `Đáp án tham khảo: ${params.referenceAnswer}`,
        params.referenceExplanation
          ? `Hướng dẫn giải chuẩn: ${params.referenceExplanation}`
          : '',
        `Bài làm của học sinh: ${params.studentAnswer}`,
        `Hãy đánh giá bài làm của học sinh là ĐÚNG hay SAI về mặt kiến thức/kết quả (chấp nhận cách diễn đạt khác nhưng đúng bản chất). Dùng ký hiệu toán/khoa học Unicode trực quan (², ³, ₁, ₂, ×, ·, √, ≥, ≤, ⇒), KHÔNG dùng LaTeX.`,
        `CHỈ trả về một đối tượng JSON hợp lệ:`,
        `{"isCorrect": true/false, "errorAnalysis": "Nếu sai, chỉ rõ cụ thể học sinh sai ở đâu (sai dấu, nhầm công thức, quên đổi đơn vị, thiếu ý nào...); nếu đúng để null", "formulas": ["Công thức hoặc cấu trúc ngữ pháp áp dụng nếu có, không có thì mảng rỗng []"], "correctionSteps": ["Bước 1...", "Bước 2...", "Kết luận..."], "correction": "Tóm tắt lời giải đúng ngắn gọn; nếu đúng để null", "rememberTip": "1 câu mẹo ghi nhớ ngắn gọn để lần sau không sai lại; nếu đúng để null"}`,
      ]
        .filter(Boolean)
        .join('\n');

      const controller = new AbortController();
      const timeoutMs = 15_000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let aiResp: { content: unknown };
      try {
        aiResp = await Promise.race([
          (
            this.llm.invoke as (
              input: unknown,
              opts?: { signal?: AbortSignal; timeoutMs?: number },
            ) => Promise<{ content: unknown }>
          )(
            [
              {
                role: 'system',
                content:
                  'Bạn là hệ thống chấm bài tự luận công tâm, chi tiết và chính xác cho học sinh Việt Nam. Chỉ trả về một đối tượng JSON hợp lệ bằng tiếng Việt, không kèm văn bản thừa.',
              },
              { role: 'user', content: prompt },
            ],
            { signal: controller.signal, timeoutMs },
          ),
          new Promise<never>((_, reject) =>
            setTimeout(() => {
              controller.abort();
              reject(new Error('AI_GRADE_TIMEOUT'));
            }, timeoutMs),
          ),
        ]);
      } finally {
        clearTimeout(timer);
      }

      const rawText = stripReasoningBlocks(
        typeof aiResp.content === 'string'
          ? aiResp.content
          : Array.isArray(aiResp.content)
            ? aiResp.content.map((c) => c.text || '').join('')
            : '',
      );
      const balanced = extractBalancedJson(rawText);
      if (!balanced.startsWith('{')) return null;

      const parsed = JSON.parse(balanced);
      if (typeof parsed.isCorrect !== 'boolean') return null;

      if (parsed.isCorrect) {
        return {
          isCorrect: true,
          errorAnalysis: null,
          correction: null,
          formulas: [],
          correctionSteps: [],
          rememberTip: null,
        };
      }

      const rawCorrection =
        String(parsed.correction || '').trim() ||
        params.referenceExplanation ||
        params.referenceAnswer;
      const aiFormulas: string[] = Array.isArray(parsed.formulas)
        ? parsed.formulas
            .map((f: unknown) => String(f || '').trim())
            .filter(Boolean)
        : [];
      const fallbackFormulaInfo = extractFormulasAndRules({
        questionContent: params.questionContent,
        explanation: `${params.referenceExplanation || ''}\n${rawCorrection}`,
        correctOption: params.referenceAnswer,
        subjectName: params.subjectName,
      });
      const formulas =
        aiFormulas.length > 0 ? aiFormulas : fallbackFormulaInfo.formulas;

      const aiSteps: string[] = Array.isArray(parsed.correctionSteps)
        ? parsed.correctionSteps
            .map((s: unknown) => String(s || '').trim())
            .filter(Boolean)
        : [];
      const fallbackSteps = extractCorrectionSteps({
        explanation: rawCorrection,
        correctOption: params.referenceAnswer,
        isEssay: true,
      });
      const correctionSteps =
        aiSteps.length > 0 ? aiSteps : fallbackSteps.steps;

      const rememberTip =
        String(parsed.rememberTip || '').trim() ||
        fallbackSteps.explicitTip ||
        fallbackFormulaInfo.catalogTip ||
        null;

      return {
        isCorrect: false,
        errorAnalysis: sanitizeMathAndMarkdownText(
          String(parsed.errorAnalysis || '').trim() ||
            'Bài làm chưa chính xác so với yêu cầu đề bài.',
        ),
        correction: sanitizeMathAndMarkdownText(
          correctionSteps.length > 0
            ? correctionSteps.map((s, i) => `Bước ${i + 1}: ${s}`).join('\n')
            : rawCorrection,
        ),
        formulas: formulas.map((f) => sanitizeMathAndMarkdownText(f)),
        correctionSteps: correctionSteps.map((s) =>
          sanitizeMathAndMarkdownText(s),
        ),
        rememberTip: rememberTip
          ? sanitizeMathAndMarkdownText(rememberTip)
          : null,
      };
    } catch {
      return null;
    }
  }

  /**
   * Chấm điểm bài thi (cả Trắc nghiệm & Tự luận), lưu kết quả vào lịch sử đã làm,
   * và tuân thủ quy tắc:
   * - Câu nào ĐÚNG thì thôi (không hiện phần sửa lỗi rườm rà).
   * - Câu nào SAI thì chỉ rõ lỗi sai của học sinh (errorAnalysis) và hướng dẫn sửa lại (correction).
   */
  async submitQuiz(quizId: string, userId: string, dto: SubmitQuizDto) {
    const [quiz, student] = await Promise.all([
      this.prisma.quiz.findUnique({
        where: { id: quizId },
        include: { questions: true, subject: true },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          role: true,
          schoolId: true,
          grade: true,
          classEnrollments: {
            where: { status: 'ACTIVE' },
            take: 1,
            include: { class: { select: { grade: true } } },
          },
        },
      }),
    ]);

    if (!quiz) {
      throw new NotFoundException('Không tìm thấy bài kiểm tra.');
    }

    // BR-QUIZ-001: Only PUBLISHED or ASSIGNED quizzes may be submitted
    if (quiz.status === 'DRAFT' || quiz.status === 'CLOSED') {
      throw new ForbiddenException(
        'Bài kiểm tra này hiện chưa mở hoặc đã đóng nên không thể nộp bài.',
      );
    }

    if (
      student &&
      student.role !== Role.ADMIN &&
      student.schoolId &&
      quiz.schoolId &&
      student.schoolId !== quiz.schoolId
    ) {
      throw new ForbiddenException(
        'Không có quyền nộp bài kiểm tra của trường học khác.',
      );
    }

    if (student?.role === Role.STUDENT && quiz.grade) {
      const studentGrade =
        student.classEnrollments?.[0]?.class?.grade ?? student.grade;
      if (typeof studentGrade === 'number' && studentGrade !== quiz.grade) {
        throw new ForbiddenException(
          `Bài kiểm tra này dành cho Khối ${quiz.grade}, không thuộc khối lớp hiện tại của bạn.`,
        );
      }
    }

    // Idempotency Check BEFORE grading (BR-QUIZ-002) + Ownership Check (BR-USER-001)
    if (dto.attemptId) {
      const existingAttempt = await this.prisma.quizAttempt.findUnique({
        where: { id: dto.attemptId },
      });
      if (existingAttempt) {
        if (
          existingAttempt.userId !== userId ||
          existingAttempt.quizId !== quizId
        ) {
          throw new ForbiddenException(
            'Mã lượt làm bài không thuộc về tài khoản hoặc bài kiểm tra này.',
          );
        }
        const storedResults = Array.isArray(existingAttempt.answers)
          ? existingAttempt.answers
          : [];
        const storedCorrect = Math.round(
          (existingAttempt.score / 100) * existingAttempt.totalQuestions,
        );
        return {
          attemptId: existingAttempt.id,
          quizId: quiz.id,
          quizTitle: quiz.title,
          subjectId: quiz.subjectId || null,
          subjectName: quiz.subject?.name || 'Tổng hợp',
          score: storedCorrect,
          normalizedScore: existingAttempt.score,
          totalQuestions: existingAttempt.totalQuestions,
          xpEarned: 0,
          isPassed: existingAttempt.score >= 50,
          isGraduation: quiz.isGraduation,
          completedAt: existingAttempt.completedAt,
          questionResults: storedResults,
        };
      }
    }

    // Check prior completion on this quiz to prevent infinite XP / level farming (BR-XP-001)
    const priorAttemptCount = await this.prisma.quizAttempt.count({
      where: { quizId, userId },
    });
    const isFirstSubmission = priorAttemptCount === 0;

    let rawCorrectCount = 0;
    const totalQuestions = quiz.questions.length;
    const subjectName = quiz.subject?.name || 'Tổng hợp';

    // Chuẩn bị chấm nhanh toàn bộ câu hỏi và thu thập danh sách câu Tự luận cần AI chấm
    const evaluatedList = quiz.questions.map((question, idx) => {
      const userAnswerObj = (dto.answers || []).find(
        (a) => a.questionId === question.id,
      );
      const rawUserAnswerRaw =
        userAnswerObj?.textAnswer?.trim() ||
        userAnswerObj?.selectedOption?.trim() ||
        null;
      const rawUserAnswer = rawUserAnswerRaw
        ? sanitizeMathAndMarkdownText(rawUserAnswerRaw)
        : null;
      const parsedOptions = this.parseOptionsArray(question.options).map((o) =>
        sanitizeMathAndMarkdownText(o),
      );
      const cleanedContent = cleanExtractedQuestionContent(
        cleanStackedQuestionTags(question.content),
      );
      const sanitizedCorrectOption = sanitizeMathAndMarkdownText(
        String(question.correctOption || ''),
      );
      const sanitizedExplanation = question.explanation
        ? sanitizeMathAndMarkdownText(String(question.explanation))
        : null;
      const evalResult = evaluateAndCorrectQuestion({
        questionContent: cleanedContent,
        options: parsedOptions,
        correctOption: sanitizedCorrectOption,
        explanation: sanitizedExplanation,
        userAnswer: rawUserAnswer,
        subjectName,
      });
      return {
        idx,
        question,
        rawUserAnswer,
        parsedOptions,
        cleanedContent,
        sanitizedCorrectOption,
        sanitizedExplanation,
        evalResult,
      };
    });

    // Chấm tự luận có kiểm soát đồng thời & ngân sách thời gian tối đa 42s (chống timeout Render / treo Colab)
    const essayItems = evaluatedList.filter(
      (item) => item.parsedOptions.length === 0 && Boolean(item.rawUserAnswer),
    );
    const essayDeadline = Date.now() + 42_000;
    const essayConcurrency = isSelfHostedAiEnabled() ? 1 : 3;
    let essayCursor = 0;

    const runEssayWorker = async () => {
      while (essayCursor < essayItems.length) {
        if (Date.now() >= essayDeadline) break;
        const current = essayItems[essayCursor++];
        const aiGrade = await this.gradeEssayWithAi({
          subjectName,
          grade: quiz.grade,
          questionContent: current.cleanedContent,
          referenceAnswer: current.sanitizedCorrectOption,
          referenceExplanation: current.sanitizedExplanation,
          studentAnswer: current.rawUserAnswer!,
        });
        if (aiGrade) {
          current.evalResult = {
            ...current.evalResult,
            isCorrect: aiGrade.isCorrect,
            errorAnalysis: aiGrade.errorAnalysis,
            correction: aiGrade.correction,
            formulas: aiGrade.formulas,
            correctionSteps: aiGrade.correctionSteps,
            rememberTip: aiGrade.rememberTip,
          };
        }
      }
    };

    if (essayItems.length > 0) {
      await Promise.all(
        Array.from(
          { length: Math.min(essayConcurrency, essayItems.length) },
          () => runEssayWorker(),
        ),
      );
    }

    const questionResults = evaluatedList.map((item) => {
      const {
        idx,
        question,
        rawUserAnswer,
        parsedOptions,
        cleanedContent,
        sanitizedCorrectOption,
        sanitizedExplanation,
      } = item;
      const { evalResult } = item;
      if (evalResult.isCorrect) {
        rawCorrectCount++;
      }

      return {
        questionNumber: idx + 1,
        questionId: question.id,
        questionContent: cleanedContent,
        questionType: evalResult.questionType,
        difficulty: this.detectDifficultyFromContent(cleanedContent),
        options: parsedOptions,
        selectedOption: rawUserAnswer,
        correctOption: sanitizedCorrectOption,
        isCorrect: evalResult.isCorrect,
        // Câu nào đúng thì thôi (errorAnalysis & correction = null); câu nào sai thì chỉ rõ lỗi sai, công thức và các bước sửa chi tiết
        errorAnalysis: evalResult.isCorrect ? null : evalResult.errorAnalysis,
        correction: evalResult.isCorrect ? null : evalResult.correction,
        formulas: evalResult.isCorrect ? [] : evalResult.formulas,
        correctionSteps: evalResult.isCorrect ? [] : evalResult.correctionSteps,
        rememberTip: evalResult.isCorrect ? null : evalResult.rememberTip,
        explanation: evalResult.isCorrect ? null : sanitizedExplanation,
      };
    });

    const percentage =
      totalQuestions > 0 ? rawCorrectCount / totalQuestions : 0;
    const normalizedScore = Math.round(percentage * 100);

    let attempt: { id: string; completedAt: Date | null };
    try {
      attempt = await this.prisma.quizAttempt.create({
        data: {
          ...(dto.attemptId ? { id: dto.attemptId } : {}),
          quizId,
          userId,
          score: normalizedScore,
          totalQuestions,
          answers: questionResults,
          completedAt: new Date(),
        },
      });
    } catch (err: any) {
      // BR-QUIZ-002: Chống race condition nộp đúp cùng lúc cùng attemptId
      if (dto.attemptId && err?.code === 'P2002') {
        const duplicate = await this.prisma.quizAttempt.findUnique({
          where: { id: dto.attemptId },
        });
        if (
          duplicate &&
          duplicate.userId === userId &&
          duplicate.quizId === quizId
        ) {
          const storedResults = Array.isArray(duplicate.answers)
            ? duplicate.answers
            : [];
          const storedCorrect = Math.round(
            (duplicate.score / 100) * duplicate.totalQuestions,
          );
          return {
            attemptId: duplicate.id,
            quizId: quiz.id,
            quizTitle: quiz.title,
            subjectId: quiz.subjectId || null,
            subjectName,
            score: storedCorrect,
            normalizedScore: duplicate.score,
            totalQuestions: duplicate.totalQuestions,
            xpEarned: 0,
            isPassed: duplicate.score >= 50,
            isGraduation: quiz.isGraduation,
            completedAt: duplicate.completedAt,
            questionResults: storedResults,
          };
        }
      }
      throw err;
    }

    // BR-XP-001: Award XP once per quiz completion to prevent XP farming on retakes
    const xpEarned = isFirstSubmission ? rawCorrectCount * 10 : 0;
    if (xpEarned > 0) {
      await this.gamificationService.addXp(userId, xpEarned);
    }

    // Logic 1: Level-up Exam (BR-LEVEL-001: only unlocks learning_level once per exam)
    if (isFirstSubmission && quiz.isGraduation && percentage >= 0.5) {
      const profile = await this.prisma.gamificationProfile.findUnique({
        where: { userId },
      });
      if (profile) {
        await this.prisma.gamificationProfile.update({
          where: { userId },
          data: { level: profile.level + 1 },
        });

        await this.prisma.notification.create({
          data: {
            userId,
            title: 'Chúc mừng thăng cấp học tập!',
            body: `Bạn đã vượt qua bài thi "${quiz.title}" và mở khóa Cấp độ học tập (Learning Level) ${profile.level + 1}!`,
          },
        });
      }
    }

    // Logic 2: Parent Alert on low score (< 50%)
    if (percentage < 0.5) {
      const parentLinks = await this.prisma.parentStudentLink.findMany({
        where: { studentId: userId },
        include: { student: true },
      });

      for (const link of parentLinks) {
        await this.prisma.notification.create({
          data: {
            userId: link.parentId,
            title: 'Cảnh báo kết quả bài kiểm tra',
            body: `Học sinh ${link.student.fullName || ''} vừa đạt ${rawCorrectCount}/${totalQuestions} câu đúng (${normalizedScore}/100 điểm) ở bài "${quiz.title}".`,
          },
        });
      }
    }

    return {
      attemptId: attempt.id,
      quizId: quiz.id,
      quizTitle: quiz.title,
      subjectId: quiz.subjectId || null,
      subjectName,
      score: rawCorrectCount,
      normalizedScore,
      totalQuestions,
      xpEarned,
      isPassed: percentage >= 0.5,
      isGraduation: quiz.isGraduation,
      completedAt: attempt.completedAt,
      questionResults,
    };
  }

  /**
   * Lấy danh sách lịch sử các đề đã làm của học sinh (lưu đầy đủ đề cũ và kết quả)
   */
  async getStudentAttemptHistory(userId: string, subjectId?: string) {
    const attempts = await this.prisma.quizAttempt.findMany({
      where: {
        userId,
        ...(subjectId ? { quiz: { subjectId } } : {}),
      },
      include: {
        quiz: {
          include: {
            subject: true,
          },
        },
      },
      orderBy: { completedAt: 'desc' },
      take: 50,
    });

    return attempts.map((a) => {
      const correctCount = Math.round((a.score / 100) * a.totalQuestions);
      const wrongCount = Math.max(0, a.totalQuestions - correctCount);
      return {
        attemptId: a.id,
        quizId: a.quizId,
        quizTitle: a.quiz?.title || 'Đề kiểm tra',
        quizDescription: a.quiz?.description || '',
        subjectId: a.quiz?.subjectId || null,
        subjectName: a.quiz?.subject?.name || 'Tổng hợp',
        grade: a.quiz?.grade || null,
        duration: a.quiz?.duration || 30,
        normalizedScore: a.score,
        correctCount,
        wrongCount,
        totalQuestions: a.totalQuestions,
        startedAt: a.startedAt,
        completedAt: a.completedAt,
      };
    });
  }

  /**
   * Xem lại chi tiết một đề cũ đã làm của học sinh (kèm câu trả lời, câu đúng và phần sửa lỗi cho câu sai)
   */
  async getAttemptDetail(attemptId: string, user?: UserContext) {
    const attempt = await this.prisma.quizAttempt.findUnique({
      where: { id: attemptId },
      include: {
        quiz: {
          include: {
            questions: true,
            subject: true,
          },
        },
      },
    });

    if (!attempt) {
      throw new NotFoundException('Không tìm thấy lịch sử bài làm.');
    }

    const requesterId = user?.id || user?.userId;
    if (user && user.role !== Role.ADMIN) {
      if (user.role === Role.STUDENT) {
        if (requesterId && attempt.userId !== requesterId) {
          throw new ForbiddenException(
            'Không có quyền xem bài làm của học sinh khác.',
          );
        }
      } else if (user.role === Role.PARENT && requesterId) {
        const link = await this.prisma.parentStudentLink.findUnique({
          where: {
            parentId_studentId: {
              parentId: requesterId,
              studentId: attempt.userId,
            },
          },
          select: { id: true },
        });
        if (!link) {
          throw new ForbiddenException(
            'Bạn chỉ được xem bài làm của học sinh đã liên kết.',
          );
        }
      } else if (user.role === Role.TEACHER && requesterId) {
        const quizSubjectId = attempt.quiz?.subjectId;
        const inClass = await this.prisma.classEnrollment.findFirst({
          where: {
            studentId: attempt.userId,
            status: 'ACTIVE',
            class: {
              OR: [
                { homeroomTeacherId: requesterId },
                {
                  subjectTeachers: {
                    some: {
                      teacherId: requesterId,
                      ...(quizSubjectId ? { subjectId: quizSubjectId } : {}),
                    },
                  },
                },
              ],
            },
          },
          select: { id: true },
        });
        if (!inClass) {
          throw new ForbiddenException(
            'Bạn chỉ được xem bài làm của học sinh thuộc lớp chủ nhiệm hoặc môn học bạn trực tiếp giảng dạy.',
          );
        }
      } else if (user.role === Role.SCHOOL_ADMIN && user.schoolId) {
        const studentOwner = await this.prisma.user.findUnique({
          where: { id: attempt.userId },
          select: { schoolId: true },
        });
        if (
          !studentOwner?.schoolId ||
          studentOwner.schoolId !== user.schoolId
        ) {
          throw new ForbiddenException(
            'Không có quyền xem bài làm của trường khác.',
          );
        }
      }
    }

    let rawStoredAnswers: any[] = [];
    if (Array.isArray(attempt.answers)) {
      rawStoredAnswers = attempt.answers;
    } else if (typeof attempt.answers === 'string') {
      try {
        const parsed = JSON.parse(attempt.answers);
        if (Array.isArray(parsed)) rawStoredAnswers = parsed;
      } catch {
        rawStoredAnswers = [];
      }
    }

    // Reconstruct or enrich questionResults for every question in the quiz
    const subjectName = attempt.quiz?.subject?.name || 'Tổng hợp';
    let rawCorrectCount = 0;
    const questionResults = (attempt.quiz?.questions || []).map((q, idx) => {
      const stored = rawStoredAnswers.find((a) => a.questionId === q.id);
      const rawStoredUserAnswer =
        stored?.selectedOption ?? stored?.textAnswer ?? null;
      const userAnswer =
        typeof rawStoredUserAnswer === 'string'
          ? sanitizeMathAndMarkdownText(rawStoredUserAnswer)
          : null;
      const parsedOptions = this.parseOptionsArray(q.options).map((o) =>
        sanitizeMathAndMarkdownText(o),
      );
      const cleanedContent = cleanExtractedQuestionContent(
        cleanStackedQuestionTags(q.content),
      );
      const sanitizedCorrectOption = sanitizeMathAndMarkdownText(
        String(q.correctOption || ''),
      );
      const sanitizedExplanation = q.explanation
        ? sanitizeMathAndMarkdownText(String(q.explanation))
        : null;

      const evalResult = evaluateAndCorrectQuestion({
        questionContent: cleanedContent,
        options: parsedOptions,
        correctOption: sanitizedCorrectOption,
        explanation: sanitizedExplanation,
        userAnswer,
        subjectName,
      });

      const isCorrect =
        typeof stored?.isCorrect === 'boolean'
          ? stored.isCorrect
          : evalResult.isCorrect;

      if (isCorrect) rawCorrectCount++;

      // Tự động lọc và chữa lành công thức/mẹo bị nhận nhầm chéo môn ở các bài làm cũ (vd: "Quá khứ đơn" trên câu Toán Pythagore)
      const safeStoredFormulas = Array.isArray(stored?.formulas)
        ? stored.formulas
            .map((f: unknown) =>
              sanitizeMathAndMarkdownText(String(f || '').trim()),
            )
            .filter(
              (f: string) =>
                Boolean(f) &&
                !isCrossSubjectFormulaCorruption(
                  f,
                  subjectName,
                  cleanedContent,
                ),
            )
        : [];
      const resolvedFormulas =
        safeStoredFormulas.length > 0
          ? safeStoredFormulas
          : evalResult.formulas;

      const rawStoredTip: string =
        typeof stored?.rememberTip === 'string'
          ? sanitizeMathAndMarkdownText(String(stored.rememberTip).trim())
          : '';
      const resolvedRememberTip =
        rawStoredTip &&
        !isCrossSubjectFormulaCorruption(
          rawStoredTip,
          subjectName,
          cleanedContent,
        )
          ? rawStoredTip
          : evalResult.rememberTip;

      return {
        questionNumber: idx + 1,
        questionId: q.id,
        questionContent: cleanedContent,
        questionType: evalResult.questionType,
        difficulty: this.detectDifficultyFromContent(cleanedContent),
        options: parsedOptions,
        selectedOption: userAnswer,
        correctOption: sanitizedCorrectOption,
        isCorrect,
        errorAnalysis: isCorrect
          ? null
          : sanitizeMathAndMarkdownText(
              String(stored?.errorAnalysis || evalResult.errorAnalysis || ''),
            ) || null,
        correction: isCorrect
          ? null
          : sanitizeMathAndMarkdownText(
              String(stored?.correction || evalResult.correction || ''),
            ) || null,
        formulas: isCorrect ? [] : resolvedFormulas,
        correctionSteps: isCorrect
          ? []
          : Array.isArray(stored?.correctionSteps) &&
              stored.correctionSteps.length > 0
            ? stored.correctionSteps.map((s: unknown) =>
                sanitizeMathAndMarkdownText(String(s || '')),
              )
            : evalResult.correctionSteps,
        rememberTip: isCorrect ? null : resolvedRememberTip,
        explanation: isCorrect ? null : sanitizedExplanation,
      };
    });

    return {
      attemptId: attempt.id,
      quizId: attempt.quizId,
      quizTitle: attempt.quiz?.title || 'Đề kiểm tra',
      quizDescription: attempt.quiz?.description || '',
      subjectId: attempt.quiz?.subjectId || null,
      subjectName: attempt.quiz?.subject?.name || 'Tổng hợp',
      duration: attempt.quiz?.duration || 30,
      score: rawCorrectCount,
      normalizedScore: attempt.score,
      totalQuestions: attempt.totalQuestions,
      completedAt: attempt.completedAt,
      quiz: this.sanitizeQuizForStudent(attempt.quiz, { role: Role.TEACHER }),
      questionResults,
    };
  }

  /**
   * Tạo danh sách câu hỏi cho AI Quiz Builder của Giáo viên (hỗ trợ 30 - 50 câu, cả Trắc nghiệm & Tự luận, từ Dễ -> Khó)
   */
  async generateAiQuiz(dto: GenerateQuizDto, user?: UserContext) {
    const { courseId, subjectId, topic, numQuestions = 35 } = dto;
    const targetCount = Math.min(Math.max(Number(numQuestions) || 35, 1), 60);

    let resolvedSubjectName = topic || 'Tổng hợp';
    let resolvedGrade = 8;
    let resolvedSubjectId = subjectId || null;

    if (courseId) {
      const course = await this.prisma.course.findUnique({
        where: { id: courseId },
        include: { subject: true },
      });
      if (!course) {
        throw new NotFoundException('Không tìm thấy khóa học.');
      }
      if (
        user &&
        user.role !== Role.ADMIN &&
        user.schoolId &&
        course.schoolId &&
        course.schoolId !== user.schoolId
      ) {
        throw new ForbiddenException(
          'Không có quyền tạo đề từ khóa học của trường khác.',
        );
      }
      resolvedSubjectName = course.subject?.name || course.title;
      resolvedGrade = course.grade || 8;
      resolvedSubjectId = course.subjectId || resolvedSubjectId;
    } else if (subjectId) {
      const subj = await this.prisma.subject.findUnique({
        where: { id: subjectId },
      });
      if (subj) {
        resolvedSubjectName = subj.name;
        resolvedGrade = subj.grade;
      }
    }

    // Nếu số lượng câu lớn (>= 10 câu, ví dụ 30 - 50 câu) hoặc bao gồm cả Trắc nghiệm & Tự luận,
    // sử dụng bộ sinh đề ma trận 4 mức độ (Nhận biết -> Thông hiểu -> Vận dụng -> Vận dụng cao/Tự luận)
    if (targetCount >= 10 || dto.includeEssay) {
      const courses = await this.prisma.course.findMany({
        where: {
          ...(courseId
            ? { id: courseId }
            : resolvedSubjectId
              ? { subjectId: resolvedSubjectId }
              : { grade: resolvedGrade }),
        },
        include: {
          lessons: { orderBy: { order: 'asc' } },
        },
      });

      const lessons = courses.flatMap((c) => c.lessons);
      let existingQuestions = await this.prisma.quizQuestion.findMany({
        where: {
          quiz: {
            ...(resolvedSubjectId
              ? { subjectId: resolvedSubjectId }
              : { grade: resolvedGrade }),
            NOT: { title: { startsWith: 'Đề ngẫu nhiên #' } },
          },
        },
        take: 60,
      });

      if (existingQuestions.length < 5) {
        existingQuestions = await this.prisma.quizQuestion.findMany({
          where: {
            quiz: {
              ...(resolvedSubjectId
                ? { subjectId: resolvedSubjectId }
                : { grade: resolvedGrade }),
            },
          },
          take: 60,
        });
      }

      const seedQuestions = existingQuestions
        .map((q) =>
          normalizeAndValidateLlmQuestion({
            content: q.content,
            options: this.parseOptionsArray(q.options),
            correctOption: q.correctOption,
            explanation: q.explanation || '',
          }),
        )
        .filter(
          (q): q is NonNullable<typeof q> =>
            q !== null && q.options.length >= 2,
        );

      const liveAiQuestions = await this.generateFreshQuestionsViaLlm({
        subjectName: resolvedSubjectName,
        grade: resolvedGrade,
        topic,
        lessons,
        batchSize: 6,
      });

      return buildRandomizedFullExamQuestions({
        subjectName: resolvedSubjectName,
        grade: resolvedGrade,
        numQuestions: targetCount,
        priorityAiQuestions: liveAiQuestions,
        seedQuestions,
        lessons,
        topic: topic || undefined,
      });
    }

    // Với đề ngắn (< 10 câu thuần trắc nghiệm), thử gọi LLM trước và fallback về bộ sinh chuẩn
    let context = '';

    try {
      if (courseId) {
        const courseWithLessons = await this.prisma.course.findUnique({
          where: { id: courseId },
          include: { lessons: { orderBy: { order: 'asc' } } },
        });
        if (courseWithLessons && courseWithLessons.lessons.length > 0) {
          context = courseWithLessons.lessons
            .map((l) => `${l.title}:\n${l.content || ''}`)
            .join('\n\n');
        }
      }
    } catch {
      // Fallback below
    }

    const promptText = `
Bạn là một giáo viên bộ môn giàu kinh nghiệm tại Việt Nam. Dựa vào nội dung tài liệu sau đây, hãy biên soạn ${targetCount} câu hỏi (bao gồm cả Trắc nghiệm 4 lựa chọn và Tự luận, phân hóa từ Dễ đến Khó) về chủ đề: "${topic || resolvedSubjectName}".

Nội dung tài liệu tham khảo:
"""
${context || 'Sử dụng kiến thức chuẩn chương trình GDPT 2018.'}
"""

Yêu cầu định dạng đầu ra phải là JSON thuần túy theo cấu trúc:
[
  {
    "content": "[Mức độ] Nội dung câu hỏi",
    "options": ["Lựa chọn A", "Lựa chọn B", "Lựa chọn C", "Lựa chọn D"],
    "correctOption": "Lựa chọn đúng hoặc lời giải chuẩn",
    "explanation": "Giải thích chi tiết"
  }
]
`;

    try {
      const response = await this.llm.invoke(promptText);
      const contentStr =
        typeof response.content === 'string'
          ? response.content
          : JSON.stringify(response.content);
      const rawContent = extractBalancedJson(contentStr);
      const parsedShort = JSON.parse(rawContent);
      if (Array.isArray(parsedShort)) {
        const seenKeys = new Set<string>();
        const validatedShort: ReturnType<
          typeof buildRandomizedFullExamQuestions
        > = [];
        for (const item of parsedShort) {
          if (!item || typeof item !== 'object') continue;
          const norm = normalizeAndValidateLlmQuestion(
            item as Record<string, unknown>,
          );
          if (!norm) continue;
          const key = buildQuestionCanonicalKey(norm.content);
          if (!key || seenKeys.has(key)) continue;
          seenKeys.add(key);
          validatedShort.push({
            ...norm,
            questionType:
              norm.options.length === 0 ? 'ESSAY' : 'MULTIPLE_CHOICE',
            difficulty:
              this.detectDifficultyFromContent(norm.content) ?? 'EASY',
          });
        }
        if (validatedShort.length >= targetCount) {
          return validatedShort.slice(0, targetCount);
        }
        if (validatedShort.length > 0) {
          return buildRandomizedFullExamQuestions({
            subjectName: resolvedSubjectName,
            grade: resolvedGrade,
            numQuestions: targetCount,
            priorityAiQuestions: validatedShort,
            seedQuestions: [],
            lessons: [],
            topic: topic || undefined,
          });
        }
      }
      return buildRandomizedFullExamQuestions({
        subjectName: resolvedSubjectName,
        grade: resolvedGrade,
        numQuestions: targetCount,
        seedQuestions: [],
        lessons: [],
        topic: topic || undefined,
      });
    } catch {
      return buildRandomizedFullExamQuestions({
        subjectName: resolvedSubjectName,
        grade: resolvedGrade,
        numQuestions: targetCount,
        seedQuestions: [],
        lessons: [],
      });
    }
  }
}
