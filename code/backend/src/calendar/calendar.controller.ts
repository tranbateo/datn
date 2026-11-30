import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  UseGuards,
  Req,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { CalendarService } from './calendar.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateCalendarEventDto } from './dto/create-calendar-event.dto';
import { FileInterceptor } from '@nestjs/platform-express';

function isValidImageBuffer(buffer?: Buffer): boolean {
  if (!buffer || buffer.length < 4) return false;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return true;
  }
  // PNG: 89 50 4E 47
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return true;
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

@Controller('calendar')
@UseGuards(JwtAuthGuard)
export class CalendarController {
  constructor(private readonly calendarService: CalendarService) {}

  @Get()
  async findAll(@Req() req: any) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument
    return this.calendarService.findAll(req.user.id);
  }

  @Post()
  async create(@Req() req: any, @Body() data: CreateCalendarEventDto) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument
    return this.calendarService.create(req.user.id, data);
  }

  @Delete(':id')
  async remove(@Req() req: any, @Param('id') id: string) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument
    return this.calendarService.remove(req.user.id, id);
  }

  @Post('ocr')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  ocrSchedule(
    @UploadedFile() file?: Express.Multer.File,
    @Body() body?: { imageBase64?: string; mimeType?: string },
  ) {
    let resolvedFile = file;

    if (!resolvedFile && body?.imageBase64?.trim()) {
      const raw = body.imageBase64.trim();
      let base64Payload = raw;
      let headerMime = body.mimeType || 'image/jpeg';

      if (raw.toLowerCase().startsWith('data:image/')) {
        const markerIdx = raw.toLowerCase().indexOf(';base64,');
        if (markerIdx > 5) {
          headerMime = raw.slice(5, markerIdx);
          base64Payload = raw.slice(markerIdx + 8);
        }
      }

      const buffer = Buffer.from(base64Payload.replace(/\s+/g, ''), 'base64');
      const declaredMime = headerMime
        .toLowerCase()
        .replace('image/jpg', 'image/jpeg');
      resolvedFile = {
        buffer,
        mimetype: declaredMime,
        size: buffer.length,
        originalname: 'schedule.jpg',
      } as Express.Multer.File;
    }

    if (!resolvedFile?.buffer?.length) {
      throw new BadRequestException('Vui lòng chọn ảnh thời khóa biểu.');
    }
    const maxBytes = 10 * 1024 * 1024;
    if (resolvedFile.size > maxBytes) {
      throw new BadRequestException('Kích thước ảnh không được vượt quá 10MB.');
    }
    if (!isValidImageBuffer(resolvedFile.buffer)) {
      throw new BadRequestException(
        'Định dạng ảnh không hợp lệ (chỉ chấp nhận JPEG, PNG hoặc WEBP).',
      );
    }
    return this.calendarService.ocrSchedule(resolvedFile);
  }
}
