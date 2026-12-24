import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export function getVietnamTodayDate(): Date {
  const vnDateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return new Date(`${vnDateStr}T00:00:00.000Z`);
}

@Injectable()
export class QuotaGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async verifyQuotaForUser(user: {
    id: string;
    role?: string;
    schoolId?: string | null;
  }): Promise<boolean> {
    if (!user?.id) return false;

    // 1. Check School License & AI Quota (BR-AI-QUOTA / FR-RAG-005 Graceful Degradation)
    if (user.schoolId) {
      const school = await this.prisma.school.findUnique({
        where: { id: user.schoolId },
      });

      if (school) {
        if (!school.isActive) {
          throw new ForbiddenException(
            'Trường học hiện đang tạm ngưng hoạt động. Vui lòng liên hệ Ban giám hiệu.',
          );
        }

        if (school.licenseExpiresAt && new Date() > school.licenseExpiresAt) {
          throw new ForbiddenException(
            'Bản quyền hệ thống của nhà trường đã hết hạn. Vui lòng liên hệ Ban giám hiệu để gia hạn.',
          );
        }

        // If school uses SYSTEM token package (not BYOK) and quota is exhausted -> Graceful Degradation
        const isByokActive =
          school.aiProvider === 'BYOK' &&
          Boolean(school.customApiKey && school.customApiKey.trim());

        if (!isByokActive && school.aiTokensUsed >= school.aiTokenQuota) {
          throw new ForbiddenException(
            'Hạn mức AI của nhà trường đã tạm hết, vui lòng liên hệ Ban giám hiệu.',
          );
        }
      }
    }

    // 2. Daily student message limit tracking (Vietnam timezone + atomic upsert against P2002 race)
    if (user.role !== 'STUDENT') return true;

    const today = getVietnamTodayDate();

    const usage = await this.prisma.aiTokenUsage.upsert({
      where: {
        userId_date: {
          userId: user.id,
          date: today,
        },
      },
      update: {},
      create: {
        userId: user.id,
        date: today,
        messageCount: 0,
        tokensUsed: 0,
      },
    });

    if (usage.messageCount >= 50) {
      throw new ForbiddenException(
        'Bạn đã sử dụng hết hạn mức 50 câu hỏi AI trong ngày hôm nay. Vui lòng quay lại vào ngày mai nhé!',
      );
    }

    return true;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const request = context.switchToHttp().getRequest<any>();
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const user = request.user;

    if (!user) return false;
    return this.verifyQuotaForUser({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
      id: user.id,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
      role: user.role,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
      schoolId: user.schoolId,
    });
  }
}
