/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  WebSocketGateway,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  WebSocketServer,
} from '@nestjs/websockets';
import { ChatRagService } from './chat-rag.service';
import { Server, Socket } from 'socket.io';
import { ChatEvent } from './chat-events.enum';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaGuard } from './quota.guard';
import { Role } from '@prisma/client';

const allowedWsOrigins = (
  process.env.CORS_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000'
)
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

@WebSocketGateway({
  cors: {
    origin: allowedWsOrigins,
    credentials: true,
  },
})
export class ChatRagGateway {
  @WebSocketServer()
  server: Server;

  constructor(
    private readonly chatRagService: ChatRagService,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly quotaGuard: QuotaGuard,
  ) {}

  private extractRequesterId(client: Socket): string | undefined {
    const authHeader =
      client.handshake.auth?.token ||
      client.handshake.headers?.authorization ||
      '';
    const rawToken =
      typeof authHeader === 'string'
        ? authHeader.replace(/^Bearer\s+/i, '').trim()
        : '';
    if (!rawToken) return undefined;
    try {
      const payload = this.jwtService.verify(rawToken);
      return payload?.sub as string | undefined;
    } catch {
      return undefined;
    }
  }

  @SubscribeMessage(ChatEvent.SEND_MESSAGE)
  async handleMessage(
    @MessageBody()
    data: { sessionId: string; content: string; imageBase64?: string },
    @ConnectedSocket() client: Socket,
  ) {
    const { sessionId, content, imageBase64 } = data;
    const requesterId = this.extractRequesterId(client);
    if (!requesterId) {
      client.emit(ChatEvent.MESSAGE_ERROR, {
        sessionId,
        error: 'Unauthorized WebSocket connection',
      });
      return;
    }

    try {
      const user = await this.prisma.user.findUnique({
        where: { id: requesterId },
        select: { id: true, role: true, schoolId: true, isActive: true },
      });
      if (!user || !user.isActive) {
        client.emit(ChatEvent.MESSAGE_ERROR, {
          sessionId,
          error: 'Tài khoản không hợp lệ hoặc đã bị khóa.',
        });
        return;
      }
      if (
        user.role !== Role.STUDENT &&
        user.role !== Role.TEACHER &&
        user.role !== Role.ADMIN &&
        user.role !== Role.SCHOOL_ADMIN
      ) {
        client.emit(ChatEvent.MESSAGE_ERROR, {
          sessionId,
          error: 'Vai trò hiện tại không có quyền sử dụng gia sư AI.',
        });
        return;
      }

      await this.quotaGuard.verifyQuotaForUser({
        id: user.id,
        role: user.role,
        schoolId: user.schoolId,
      });

      await this.chatRagService.sendMessageStream(
        sessionId,
        content,
        imageBase64,
        (chunk) => {
          client.emit(ChatEvent.MESSAGE_CHUNK, { sessionId, chunk });
        },
        requesterId,
      );
      client.emit(ChatEvent.MESSAGE_COMPLETE, { sessionId });
    } catch (e: any) {
      client.emit(ChatEvent.MESSAGE_ERROR, { sessionId, error: e.message });
    }
  }
}
