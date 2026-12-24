/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateUserDto,
  UpdateUserDto,
  AdminUpdateUserDto,
} from './dto/users.dto';
import { ConfigService } from '@nestjs/config';
import { FeedbackCategory, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
  ) {}

  async submitFeedback(userId: string, category?: string, content?: string) {
    if (!content || !content.trim()) {
      throw new BadRequestException('Nội dung báo cáo không được để trống.');
    }

    let mappedCategory: FeedbackCategory = FeedbackCategory.AI_ERROR;
    if (category === 'content' || category === 'CONTENT_ERROR') {
      mappedCategory = FeedbackCategory.CONTENT_ERROR;
    } else if (
      category === 'system' ||
      category === 'other' ||
      category === 'SYSTEM_BUG'
    ) {
      mappedCategory = FeedbackCategory.SYSTEM_BUG;
    }

    return this.prisma.feedback.create({
      data: {
        userId,
        category: mappedCategory,
        content: content.trim(),
        status: 'PENDING',
      },
    });
  }

  async syncUser(id: string, email: string, role: any) {
    let user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      user = await this.prisma.user.create({
        data: {
          id,
          email,
          role,
          gamificationProfile: {
            create: {},
          },
        },
      });
    }
    delete (user as any).passwordHash;
    delete (user as any).refreshTokenHash;
    return user;
  }

  async create(
    dto: CreateUserDto,
    schoolId?: string | null,
    requesterRole?: Role,
  ) {
    if (requesterRole === Role.SCHOOL_ADMIN && dto.role === Role.ADMIN) {
      throw new ForbiddenException(
        'Quản trị trường không có quyền tạo tài khoản Quản trị hệ thống (ADMIN).',
      );
    }
    const { password, ...rest } = dto;
    let passwordHash = null;
    if (password) {
      const pepper =
        this.configService.get<string>('PASSWORD_PEPPER') || 'DEFAULT_PEPPER';
      passwordHash = await bcrypt.hash(password + pepper, 10);
    }
    const user = await this.prisma.user.create({
      data: {
        ...rest,
        schoolId: schoolId || null,
        passwordHash,
      },
    });
    delete (user as any).passwordHash;
    delete (user as any).refreshTokenHash;
    return user;
  }

  async findAll(schoolId?: string | null) {
    const users = await this.prisma.user.findMany({
      where: schoolId ? { schoolId } : {},
      orderBy: { createdAt: 'desc' },
    });
    return users.map((user) => {
      delete (user as any).passwordHash;
      delete (user as any).refreshTokenHash;
      return user;
    });
  }

  async findOne(
    id: string,
    requester?: { id: string; role: Role; schoolId: string | null },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        school: {
          select: { id: true, name: true, code: true, level: true },
        },
        classEnrollments: {
          where: { status: 'ACTIVE' },
          include: {
            class: {
              select: {
                id: true,
                name: true,
                grade: true,
                homeroomTeacher: {
                  select: {
                    id: true,
                    fullName: true,
                    email: true,
                    phone: true,
                  },
                },
              },
            },
          },
        },
        homeroomClasses: {
          select: { id: true, name: true, grade: true },
        },
        subjectClasses: {
          include: {
            class: { select: { id: true, name: true, grade: true } },
            subject: { select: { id: true, name: true, grade: true } },
          },
        },
        studentLinks: {
          include: {
            parent: {
              select: { id: true, fullName: true, phone: true, email: true },
            },
          },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    // Ownership & School Isolation check (BR-USER-001)
    if (requester && requester.id !== id && requester.role !== Role.ADMIN) {
      if (
        requester.role === Role.STUDENT ||
        requester.role === Role.PARENT ||
        (requester.schoolId && user.schoolId !== requester.schoolId)
      ) {
        throw new ForbiddenException(
          'Không có quyền truy cập hồ sơ người dùng khác.',
        );
      }

      if (requester.role === Role.TEACHER) {
        if (user.role !== Role.STUDENT) {
          throw new ForbiddenException(
            'Giáo viên chỉ được xem hồ sơ học sinh thuộc lớp mình phụ trách.',
          );
        }
        const [homeroomClasses, subjectClasses] = await Promise.all([
          this.prisma.class.findMany({
            where: { homeroomTeacherId: requester.id },
            select: { id: true },
          }),
          this.prisma.classSubjectTeacher.findMany({
            where: { teacherId: requester.id },
            select: { classId: true },
          }),
        ]);
        const allowedClassIds = new Set([
          ...homeroomClasses.map((c) => c.id),
          ...subjectClasses.map((s) => s.classId),
        ]);
        const inTeacherClass = user.classEnrollments.some((ce) =>
          allowedClassIds.has(ce.class.id),
        );
        if (!inTeacherClass) {
          throw new ForbiddenException(
            'Bạn không phụ trách lớp của học sinh này.',
          );
        }
      }
    }

    delete (user as any).passwordHash;
    delete (user as any).refreshTokenHash;
    return user;
  }

  async update(
    id: string,
    dto: UpdateUserDto | AdminUpdateUserDto,
    requesterRole?: Role,
    requesterSchoolId?: string | null,
    requireCurrentPassword = false,
  ) {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, schoolId: true, passwordHash: true },
    });
    if (!target) {
      throw new NotFoundException('Không tìm thấy người dùng.');
    }

    if (requesterRole === Role.SCHOOL_ADMIN && !requireCurrentPassword) {
      if (
        requesterSchoolId &&
        (!target.schoolId || target.schoolId !== requesterSchoolId)
      ) {
        throw new ForbiddenException(
          'Không có quyền chỉnh sửa tài khoản thuộc trường khác.',
        );
      }
      if (
        target.role === Role.ADMIN ||
        ('role' in dto && dto.role === Role.ADMIN)
      ) {
        throw new ForbiddenException(
          'Quản trị trường không có quyền thao tác hoặc cấp vai trò Quản trị hệ thống.',
        );
      }
    }

    const data: Record<string, unknown> = { ...dto };

    // BR-LEVEL-001: Student cannot self-change official academic grade
    if (requesterRole === Role.STUDENT && 'grade' in data) {
      delete data.grade;
    }

    if ('fullName' in data && typeof data.fullName === 'string') {
      const trimmedName = data.fullName.trim();
      if (!trimmedName) {
        throw new BadRequestException('Họ và tên không được để trống.');
      }
      data.fullName = trimmedName;
    }

    if ('phone' in data) {
      if (typeof data.phone === 'string') {
        const trimmedPhone = data.phone.trim();
        data.phone = trimmedPhone.length > 0 ? trimmedPhone : null;
      } else if (data.phone === undefined) {
        delete data.phone;
      }
    }

    if ('avatarUrl' in data && typeof data.avatarUrl === 'string') {
      const rawAvatar = data.avatarUrl.trim();
      if (!rawAvatar) {
        data.avatarUrl = null;
      } else {
        const compactAvatar = rawAvatar.startsWith('data:')
          ? rawAvatar.replace(/\s+/g, '')
          : rawAvatar;
        const normalizedAvatar = compactAvatar.replace(
          /^data:image\/jpg;base64,/i,
          'data:image/jpeg;base64,',
        );
        const isSafeDataUrl =
          /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(
            normalizedAvatar,
          );
        const isSafeHttpUrl =
          /^https?:\/\//i.test(normalizedAvatar) ||
          normalizedAvatar.startsWith('/uploads/');
        if (!isSafeDataUrl && !isSafeHttpUrl) {
          throw new BadRequestException(
            'Ảnh đại diện không hợp lệ. Chỉ chấp nhận JPG, PNG, WEBP, GIF hoặc đường dẫn ảnh hợp lệ.',
          );
        }
        if (normalizedAvatar.length > 8 * 1024 * 1024) {
          throw new BadRequestException(
            'Ảnh đại diện quá lớn. Vui lòng chọn ảnh nhỏ hơn 6MB.',
          );
        }
        data.avatarUrl = normalizedAvatar;
      }
    }

    const currentPassword =
      'currentPassword' in data && typeof data.currentPassword === 'string'
        ? data.currentPassword
        : undefined;
    delete data.currentPassword;

    if (
      'password' in data &&
      typeof data.password === 'string' &&
      data.password
    ) {
      const pepper =
        this.configService.get<string>('PASSWORD_PEPPER') || 'DEFAULT_PEPPER';
      if (requireCurrentPassword && target.passwordHash) {
        if (!currentPassword) {
          throw new BadRequestException(
            'Vui lòng nhập mật khẩu hiện tại để xác nhận đổi mật khẩu.',
          );
        }
        const isCurrentValid = await bcrypt.compare(
          currentPassword + pepper,
          target.passwordHash,
        );
        if (!isCurrentValid) {
          throw new BadRequestException('Mật khẩu hiện tại không chính xác.');
        }
      }
      data.passwordHash = await bcrypt.hash(data.password + pepper, 10);
      data.mustChangePassword = false;
      data.refreshTokenHash = null; // BR-AUTH-001: Revoke active sessions on password change
      delete data.password;
    }

    if ('isActive' in data && data.isActive === false) {
      data.refreshTokenHash = null;
    }

    await this.prisma.user.update({
      where: { id },
      data,
    });
    return this.findOne(id);
  }

  async remove(
    id: string,
    requesterRole?: Role,
    requesterSchoolId?: string | null,
  ) {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, schoolId: true, fullName: true },
    });
    if (!target) {
      throw new NotFoundException('Không tìm thấy người dùng.');
    }
    if (requesterRole === Role.SCHOOL_ADMIN) {
      if (
        requesterSchoolId &&
        (!target.schoolId || target.schoolId !== requesterSchoolId)
      ) {
        throw new ForbiddenException(
          'Không có quyền xóa tài khoản thuộc trường khác.',
        );
      }
      if (target.role === Role.ADMIN) {
        throw new ForbiddenException(
          'Không có quyền xóa tài khoản Quản trị hệ thống.',
        );
      }
    }

    await this.prisma.user.delete({
      where: { id },
    });
    return {
      success: true,
      id: target.id,
      fullName: target.fullName,
    };
  }
}
