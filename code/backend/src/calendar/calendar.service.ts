import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCalendarEventDto } from './dto/create-calendar-event.dto';
import { HumanMessage } from '@langchain/core/messages';
import {
  createChatModelAdapter,
  extractBalancedJson,
} from '../common/ai-provider.adapter';

@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);

  constructor(private readonly prisma: PrismaService) {}

  async findAll(userId: string) {
    return this.prisma.calendarEvent.findMany({
      where: { userId },
      orderBy: { startTime: 'asc' },
    });
  }

  async create(userId: string, data: CreateCalendarEventDto) {
    return this.prisma.calendarEvent.create({
      data: {
        userId,
        ...data,
        startTime: new Date(data.startTime),
        endTime: new Date(data.endTime),
      },
    });
  }

  async remove(userId: string, id: string) {
    const existing = await this.prisma.calendarEvent.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Không tìm thấy sự kiện lịch học.');
    }
    await this.prisma.calendarEvent.delete({ where: { id: existing.id } });
    return { success: true, id: existing.id };
  }

  async ocrSchedule(file: Express.Multer.File) {
    try {
      const model = createChatModelAdapter({
        isVisionTask: true,
        maxOutputTokens: 2048,
      });

      const base64Image = file.buffer.toString('base64');
      const mimeType = file.mimetype;

      const vnNow = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      const vnWeekday = new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        weekday: 'long',
      }).format(new Date());

      const prompt = `Bạn là một trợ lý AI phân tích thời khoá biểu.
Hôm nay là ${vnWeekday}, ngày ${vnNow} (múi giờ Việt Nam +07:00).
Hãy đọc hình ảnh thời khoá biểu đính kèm và trích xuất tất cả các buổi học/lớp học.
Trả về dữ liệu DƯỚI DẠNG MỘT MẢNG JSON hợp lệ. Không trả về Markdown block (\`\`\`json), chỉ trả về nguyên văn text JSON.
Mỗi object trong mảng có cấu trúc sau:
{
  "title": "Tên môn học (ví dụ: Toán học)",
  "description": "Ghi chú thêm nếu có (tên giáo viên, phòng học...)",
  "type": "CLASS",
  "startTime": "${vnNow}T08:00:00+07:00",
  "endTime": "${vnNow}T10:00:00+07:00"
}
Lưu ý: Nếu thời khóa biểu chỉ ghi Thứ (Thứ 2..Chủ nhật) mà không có ngày cụ thể, hãy gán vào các ngày tương ứng của tuần hiện tại tính từ ngày ${vnNow}.`;

      const message = new HumanMessage({
        content: [
          { type: 'text', text: prompt },
          {
            type: 'image_url',
            image_url: { url: `data:${mimeType};base64,${base64Image}` },
          },
        ],
      });

      const response = await model.invoke([message]);
      const rawContent =
        typeof response.content === 'string'
          ? response.content
          : JSON.stringify(response.content);
      const jsonString = extractBalancedJson(rawContent);
      const parsed: unknown = JSON.parse(jsonString);
      if (!Array.isArray(parsed)) {
        throw new BadRequestException(
          'Không nhận diện được danh sách tiết học hợp lệ từ ảnh thời khóa biểu.',
        );
      }
      return parsed as Record<string, unknown>[];
    } catch (error) {
      this.logger.error('OCR Schedule Error', error);
      if (error instanceof BadRequestException) {
        throw error;
      }
      const message =
        error instanceof Error &&
        /chỉ hỗ trợ văn bản|vision/i.test(error.message)
          ? error.message
          : 'Không thể phân tích ảnh thời khóa biểu lúc này. Vui lòng chụp rõ nét hơn hoặc thử lại sau.';
      throw new BadRequestException(message);
    }
  }
}
