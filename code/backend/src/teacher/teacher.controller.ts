/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access */
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  UseGuards,
  Req,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import * as crypto from 'crypto';
import { TeacherService } from './teacher.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { Role } from '@prisma/client';
import {
  CreateQuizDto,
  CreateQuestionDto,
  AiBuildQuizDto,
} from './dto/teacher.dto';
import { QuizService } from '../quiz/quiz.service';
import { validateAndNormalizePdfBuffer } from '../common/pdf-ocr.util';

interface PdfQuizImportJob {
  id: string;
  teacherId: string;
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  stage: string;
  progress: number;
  createdAt: number;
  result?: Awaited<ReturnType<QuizService['parseQuizFromPdf']>>;
  error?: string;
}

@Controller('teacher')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.TEACHER)
export class TeacherController {
  private readonly pdfImportJobs = new Map<string, PdfQuizImportJob>();

  constructor(
    private readonly teacherService: TeacherService,
    private readonly quizService: QuizService,
  ) {}

  private pruneExpiredPdfJobs() {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [jobId, job] of this.pdfImportJobs.entries()) {
      if (job.createdAt < cutoff) {
        this.pdfImportJobs.delete(jobId);
      }
    }
  }

  @Get('dashboard/stats')
  async getDashboardStats(@Req() req: any) {
    return this.teacherService.getDashboardStats(req.user.id);
  }

  @Get('classes')
  async getMyClasses(@Req() req: any) {
    return this.teacherService.getMyClasses(req.user.id);
  }

  @Get('students')
  async getStudents(@Req() req: any) {
    return this.teacherService.getStudents(req.user.id);
  }

  @Get('password-reset-requests')
  async getPasswordResetRequests(@Req() req: any) {
    return this.teacherService.getHomeroomPasswordResetRequests(req.user.id);
  }

  @Post('students/:studentId/reset-password')
  async resetHomeroomStudentPassword(
    @Req() req: any,
    @Param('studentId') studentId: string,
  ) {
    return this.teacherService.resetHomeroomStudentPassword(
      req.user.id,
      studentId,
    );
  }

  @Get('parents')
  async getScopedParents(@Req() req: any) {
    return this.teacherService.getScopedParents(req.user.id);
  }

  @Post('notifications/send')
  async sendScopedNotification(
    @Req() req: any,
    @Body()
    body: {
      targetType: 'CLASS' | 'STUDENT';
      classId?: string;
      studentId?: string;
      audience: 'PARENTS' | 'STUDENTS' | 'BOTH';
      title: string;
      body: string;
    },
  ) {
    return this.teacherService.sendScopedNotification(req.user.id, body);
  }

  @Get('courses')
  async getCourses(@Req() req: any) {
    return this.teacherService.getCourses(req.user.id);
  }

  @Get('questions')
  async getQuestions(@Req() req: any) {
    return this.teacherService.getQuestions(req.user.id);
  }

  @Get('quizzes')
  async getQuizzes(@Req() req: any) {
    return this.teacherService.getQuizzes(req.user.id);
  }

  @Post('quizzes')
  async createQuiz(@Req() req: any, @Body() dto: CreateQuizDto) {
    return this.teacherService.createQuiz(req.user.id, dto);
  }

  @Patch('quizzes/:id/status')
  async updateQuizStatus(
    @Req() req: any,
    @Param('id') id: string,
    @Body('status') status: string,
  ) {
    return this.teacherService.updateQuizStatus(req.user.id, id, status);
  }

  @Delete('quizzes/:id')
  async deleteQuiz(@Req() req: any, @Param('id') id: string) {
    return this.teacherService.deleteQuiz(req.user.id, id);
  }

  @Patch('attempts/:attemptId/score')
  async updateAttemptScore(
    @Req() req: any,
    @Param('attemptId') attemptId: string,
    @Body() body: { score: number; reason: string },
  ) {
    return this.teacherService.updateAttemptScore(
      req.user.id,
      attemptId,
      body.score,
      body.reason,
    );
  }

  @Post('questions')
  async createQuestions(@Req() req: any, @Body() dtos: CreateQuestionDto[]) {
    return this.teacherService.createQuestions(req.user.id, dtos);
  }

  @Get('documents')
  async getDocuments(@Req() req: any) {
    return this.teacherService.getDocuments(req.user.id);
  }

  @Patch('documents/:id/status')
  async updateDocumentStatus(
    @Req() req: any,
    @Param('id') id: string,
    @Body('status') status: string,
  ) {
    return this.teacherService.updateDocumentStatus(req.user.id, id, status);
  }

  @Delete('documents/:id')
  async deleteDocument(@Req() req: any, @Param('id') id: string) {
    return this.teacherService.deleteDocument(req.user.id, id);
  }

  @Get('students/:studentId/attempts')
  async getStudentAttempts(
    @Req() req: any,
    @Param('studentId') studentId: string,
  ) {
    return this.teacherService.getStudentAttempts(req.user.id, studentId);
  }

  @Get('quizzes/:id/details')
  async getQuizDetails(@Req() req: any, @Param('id') id: string) {
    return this.teacherService.getQuizDetails(req.user.id, id);
  }

  @Post('quizzes/solve-manual')
  async solveManualQuizQuestions(
    @Req() req: any,
    @Body()
    body: {
      courseId?: string;
      questions: Array<{
        content: string;
        options?: string[];
        correctOption?: string | number | null;
        explanation?: string | null;
      }>;
    },
  ) {
    let subjectName: string | null = null;
    let grade: number | null = null;
    if (body.courseId) {
      const courses = await this.teacherService.getCourses(req.user.id);
      const matched = courses.find((c) => c.id === body.courseId);
      if (matched) {
        subjectName = matched.subject;
        grade = matched.gradeNum || null;
      }
    }
    return this.quizService.solveManualQuestionsWithAi({
      subjectName,
      grade,
      questions: body.questions || [],
    });
  }

  @Post('quizzes/import-pdf')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } }),
  )
  async importQuizFromPdf(
    @Req() req: any,
    @UploadedFile() file: Express.Multer.File,
    @Body('courseId') courseId?: string,
    @Body('autoSolveMissing') autoSolveMissingRaw?: string,
  ) {
    if (!file || !file.buffer?.length) {
      throw new BadRequestException(
        'Vui lòng chọn tệp đề kiểm tra định dạng PDF.',
      );
    }

    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.originalname.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      throw new BadRequestException('Chỉ chấp nhận file PDF chuẩn (.pdf).');
    }
    const normalizedPdfBuffer = validateAndNormalizePdfBuffer(file.buffer);
    file.buffer = normalizedPdfBuffer;

    const decodedUtf8 = Buffer.from(file.originalname, 'latin1').toString(
      'utf8',
    );
    const normalizedFileName =
      /\uFFFD/.test(decodedUtf8) || decodedUtf8.length === 0
        ? file.originalname
        : decodedUtf8;

    let subjectName: string | null = null;
    let grade: number | null = null;
    if (courseId) {
      const courses = await this.teacherService.getCourses(req.user.id);
      const matched = courses.find((c) => c.id === courseId);
      if (matched) {
        subjectName = matched.subject;
        grade = matched.gradeNum || null;
      }
    }

    const autoSolveMissing =
      autoSolveMissingRaw === undefined
        ? true
        : autoSolveMissingRaw !== 'false' && autoSolveMissingRaw !== '0';

    // Chạy nền (Async Job + Polling) để mỗi request qua Netlify proxy kết thúc < 300ms, chống timeout 100% trên cả Groq lẫn Qwen3-8B Colab!
    this.pruneExpiredPdfJobs();
    const jobId = crypto.randomUUID();
    const job: PdfQuizImportJob = {
      id: jobId,
      teacherId: req.user.id,
      status: 'PROCESSING',
      stage: 'Đã nhận tệp PDF, đang khởi tạo phân tích & OCR...',
      progress: 12,
      createdAt: Date.now(),
    };
    this.pdfImportJobs.set(jobId, job);

    const fileBufferCopy = Buffer.from(file.buffer);
    void this.quizService
      .parseQuizFromPdf({
        fileBuffer: fileBufferCopy,
        fileName: normalizedFileName,
        subjectName,
        grade,
        autoSolveMissing,
        onProgress: (stage, progress) => {
          const current = this.pdfImportJobs.get(jobId);
          if (current && current.status === 'PROCESSING') {
            current.stage = stage;
            current.progress = progress;
          }
        },
      })
      .then((result) => {
        const current = this.pdfImportJobs.get(jobId);
        if (current) {
          current.status = 'COMPLETED';
          current.progress = 100;
          current.stage = 'Hoàn tất phân tích đề kiểm tra!';
          current.result = result;
        }
      })
      .catch((err: unknown) => {
        const current = this.pdfImportJobs.get(jobId);
        if (current) {
          current.status = 'FAILED';
          current.error =
            err instanceof Error
              ? err.message
              : 'Không thể phân tích file PDF đề thi. Vui lòng thử lại.';
        }
      });

    return {
      jobId,
      status: job.status,
      stage: job.stage,
      progress: job.progress,
    };
  }

  @Get('quizzes/import-pdf/:jobId')
  getImportPdfJobStatus(@Req() req: any, @Param('jobId') jobId: string) {
    this.pruneExpiredPdfJobs();
    const job = this.pdfImportJobs.get(jobId);
    if (!job) {
      throw new NotFoundException(
        'Không tìm thấy tiến trình phân tích đề PDF hoặc tiến trình đã hết hạn.',
      );
    }
    if (job.teacherId !== req.user.id) {
      throw new ForbiddenException(
        'Không có quyền xem tiến trình nhập đề của giáo viên khác.',
      );
    }
    return {
      jobId: job.id,
      status: job.status,
      stage: job.stage,
      progress: job.progress,
      result: job.result,
      error: job.error,
    };
  }

  @Post('quizzes/ai-build')
  async createQuizWithAiQuestions(
    @Req() req: any,
    @Body() dto: AiBuildQuizDto & { autoSolveWithAi?: boolean },
  ) {
    const teacherId = req.user.id;
    const {
      title,
      courseId,
      topic,
      numQuestions,
      duration,
      isGraduation,
      questions,
      autoSolveWithAi,
    } = dto;

    let generatedQuestions = questions;
    if (!generatedQuestions || generatedQuestions.length === 0) {
      generatedQuestions = await this.quizService.generateAiQuiz({
        courseId: courseId || '',
        topic: topic || title,
        numQuestions: numQuestions || 5,
      });
    } else if (
      autoSolveWithAi ||
      generatedQuestions.some(
        (q: any) =>
          q.correctOption === undefined ||
          q.correctOption === null ||
          String(q.correctOption).trim() === '',
      )
    ) {
      let subjectName: string | null = null;
      let grade: number | null = null;
      if (courseId) {
        const courses = await this.teacherService.getCourses(teacherId);
        const matched = courses.find((c) => c.id === courseId);
        if (matched) {
          subjectName = matched.subject;
          grade = matched.gradeNum || null;
        }
      }
      generatedQuestions = await this.quizService.solveManualQuestionsWithAi({
        subjectName,
        grade,
        questions: generatedQuestions,
      });
    }

    return this.teacherService.createQuizWithAiQuestions(teacherId, {
      title,
      courseId,
      duration,
      isGraduation,
      questions: generatedQuestions,
    });
  }
}
