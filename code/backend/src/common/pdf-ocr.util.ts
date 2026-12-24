import { BadRequestException, Logger } from '@nestjs/common';
import {
  GroqChatModel,
  ocrPdfBufferWithGemini,
  stripReasoningBlocks,
} from './ai-provider.adapter';

const logger = new Logger('PdfOcrUtil');

export const MAX_SCAN_OCR_PAGES = 16;

/**
 * Loại bỏ các dòng đánh số trang giả do pdf-parse v2 tự chèn (VD: "-- 1 of 6 --", "-- 2 of 6 --")
 * và kiểm tra xem văn bản có thực sự chứa nội dung chữ đọc được hay chỉ là trang ảnh scan trống.
 */
export function cleanPdfExtractedText(raw: string): string {
  return String(raw || '')
    .replace(/\0/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function hasMeaningfulPdfText(text: string): boolean {
  const cleaned = cleanPdfExtractedText(text);
  const meaningfulChars = cleaned.replace(/[^\p{L}\p{N}]/gu, '');
  return meaningfulChars.length >= 20;
}

export function areStoredChunksGarbagePageMarkers(
  chunks: Array<{ content?: string | null }>,
): boolean {
  if (!chunks || chunks.length === 0) return true;
  return chunks.every((ch) => !hasMeaningfulPdfText(ch.content || ''));
}

interface PdfParseV2Instance {
  getText: () => Promise<{
    pages?: Array<{ num?: number; text?: string }>;
    text?: string;
    total?: number;
  }>;
  getImage: (opts?: { imageDataUrl?: boolean }) => Promise<{
    pages?: Array<{
      pageNumber: number;
      images?: Array<{ dataUrl?: string }>;
    }>;
  }>;
  destroy: () => Promise<void>;
}

/**
 * Trích xuất nhanh lớp chữ có sẵn trong file PDF (không gọi OCR mạng, chạy < 300ms).
 * Tự động lọc bỏ marker giả "-- 1 of 6 --" của pdf-parse v2 để nhận diện chuẩn xác PDF scan ảnh.
 */
export async function extractSelectablePdfPages(
  buffer: Buffer,
  maxPages = 400,
): Promise<{
  pages: Array<{ pageNumber: number; text: string }>;
  totalPages: number;
}> {
  const pdfParseMod = (await import('pdf-parse')) as unknown as {
    PDFParse: new (opts: { data: Uint8Array }) => PdfParseV2Instance;
  };

  const parser = new pdfParseMod.PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    const totalPages = Number(result.total || result.pages?.length || 1);

    if (totalPages > maxPages) {
      throw new BadRequestException(
        `Tài liệu vượt quá giới hạn ${maxPages} trang (hiện có ${totalPages} trang).`,
      );
    }

    const rawPages =
      Array.isArray(result.pages) && result.pages.length > 0
        ? result.pages
        : result.text
          ? [{ num: 1, text: result.text }]
          : [];

    const pages = rawPages
      .map((p, idx) => ({
        pageNumber: Number(p.num || idx + 1),
        text: cleanPdfExtractedText(p.text || ''),
      }))
      .filter((p) => hasMeaningfulPdfText(p.text));

    return { pages, totalPages };
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

/**
 * Fallback OCR đa tầng bằng Groq Vision (Llama 4 Scout / Vision model) trực tiếp từ ảnh trang nhúng trong PDF.
 * Hoạt động ngay cả khi hệ thống chỉ có GROQ_API_KEY (không có hoặc hết quota GEMINI_API_KEY).
 */
async function ocrPdfPagesWithGroqVision(
  buffer: Buffer,
  fileName: string,
): Promise<Array<{ pageNumber: number; text: string }>> {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!groqKey || groqKey.includes('placeholder')) {
    return [];
  }

  const visionModel =
    (process.env.GROQ_VISION_MODEL || '').trim() ||
    'meta-llama/llama-4-scout-17b-16e-instruct';

  const pdfParseMod = (await import('pdf-parse')) as unknown as {
    PDFParse: new (opts: { data: Uint8Array }) => PdfParseV2Instance;
  };

  const parser = new pdfParseMod.PDFParse({ data: new Uint8Array(buffer) });
  const pageImageInputs: Array<{ pageNumber: number; dataUrl: string }> = [];

  try {
    const imgResult = await parser.getImage({ imageDataUrl: true });
    for (const p of (imgResult.pages || []).slice(0, MAX_SCAN_OCR_PAGES)) {
      // Chọn ảnh lớn nhất trên trang (thường là ảnh chụp nguyên trang đề/SGK)
      const validImgs = (p.images || [])
        .map((img) => img.dataUrl || '')
        .filter((u) => u.startsWith('data:image/') && u.length < 3_900_000)
        .sort((a, b) => b.length - a.length);
      if (validImgs[0]) {
        pageImageInputs.push({
          pageNumber: Number(p.pageNumber || pageImageInputs.length + 1),
          dataUrl: validImgs[0],
        });
      }
    }
  } catch (err) {
    logger.warn(
      `PDF embedded image extraction skipped for ${fileName}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return [];
  } finally {
    await parser.destroy().catch(() => undefined);
  }

  if (pageImageInputs.length === 0) {
    return [];
  }

  const groqVision = new GroqChatModel({
    apiKey: groqKey,
    model: visionModel,
    visionModel,
    temperature: 0.1,
    maxOutputTokens: 2048,
    isVisionTask: true,
  });

  const results: Array<{ pageNumber: number; text: string }> = [];
  const concurrency = 2;
  let cursor = 0;

  const ocrSinglePage = async (item: {
    pageNumber: number;
    dataUrl: string;
  }) => {
    try {
      const prompt = [
        `Hãy đọc CHÍNH XÁC toàn bộ nội dung chữ, câu hỏi (Câu 1, Câu 2, Bài 1...), các đáp án A/B/C/D, bảng đáp án và lời giải có trong hình ảnh trang ${item.pageNumber} của tài liệu "${fileName}".`,
        `Dùng ký hiệu toán học Unicode rõ ràng (², ³, ⁴, ⁵, ₁, ₂, √, ×, ·, ≥, ≤, ≠, ⇒, ℤ, ℕ), KHÔNG dùng LaTeX phức tạp.`,
        `Chỉ trả về nguyên văn nội dung đọc được trên trang này, không thêm lời bình luận thừa.`,
      ].join('\n');

      const resp = await Promise.race([
        groqVision.invoke([
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: item.dataUrl } },
            ],
          },
        ]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('GROQ_OCR_TIMEOUT')), 25_000),
        ),
      ]);

      const text = stripReasoningBlocks(
        typeof resp.content === 'string' ? resp.content : '',
      ).trim();
      if (hasMeaningfulPdfText(text)) {
        results.push({ pageNumber: item.pageNumber, text });
      }
    } catch (err) {
      logger.warn(
        `Groq Vision OCR page ${item.pageNumber} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, pageImageInputs.length) },
      async () => {
        while (cursor < pageImageInputs.length) {
          const current = pageImageInputs[cursor++];
          await ocrSinglePage(current);
        }
      },
    ),
  );

  return results.sort((a, b) => a.pageNumber - b.pageNumber);
}

