import {
  stripReasoningBlocks,
  stripRedundantSubjectPreamble,
  sanitizeCjkLeakage,
  shouldEnableQwenThinking,
  extractBalancedJson,
  isSafeCustomAiUrl,
  isSelfHostedAiEnabled,
  isGroqAiEnabled,
  createChatModelAdapter,
  GroqChatModel,
  OllamaChatModel,
  OllamaEmbeddingsAdapter,
} from './ai-provider.adapter';
import { detectOutOfGradeQuery } from '../chat-rag/curriculum-guardrail';
import {
  areStoredChunksGarbagePageMarkers,
  chunkExamQuestionBlocks,
  cleanExtractedQuestionContent,
  cleanPdfExtractedText,
  extractExamQuestionBlocks,
  hasMeaningfulPdfText,
  parseJsonArrayResilient,
  sanitizeMathAndMarkdownText,
  splitExamAndAnswerSections,
  stripExamEndMarkers,
  validateAndNormalizePdfBuffer,
} from './pdf-ocr.util';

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

  describe('Pre-Defense Regression Suite (AI Vision Fallback, JSON, SSRF & Guardrail)', () => {
    it('strips italic *Nguồn tham khảo: [...]* lines cleanly', () => {
      const raw =
        'Chào em! Đây là lời giải chi tiết.\n\n*Nguồn tham khảo: [SGK_Toan_6_Tap_1.pdf - Trang 6]*';
      expect(stripReasoningBlocks(raw)).toBe(
        'Chào em! Đây là lời giải chi tiết.',
      );
    });

    it('keeps fast non-thinking mode for essay JSON grading prompts', () => {
      expect(
        shouldEnableQwenThinking([
          {
            role: 'system',
            content:
              'Bạn là hệ thống chấm bài tự luận công tâm. Chỉ trả về một đối tượng JSON hợp lệ bằng tiếng Việt.',
          },
          {
            role: 'user',
            content:
              'Đề bài: Tính x + 2 = 5. Bài làm của học sinh: x = 3. CHỈ trả về một đối tượng JSON hợp lệ.',
          },
        ]),
      ).toBe(false);
    });

    it('extracts balanced JSON cleanly even with trailing commentary or <think> tags', () => {
      const messy =
        '<think>nháp</think>\n```json\n{"isCorrect": true, "errorAnalysis": null}\n```\nChúc em học tốt {extra}!';
      expect(JSON.parse(extractBalancedJson(messy))).toEqual({
        isCorrect: true,
        errorAnalysis: null,
      });
    });

    it('blocks private/loopback/metadata SSRF URLs while allowing public HTTPS tunnels', () => {
      expect(isSafeCustomAiUrl('https://colab-demo.trycloudflare.com')).toBe(
        true,
      );
      expect(isSafeCustomAiUrl('http://127.0.0.1:11434')).toBe(false);
      expect(isSafeCustomAiUrl('http://169.254.169.254/latest/meta-data')).toBe(
        false,
      );
      expect(isSafeCustomAiUrl('http://10.0.0.5:8080')).toBe(false);
    });

    it('delegates OllamaChatModel image_url (both string and object) to visionFallbackAdapter', async () => {
      const visionFallback = {
        invoke: jest.fn().mockResolvedValue({ content: 'Ảnh bài tập hợp lệ' }),
        stream: jest.fn(),
      };
      const model = new OllamaChatModel({
        baseUrl: 'https://colab-demo.trycloudflare.com',
        model: 'qwen3-8b-ai-tutor-vn',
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
      expect(res.content).toBe('Ảnh bài tập hợp lệ');
      expect(visionFallback.invoke).toHaveBeenCalledTimes(1);
    });

    it('does not falsely block valid curriculum questions in detectOutOfGradeQuery', () => {
      expect(
        detectOutOfGradeQuery(9, 'Toán', 'Em muốn ôn thi vào lớp 10 môn Toán')
          .isOutOfGrade,
      ).toBe(false);
      expect(
        detectOutOfGradeQuery(
          7,
          'Toán',
          'Tìm x, y biết x/3 = y/5 và x + y = 24',
        ).isOutOfGrade,
      ).toBe(false);
      expect(
        detectOutOfGradeQuery(
          6,
          'Tiếng Anh',
          'Giải thích cho em thì quá khứ đơn (Past Simple) Unit 9',
        ).isOutOfGrade,
      ).toBe(false);
      expect(
        detectOutOfGradeQuery(
          6,
          'Khoa học tự nhiên',
          'Quá trình quang hợp diễn ra ở bào quan nào của tế bào thực vật?',
        ).isOutOfGrade,
      ).toBe(false);
      expect(
        detectOutOfGradeQuery(
          7,
          'Khoa học tự nhiên',
          'Nguyên tử có tối đa bao nhiêu electron ở lớp 1 và lớp 2?',
        ).isOutOfGrade,
      ).toBe(false);
      // Still catches true out-of-grade questions (including unaccented Vietnamese!)
      expect(
        detectOutOfGradeQuery(7, 'Toán', 'Tinh dao ham cua ham so y = x^3')
          .isOutOfGrade,
      ).toBe(true);
    });

    it('detects pdf-parse v2 synthetic "-- X of Y --" scanned PDF markers as empty so OCR triggers cleanly', () => {
      const scannedMarkerOnly =
        '\n\n-- 1 of 6 --\n\n\n-- 2 of 6 --\n\n-- 3 of 6 --\n';
      expect(cleanPdfExtractedText(scannedMarkerOnly)).toBe('');
      expect(hasMeaningfulPdfText(scannedMarkerOnly)).toBe(false);
      expect(
        areStoredChunksGarbagePageMarkers([
          { content: '-- 1 of 6 --' },
          { content: '-- 2 of 6 --' },
        ]),
      ).toBe(true);

      const realExamText =
        '-- 1 of 6 --\nCâu 1. Trên tập hợp số nguyên Z, kết quả đúng của 18 + (-25) là:\nA. 43  B. -43  C. 7  D. -7';
      expect(hasMeaningfulPdfText(realExamText)).toBe(true);
      expect(
        areStoredChunksGarbagePageMarkers([{ content: realExamText }]),
      ).toBe(false);
    });

    it('sanitizes raw LaTeX ($...$, \\frac, powers), fake OCR image tags, and collapsed Markdown tables cleanly', () => {
      expect(
        sanitizeMathAndMarkdownText('Tổng $\\frac{1}{2} + \\frac{-3}{4}$ bằng'),
      ).toBe('Tổng 1/2 + (-3)/4 bằng');

      expect(sanitizeMathAndMarkdownText('$11$ chiếc.')).toBe('11 chiếc.');
      expect(sanitizeMathAndMarkdownText('$110$ chiếc.')).toBe('110 chiếc.');

      expect(
        sanitizeMathAndMarkdownText(
          'Cho $M = \\frac{1}{3} + \\frac{2}{3^2} + \\dots + \\frac{2023}{3^{2023}}$. So sánh $M$ với $\\frac{3}{4}$.',
        ),
      ).toBe('Cho M = 1/3 + 2/3² + … + 2023/3²⁰²³. So sánh M với 3/4.');

      const carQuestionRaw =
        'Một cửa hàng bán ô tô thống kê số lượng ô tô bán được trong bốn quý năm 2021 được kết quả như sau. Tổng số xe bán được trong bốn quý là | Quý 1 | ![car](image) ![car](image) ![car](image) | | :--- | :--- | | Quý 2 | ![car](image) ![car](image) ![car](image) ![car](image) | | Quý 3 | ![car](image) ![car](image) ![car](image) | | Quý 4 | ![car](image) ![car](image) ![car](image) | ![car_legend](image): $10$ chiếc xe; ![car_half](image): $5$ chiếc xe';

      const cleanedCarQuestion = sanitizeMathAndMarkdownText(carQuestionRaw);
      expect(cleanedCarQuestion).not.toContain('$');
      expect(cleanedCarQuestion).not.toContain('![car]');
      expect(cleanedCarQuestion).not.toContain(':---');
      expect(cleanedCarQuestion).toContain('• Quý 1: 🚗 🚗 🚗');
      expect(cleanedCarQuestion).toContain('• Quý 2: 🚗 🚗 🚗 🚗');
      expect(cleanedCarQuestion).toContain(
        '1 🚗: 10 chiếc xe; nửa 🚗: 5 chiếc xe',
      );
    });

    it('cleanly separates top Exam Questions section from bottom Official Answer Key section without false positives', () => {
      const hk2Pages = [
        {
          pageNumber: 1,
          text: 'A. TRẮC NGHIỆM KHÁCH QUAN\nPhần I: Câu trắc nghiệm nhiều phương án lựa chọn\nCâu 1. Số đối của 5/7 là:\nA. -5/7  B. 5/7  C. 7/5  D. -7/5\nCâu 3. Tổng 1/2 + (-3)/4 bằng:\nA. -1/4  B. 1/4  C. -2/6  D. 5/4',
        },
        {
          pageNumber: 2,
          text: 'Phần III: Trả lời ngắn (1 điểm)\nHãy viết câu trả lời/ đáp án vào bài làm mà không cần trình bày lời giải chi tiết.\nCâu 14. Giá niêm yết 120 000 đồng, giảm 20%.\nB. TỰ LUẬN (5,0 điểm)\nBài 1. Tìm x: a) x + 8,5 = 21,7\n----HẾT----',
        },
        {
          pageNumber: 3,
          text: 'HƯỚNG DẪN CHẤM BÀI KIỂM TRA HỌC KÌ II\nMÔN TOÁN 6\nCâu | 1 | 2 | 3\nĐáp án | A | C | A\nB. TỰ LUẬN: Bài 1: a) x = 13,2',
        },
      ];

      const splitHk2 = splitExamAndAnswerSections(hk2Pages);
      expect(splitHk2.hasExplicitAnswerSection).toBe(true);
      expect(splitHk2.examPageNumbers).toEqual([1, 2]);
      expect(splitHk2.answerPageNumbers).toEqual([3]);
      expect(splitHk2.examText).toContain('Câu 14');
      expect(splitHk2.examText).toContain('Bài 1. Tìm x');
      expect(splitHk2.examText).not.toContain('HƯỚNG DẪN CHẤM');
      expect(splitHk2.answerKeyText).toContain('HƯỚNG DẪN CHẤM');
      expect(splitHk2.answerKeyText).toContain('x = 13,2');

      const noAnswerPages = [
        {
          pageNumber: 1,
          text: 'ĐỀ KIỂM TRA 15 PHÚT TOÁN 6\nCâu 1. Kết quả 2 + 3 là:\nA. 4  B. 5  C. 6  D. 7',
        },
      ];
      const splitNoAns = splitExamAndAnswerSections(noAnswerPages);
      expect(splitNoAns.hasExplicitAnswerSection).toBe(false);
      expect(splitNoAns.answerKeyText).toBe('');
      expect(splitNoAns.examText).toContain('Câu 1');
    });

    it('extracts all Vietnamese exam question blocks (including Câu 6 (0,5 điểm) & Bài 1..3), strips ----HẾT----, and salvages truncated JSON arrays', () => {
      const fullExamText = [
        'A. TRẮC NGHIỆM KHÁCH QUAN',
        'Phần I: Câu trắc nghiệm nhiều phương án lựa chọn',
        ...Array.from(
          { length: 12 },
          (_, i) =>
            `Câu ${i + 1}. Nội dung câu trắc nghiệm số ${i + 1}\nA. 1  B. 2  C. 3  D. 4`,
        ),
        'Phần II: Câu trắc nghiệm đúng, sai',
        'Câu 13. Bảng dữ liệu lớp 6A.\na) Ý a\nb) Ý b\nc) Ý c\nd) Ý d',
        'Phần III: Trả lời ngắn (1 điểm)',
        'Hãy viết câu trả lời/ đáp án vào bài làm mà không cần trình bày lời giải chi tiết.',
        'Câu 14. Giá niêm yết 120 000 đồng, giảm 20%.',
        'Câu 15: Các góc có trong hình vẽ bên là ...',
        'B. TỰ LUẬN (5,0 điểm)',
        'Bài 1. (1,5 điểm) Tìm x\na) x + 8,5 = 21,7\nb) x - 1/3 = (-4)/3',
        'Bài 2. (1 điểm) Một lớp học có 40 học sinh.\na) Tính số học sinh mỗi loại.',
        'Bài 3. (2 điểm) Cho đường thẳng xy.\na) Vẽ hình.\nb) Tính AB.',
        'Câu 6 (0,5 điểm). Cho M = 1/3 + 2/3² + ... + 2023/3²⁰²³. So sánh M với 3/4.',
        '----HẾT----',
      ].join('\n');

      const blocks = extractExamQuestionBlocks(fullExamText);
      expect(blocks).toHaveLength(19);
      expect(blocks[0].label).toBe('Câu 1');
      expect(blocks[14].label).toBe('Câu 15');
      expect(blocks[15].label).toBe('Bài 1');
      expect(blocks[18].label).toBe('Câu 6');
      expect(blocks[18].rawText).not.toContain('HẾT');
      expect(stripExamEndMarkers('Cho M = 1/3.\n----HẾT----')).toBe(
        'Cho M = 1/3.',
      );

      const chunks = chunkExamQuestionBlocks(fullExamText, 6, 3400);
      expect(chunks.length).toBeGreaterThanOrEqual(3);
      const totalChunkBlocks = chunks.reduce(
        (sum, c) => sum + c.blocks.length,
        0,
      );
      expect(totalChunkBlocks).toBe(19);

      // Resilient JSON parser rescues all completed objects even if LLM output is truncated mid-array
      const truncatedJson =
        '[{"content": "Câu 1", "options": ["1", "2"]}, {"content": "Câu 2", "options": ["3", "4"]}, {"content": "Câu 3 bị cắt dở';
      const salvaged = parseJsonArrayResilient(truncatedJson);
      expect(salvaged).toHaveLength(2);
      expect(salvaged[1].content).toBe('Câu 2');

      // Strip leaked page markers, next-section headers, and truncated exam instructions from individual question content
      const noisyQuestion = [
        'Khi điều tra về hình thức biểu diễn dự thi văn nghệ ngày 20/11:',
        '• Hát: 11 (Số bạn chọn)',
        'd) Hình thức biểu diễn được chọn nhiều nhất là diễn kịch.',
        '',
        '--- Trang 3 ---',
        'Phần III: Trả lời ngắn (1 điểm)',
        'Hãy viết câu trả lời/',
      ].join('\n');
      const cleanedQuestion = cleanExtractedQuestionContent(noisyQuestion);
      expect(cleanedQuestion).toContain('là diễn kịch.');
      expect(cleanedQuestion).not.toContain('Trang 3');
      expect(cleanedQuestion).not.toContain('Phần III');
      expect(cleanedQuestion).not.toContain('Hãy viết câu trả lời');
    });

    it('validates PDF magic bytes within first 1024 bytes (BOM/preamble safe) and diagnoses disguised non-PDF files', () => {
      const pdfWithBom = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf, 0x20, 0x0a]),
        Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii'),
      ]);
      const normalized = validateAndNormalizePdfBuffer(pdfWithBom);
      expect(normalized.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      const fakeDocx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
      expect(() => validateAndNormalizePdfBuffer(fakeDocx)).toThrow(/Word/i);

      const fakeHtml = Buffer.from(
        '<!DOCTYPE html><html><body>Login</body></html>',
      );
      expect(() => validateAndNormalizePdfBuffer(fakeHtml)).toThrow(/HTML/i);
    });
  });
});
