import {
  stripReasoningBlocks,
  stripRedundantSubjectPreamble,
  sanitizeCjkLeakage,
  shouldEnableQwenThinking,
  isSelfHostedAiEnabled,
  isGroqAiEnabled,
  createChatModelAdapter,
  GroqChatModel,
  OllamaChatModel,
  OllamaEmbeddingsAdapter,
} from './ai-provider.adapter';

describe('AiProviderAdapter (Qwen3-8B / Ollama & Gemini)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('stripReasoningBlocks', () => {
    it('strips <think>...</think> blocks from Qwen3-8B output cleanly', () => {
      const rawOutput = `<think>
Học sinh đang hỏi phương trình bậc hai 2x^2 - 7x + 3 = 0.
Tài liệu lớp 9 trang 4 có công thức Delta = b^2 - 4ac.
</think>
Bài toán $2x^2 - 7x + 3 = 0$ thuộc dạng phương trình bậc hai một ẩn.`;

      expect(stripReasoningBlocks(rawOutput)).toBe(
        'Bài toán $2x^2 - 7x + 3 = 0$ thuộc dạng phương trình bậc hai một ẩn.',
      );
    });

    it('strips orphan and repeated </think> tags from Qwen3-8B non-thinking output', () => {
      const rawOutput = `</think>\n\n</think>\n\nChào em! Hôm nay chúng ta học Tiếng Anh lớp 6 nhé.`;
      expect(stripReasoningBlocks(rawOutput)).toBe(
        'Chào em! Hôm nay chúng ta học Tiếng Anh lớp 6 nhé.',
      );
    });

    it('sanitizes CJK token leakage into clean Vietnamese text', () => {
      expect(sanitizeCjkLeakage('Tinh thần tự纠 lỗi đáng khen!')).toBe(
        'Tinh thần tự sửa lỗi đáng khen!',
      );
      expect(
        stripReasoningBlocks('</think>\nTinh thần tự纠 lỗi đáng khen!'),
      ).toBe('Tinh thần tự sửa lỗi đáng khen!');
    });

    it('removes redundant subject-scope preamble when real answer follows, but preserves refusals', () => {
      const redundant =
        'Chào em! Hiện tại chúng ta đang ở trong phiên học môn Tiếng Anh (Lớp 6) nên Thầy/Cô AI chỉ hỗ trợ giải đáp kiến thức thuộc môn này.\nCâu của em "I goes to school" chưa đúng vì chủ ngữ I đi với go.';
      expect(stripRedundantSubjectPreamble(redundant)).toBe(
        'Câu của em "I goes to school" chưa đúng vì chủ ngữ I đi với go.',
      );

      const refusal =
        'Chào em! Hiện tại chúng ta đang ở trong phiên học môn Tiếng Anh (Lớp 6) nên Thầy/Cô AI chỉ hỗ trợ giải đáp môn này. Em vui lòng chuyển sang phiên học môn Toán nhé!';
      expect(stripRedundantSubjectPreamble(refusal)).toBe(refusal);
    });

    it('returns original text when no <think> block is present', () => {
      expect(stripReasoningBlocks('Xin chào học sinh!')).toBe(
        'Xin chào học sinh!',
      );
    });

    it('strips duplicate manual trailing "Nguồn tham khảo: [...]" line', () => {
      const raw =
        'Chào em! Đây là tóm tắt Unit 1.\n\nNguồn tham khảo: [SGK_Tieng_Anh₆_Global_Success_KNTT.pdf - Trang 8]';
      expect(stripReasoningBlocks(raw)).toBe('Chào em! Đây là tóm tắt Unit 1.');
    });
  });

  describe('isSelfHostedAiEnabled', () => {
    it('returns true when school or env provider is OLLAMA / QWEN / COLAB / hf.co/', () => {
      expect(isSelfHostedAiEnabled('OLLAMA')).toBe(true);
      expect(isSelfHostedAiEnabled('qwen3-8b-ai-tutor-vn')).toBe(true);
      expect(
        isSelfHostedAiEnabled('hf.co/student/qwen3-8b-ai-tutor-vn:Q4_K_M'),
      ).toBe(true);
    });

    it('returns false when provider is GEMINI or SYSTEM default', () => {
      process.env.AI_PROVIDER = 'GEMINI';
      expect(isSelfHostedAiEnabled('SYSTEM')).toBe(false);
    });
  });

  describe('shouldEnableQwenThinking (Adaptive Thinking)', () => {
    it('keeps fast non-thinking mode for greetings, syllabus overviews, and JSON quiz prompts', () => {
      expect(
        shouldEnableQwenThinking([
          { role: 'user', content: 'Tôi muốn học tiếng Anh lớp 6' },
        ]),
      ).toBe(false);
      expect(
        shouldEnableQwenThinking([
          {
            role: 'system',
            content:
              'Hãy biên soạn câu hỏi trắc nghiệm trả về định dạng JSON thuần túy.',
          },
          {
            role: 'user',
            content: 'Biên soạn 5 câu hỏi về phương trình bậc hai',
          },
        ]),
      ).toBe(false);
    });

    it('enables thinking mode for math/physics calculations and quiz error corrections', () => {
      expect(
        shouldEnableQwenThinking([
          {
            role: 'user',
            content:
              '<context>\nTài liệu Toán 9\n</context>\nCâu hỏi của học sinh về môn Toán lớp 9: Giải phương trình 2x^2 - 7x + 3 = 0',
          },
        ]),
      ).toBe(true);
      expect(
        shouldEnableQwenThinking([
          {
            role: 'user',
            content:
              'Vì sao em làm sai câu này? Em đã chọn A nhưng đáp án đúng là B.',
          },
        ]),
      ).toBe(true);
    });
  });

  describe('OllamaChatModel & OllamaEmbeddingsAdapter', () => {
    it('invokes Ollama /api/chat with num_ctx=8192, Adaptive Thinking, and strips <think> tags', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            message: {
              content:
                '<think>Phân tích dạng toán...</think>Hướng dẫn giải từng bước theo tài liệu lớp.',
            },
          }),
      } as unknown as Response);

      const model = new OllamaChatModel({
        baseUrl: 'https://colab-tunnel.trycloudflare.com/',
        model: 'qwen3-8b-ai-tutor-vn',
      });

      const res = await model.invoke('Giải phương trình 2x^2 - 7x + 3 = 0');
      expect(res.content).toBe('Hướng dẫn giải từng bước theo tài liệu lớp.');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://colab-tunnel.trycloudflare.com/api/chat',
        expect.objectContaining({
          method: 'POST',
        }),
      );
      const rawBody = fetchSpy.mock.calls[0]?.[1]?.body;
      const sentBody = JSON.parse(
        typeof rawBody === 'string' ? rawBody : '{}',
      ) as {
        think?: boolean;
        options?: { num_ctx?: number; repeat_penalty?: number };
      };
      expect(sentBody.think).toBe(true);
      expect(sentBody.options?.num_ctx).toBe(8192);
      expect(sentBody.options?.repeat_penalty).toBe(1.08);

      fetchSpy.mockRestore();
    });

    it('streams Ollama /api/chat while stripping orphan and split </think> tags', async () => {
      const encoder = new TextEncoder();
      const chunks = [
        JSON.stringify({ message: { content: '</' } }) + '\n',
        JSON.stringify({ message: { content: 'think>' } }) + '\n',
        JSON.stringify({ message: { content: '\n\n</think>\n\n' } }) + '\n',
        JSON.stringify({ message: { content: 'Chào em! ' } }) + '\n',
        JSON.stringify({
          message: { content: '<think>suy nghĩ nội bộ</think>' },
        }) + '\n',
        JSON.stringify({
          message: { content: 'Chúng ta bắt đầu Unit 1 nhé.' },
        }) + '\n',
      ];

      let idx = 0;
      const mockStream = {
        getReader: () => ({
          read: () => {
            if (idx >= chunks.length) {
              return Promise.resolve({ done: true, value: undefined });
            }
            const value = encoder.encode(chunks[idx++]);
            return Promise.resolve({ done: false, value });
          },
        }),
      };

      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      } as unknown as Response);

      const model = new OllamaChatModel({
        baseUrl: 'https://colab-tunnel.trycloudflare.com',
        model: 'qwen3-8b-ai-tutor-vn',
      });

      const stream = await model.stream('em muốn học tiếng anh');
      let combined = '';
      for await (const chunk of stream) {
        if (typeof chunk.content === 'string') combined += chunk.content;
      }

      expect(combined).toBe('Chào em! Chúng ta bắt đầu Unit 1 nhé.');
      fetchSpy.mockRestore();
    });

    it('embeds documents via Ollama /api/embed endpoint', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            embeddings: [[0.12, -0.34, 0.56]],
          }),
      } as unknown as Response);

      const embedder = new OllamaEmbeddingsAdapter({
        baseUrl: 'https://colab-tunnel.trycloudflare.com',
        model: 'bge-m3',
      });

      const vector = await embedder.embedQuery(
        'Định lý Pytago trong tam giác vuông',
      );
      expect(vector).toEqual([0.12, -0.34, 0.56]);

      fetchSpy.mockRestore();
    });
  });

  describe('GroqChatModel & isGroqAiEnabled', () => {
    it('detects GROQ provider via env, model prefix, or gsk_ BYOK key', () => {
      process.env.AI_PROVIDER = 'GROQ';
      expect(isGroqAiEnabled('SYSTEM')).toBe(true);
      expect(isSelfHostedAiEnabled('qwen/qwen3.8-27b')).toBe(false);
      expect(isGroqAiEnabled('qwen/qwen3.8-27b')).toBe(true);
      expect(isGroqAiEnabled('openai/gpt-oss-120b')).toBe(true);

      process.env.AI_PROVIDER = 'GEMINI';
      expect(isGroqAiEnabled('BYOK', 'gsk_test_123456')).toBe(true);
      expect(isGroqAiEnabled('SYSTEM')).toBe(false);
    });

    it('creates GroqChatModel from factory when AI_PROVIDER=GROQ', () => {
      process.env.AI_PROVIDER = 'GROQ';
      process.env.GROQ_API_KEY = 'gsk_test_key';
      const adapter = createChatModelAdapter({ maxOutputTokens: 2048 });
      expect(adapter).toBeInstanceOf(GroqChatModel);
    });

    it('invokes Groq chat completions and auto-delegates image_url to vision fallback when GROQ_VISION_MODEL is empty', async () => {
      const visionFallback = {
        invoke: jest.fn().mockResolvedValue({ content: '[{"title":"Toán"}]' }),
        stream: jest.fn(),
      };

      const model = new GroqChatModel({
        apiKey: 'gsk_test_key',
        model: 'openai/gpt-oss-120b',
        visionModel: '',
        visionFallbackAdapter: visionFallback,
      });

      const res = await model.invoke([
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Đọc ảnh TKB' },
            { type: 'image_url', image_url: 'data:image/png;base64,AAAA' },
          ],
        },
      ]);

      expect(res.content).toBe('[{"title":"Toán"}]');
      expect(visionFallback.invoke).toHaveBeenCalledTimes(1);
    });

    it('streams Groq SSE chunks and strips <think> blocks cleanly', async () => {
      const encoder = new TextEncoder();
      const frames = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: '<think>nháp</think>' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Chào em! ' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'Số nguyên tố nhỏ nhất là 2.' } }] })}\n\n`,
        'data: [DONE]\n\n',
      ];

      let idx = 0;
      const mockStream = {
        getReader: () => ({
          read: () => {
            if (idx >= frames.length) {
              return Promise.resolve({ done: true, value: undefined });
            }
            return Promise.resolve({
              done: false,
              value: encoder.encode(frames[idx++]),
            });
          },
          releaseLock: () => undefined,
        }),
      };

      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        body: mockStream,
      } as unknown as Response);

      const model = new GroqChatModel({
        apiKey: 'gsk_test_key',
        model: 'qwen/qwen3.8-27b',
      });

      const stream = await model.stream('Số nguyên tố là gì?');
      let combined = '';
      for await (const chunk of stream) {
        if (typeof chunk.content === 'string') combined += chunk.content;
      }

      expect(combined).toBe('Chào em! Số nguyên tố nhỏ nhất là 2.');
      fetchSpy.mockRestore();
    });
  });
});
