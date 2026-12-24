/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument */
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Put,
  Param,
  Delete,
  UseGuards,
  Request,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { Role } from '@prisma/client';
import {
  CreateUserDto,
  UpdateUserDto,
  AdminUpdateUserDto,
} from './dto/users.dto';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AuditLogService } from '../audit-log/audit-log.service';

function detectImageMimeFromBuffer(
  buffer?: Buffer,
  declaredMime?: string,
): string | null {
  if (buffer && buffer.length >= 4) {
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return 'image/png';
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
      return 'image/gif';
    }
  }
  const normalized = (declaredMime || '').toLowerCase().trim();
  if (normalized === 'image/jpg') return 'image/jpeg';
  if (
    ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(normalized)
  ) {
    return normalized;
  }
  return null;
}

@ApiTags('Users')
@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly auditLogService: AuditLogService,
  ) {}

  @ApiOperation({ summary: 'Sync user from third-party provider' })
  @Post('sync')
  syncUser(@Request() req: any) {
    const user = req.user;
    const userId = user.id || user.userId;
    return this.usersService.syncUser(userId, user.email, user.role);
  }

  @ApiOperation({
    summary: 'Submit feedback / report AI or content error (FR-RAG-004)',
  })
  @Post('feedback')
  submitFeedback(
    @Request() req: any,
    @Body() body: { category?: string; content: string },
  ) {
    const userId = req.user.id || req.user.userId;
    return this.usersService.submitFeedback(
      userId,
      body.category,
      body.content,
    );
  }

  @ApiOperation({ summary: 'Create user manually (Admin only)' })
  @Post()
  @Roles(Role.ADMIN, Role.SCHOOL_ADMIN)
  async create(@Request() req: any, @Body() createUserDto: CreateUserDto) {
    const adminId = req.user.id || req.user.userId;
    const user = await this.usersService.create(
      createUserDto,
      req.user.schoolId,
      req.user.role,
    );
    await this.auditLogService.logAction(adminId, 'CREATE_USER', 'User', {
      targetUserId: user.id,
    });
    return user;
  }

  @ApiOperation({ summary: 'List all users in school' })
  @Get()
  @Roles(Role.ADMIN, Role.SCHOOL_ADMIN)
  findAll(@Request() req: any) {
    return this.usersService.findAll(req.user.schoolId);
  }

  @ApiOperation({ summary: 'Get current user profile' })
  @Get('profile')
  getProfile(@Request() req: any) {
    const userId = req.user.id || req.user.userId;
    return this.usersService.findOne(userId, req.user);
  }

  @ApiOperation({ summary: 'Get user by id' })
  @Get(':id')
  @Roles(Role.ADMIN, Role.SCHOOL_ADMIN, Role.TEACHER)
  findOne(@Request() req: any, @Param('id') id: string) {
    return this.usersService.findOne(id, req.user);
  }

  @ApiOperation({
    summary: 'Upload avatar image file or base64 for current user',
  })
  @Post('profile/avatar')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 8 * 1024 * 1024 },
    }),
  )
  uploadAvatar(
    @Request() req: any,
    @UploadedFile() file?: Express.Multer.File,
    @Body()
    body?: { avatarUrl?: string; avatarBase64?: string; mimeType?: string },
  ) {
    const userId = req.user.id || req.user.userId;

    // 1. Hỗ trợ gửi ảnh dạng base64/JSON trực tiếp (ổn định 100% trên Android/HyperOS/iOS)
    const rawJsonAvatar = (body?.avatarUrl || body?.avatarBase64 || '').trim();
    if (!file && rawJsonAvatar) {
      let dataUrl = rawJsonAvatar;
      if (
        !dataUrl.startsWith('data:image/') &&
        !/^https?:\/\//i.test(dataUrl) &&
        !dataUrl.startsWith('/uploads/')
      ) {
        const cleanB64 = rawJsonAvatar.replace(/\s+/g, '');
        const decodedHead = Buffer.from(cleanB64.slice(0, 32), 'base64');
        const mime =
          detectImageMimeFromBuffer(decodedHead, body?.mimeType) ||
          'image/jpeg';
        dataUrl = `data:${mime};base64,${cleanB64}`;
      }
      return this.usersService.update(
        userId,
        { avatarUrl: dataUrl },
        req.user.role,
      );
    }

    if (!file?.buffer?.length) {
      throw new BadRequestException('Vui lòng chọn file ảnh đại diện.');
    }

    const detectedMime = detectImageMimeFromBuffer(file.buffer, file.mimetype);
    if (!detectedMime) {
      throw new BadRequestException(
        'Định dạng ảnh không hợp lệ. Chỉ chấp nhận JPG, PNG, WEBP hoặc GIF.',
      );
    }

    const base64DataUrl = `data:${detectedMime};base64,${file.buffer.toString('base64')}`;
    return this.usersService.update(
      userId,
      { avatarUrl: base64DataUrl },
      req.user.role,
    );
  }

  @ApiOperation({ summary: 'Update current user profile (PATCH)' })
  @Patch('profile')
  updateProfile(@Request() req: any, @Body() updateUserDto: UpdateUserDto) {
    const userId = req.user.id || req.user.userId;
    return this.usersService.update(
      userId,
      updateUserDto,
      req.user.role,
      req.user.schoolId,
      true,
    );
  }

  @ApiOperation({ summary: 'Update current user profile (PUT)' })
  @Put('profile')
  updateProfilePut(@Request() req: any, @Body() updateUserDto: UpdateUserDto) {
    const userId = req.user.id || req.user.userId;
    return this.usersService.update(
      userId,
      updateUserDto,
      req.user.role,
      req.user.schoolId,
      true,
    );
  }

  @ApiOperation({ summary: 'Update any user profile (Admin only)' })
  @Patch(':id')
  @Roles(Role.ADMIN, Role.SCHOOL_ADMIN)
  async update(
    @Request() req: any,
    @Param('id') id: string,
    @Body() adminUpdateUserDto: AdminUpdateUserDto,
  ) {
    const adminId = req.user.id || req.user.userId;
    const user = await this.usersService.update(
      id,
      adminUpdateUserDto,
      req.user.role,
      req.user.schoolId,
    );
    await this.auditLogService.logAction(adminId, 'UPDATE_USER', 'User', {
      targetUserId: id,
      changes: {
        role: adminUpdateUserDto.role,
        isActive: adminUpdateUserDto.isActive,
      },
    });
    return user;
  }

  @ApiOperation({ summary: 'Delete user (Admin only)' })
  @Delete(':id')
  @Roles(Role.ADMIN, Role.SCHOOL_ADMIN)
  async remove(@Request() req: any, @Param('id') id: string) {
    const adminId = req.user.id || req.user.userId;
    const result = await this.usersService.remove(
      id,
      req.user.role,
      req.user.schoolId,
    );
    await this.auditLogService.logAction(adminId, 'DELETE_USER', 'User', {
      targetUserId: id,
    });
    return result;
  }
}
