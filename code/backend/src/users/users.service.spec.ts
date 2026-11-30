import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuditLogService } from '../audit-log/audit-log.service';

describe('UsersService & UsersController (Avatar & Profile DB Persistence)', () => {
  let service: UsersService;
  let controller: UsersController;
  let mockPrisma: {
    user: {
      findUnique: jest.Mock;
      update: jest.Mock;
    };
  };

  const baseProfile = {
    id: 'user-1',
    fullName: 'Nguyễn Văn An',
    phone: '0912345678',
    avatarUrl: null as string | null,
    role: Role.STUDENT,
    schoolId: 'school-1',
    passwordHash: 'secret-hash',
    refreshTokenHash: 'secret-refresh',
    school: {
      id: 'school-1',
      name: 'THCS Demo',
      code: 'DEMO',
      level: 'MIDDLE',
    },
    classEnrollments: [],
    homeroomClasses: [],
    subjectClasses: [],
    studentLinks: [],
  };

  beforeEach(() => {
    let savedRow = { ...baseProfile };
    mockPrisma = {
      user: {
        findUnique: jest
          .fn()
          .mockImplementation(() => Promise.resolve({ ...savedRow })),
        update: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) => {
            savedRow = { ...savedRow, ...data };
            return Promise.resolve({ ...savedRow });
          }),
      },
    };

    const mockConfig = {
      get: jest.fn().mockReturnValue('TEST_PEPPER'),
    } as unknown as ConfigService;

    service = new UsersService(
      mockPrisma as unknown as PrismaService,
      mockConfig,
    );
    controller = new UsersController(service, {
      logAction: jest.fn(),
    } as unknown as AuditLogService);
  });

  it('normalizes image/jpg data URL, strips whitespace, saves to DB and returns full sanitized profile', async () => {
    const result = await service.update(
      'user-1',
      { avatarUrl: 'data:image/jpg;base64,/9j/4AAQ\nSkZJRg==' },
      Role.STUDENT,
    );

    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { avatarUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
    });
    expect(result.avatarUrl).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRg==');
    expect(result.school?.name).toBe('THCS Demo');
    expect((result as Record<string, unknown>).passwordHash).toBeUndefined();
    expect(
      (result as Record<string, unknown>).refreshTokenHash,
    ).toBeUndefined();
  });

  it('allows clearing phone and avatarUrl to null and enforces BR-LEVEL-001 on student grade', async () => {
    const result = await service.update(
      'user-1',
      { fullName: '  Trần Bình  ', phone: '   ', avatarUrl: '', grade: 9 },
      Role.STUDENT,
    );

    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { fullName: 'Trần Bình', phone: null, avatarUrl: null },
    });
    expect(result.fullName).toBe('Trần Bình');
    expect(result.phone).toBeNull();
    expect(result.avatarUrl).toBeNull();
  });

  it('rejects empty fullName and unsafe avatarUrl schemes', async () => {
    await expect(
      service.update('user-1', { fullName: '   ' }, Role.TEACHER),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.update(
        'user-1',
        { avatarUrl: 'javascript:alert(1)' },
        Role.PARENT,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('revokes refreshTokenHash on password change (BR-AUTH-001)', async () => {
    await service.update('user-1', { password: 'newPassword123' }, Role.PARENT);

    const calls = mockPrisma.user.update.mock.calls as Array<
      [{ data: Record<string, unknown> }]
    >;
    const updateArgs = calls[0][0];
    expect(updateArgs.data.refreshTokenHash).toBeNull();
    expect(updateArgs.data.mustChangePassword).toBe(false);
    expect(typeof updateArgs.data.passwordHash).toBe('string');
    expect(updateArgs.data.password).toBeUndefined();
  });

  it('uploads avatar via JSON base64 or multipart with magic-byte MIME detection', async () => {
    // 1. JSON base64 (Android/HyperOS safe path)
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const jsonRes = await controller.uploadAvatar(
      { user: { id: 'user-1', role: Role.STUDENT } },
      undefined,
      { avatarBase64: pngBase64 },
    );
    expect(jsonRes.avatarUrl).toBe(`data:image/png;base64,${pngBase64}`);

    // 2. Multipart file with missing/octet-stream MIME header but valid JPEG magic bytes
    const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const multipartRes = await controller.uploadAvatar(
      { user: { id: 'user-1', role: Role.TEACHER } },
      {
        buffer: jpegBuf,
        mimetype: 'application/octet-stream',
        size: jpegBuf.length,
        originalname: 'avatar.jpg',
      } as Express.Multer.File,
      {},
    );
    expect(multipartRes.avatarUrl).toBe(
      `data:image/jpeg;base64,${jpegBuf.toString('base64')}`,
    );
  });
});