/**
 * Trích xuất toàn bộ nội dung PDF (ưu tiên lớp chữ gốc -> nếu là PDF scan ảnh tự động OCR qua Gemini -> fallback Groq Vision).
 */
export async function extractPdfPagesWithOcrFallback(
  buffer: Buffer,
  fileName = 'document.pdf',
  maxPages = 400,
): Promise<{
  pages: Array<{ pageNumber: number; text: string }>;
  totalPages: number;
  usedOcr: boolean;
}> {
  const { pages: selectablePages, totalPages } =
    await extractSelectablePdfPages(buffer, maxPages);

  if (selectablePages.length > 0) {
    return { pages: selectablePages, totalPages, usedOcr: false };
  }

  logger.log(
    `PDF "${fileName}" (${totalPages} pages) has no selectable text — triggering multi-tier OCR (Gemini PDF -> Groq Vision)...`,
  );

  // Tầng 1: Gemini Native PDF Vision (đọc cả 6 trang trong 1 request, độ chính xác công thức Toán cực cao)
  const geminiPages = await ocrPdfBufferWithGemini(buffer, fileName);
  const validGeminiPages = geminiPages
    .map((p) => ({
      pageNumber: p.pageNumber,
      text: cleanPdfExtractedText(p.text),
    }))
    .filter((p) => hasMeaningfulPdfText(p.text));

  if (validGeminiPages.length > 0) {
    return {
      pages: validGeminiPages,
      totalPages: Math.max(totalPages, validGeminiPages.length),
      usedOcr: true,
    };
  }

  // Tầng 2: Groq Vision (Llama 4 Scout) trích thẳng từ ảnh trang nhúng trong PDF — hoạt động 100% chỉ với GROQ_API_KEY!
  const groqPages = await ocrPdfPagesWithGroqVision(buffer, fileName);
  if (groqPages.length > 0) {
    return {
      pages: groqPages,
      totalPages: Math.max(totalPages, groqPages.length),
      usedOcr: true,
    };
  }

  return { pages: [], totalPages, usedOcr: false };
}
