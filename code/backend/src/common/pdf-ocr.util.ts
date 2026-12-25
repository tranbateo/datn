import { BadRequestException, Logger } from '@nestjs/common';
import {
  GroqChatModel,
  ocrPdfBufferWithGemini,
  stripReasoningBlocks,
} from './ai-provider.adapter';

const logger = new Logger('PdfOcrUtil');

export const MAX_SCAN_OCR_PAGES = 16;

/**
 * Xác thực chữ ký magic bytes của file PDF theo chuẩn ISO 32000-1:
 * - Chữ ký `%PDF-` có thể nằm trong 1024 byte đầu (hỗ trợ PDF có UTF-8 BOM, khoảng trắng hoặc preamble đầu file).
 * - Nếu hợp lệ và offset > 0, tự cắt gọn phần byte rác đầu file để `pdf-parse` và trình duyệt đọc ổn định.
 * - Nếu KHÔNG phải PDF thật (VD: đổi đuôi từ .docx, .doc, .jpg/.png hoặc tải nhầm trang HTML lỗi), trả thông báo rõ nguyên nhân.
 */
export function validateAndNormalizePdfBuffer(buffer?: Buffer | null): Buffer {
  if (!buffer || buffer.length < 5) {
    throw new BadRequestException(
      'File PDF rỗng hoặc bị hỏng (dưới 5 byte). Vui lòng kiểm tra lại tệp trên máy tính.',
    );
  }

  const headWindow = buffer.subarray(0, Math.min(buffer.length, 1024));
  const pdfSigOffset = headWindow.indexOf('%PDF-');
  if (pdfSigOffset !== -1) {
    return pdfSigOffset === 0 ? buffer : buffer.subarray(pdfSigOffset);
  }

  // Chẩn đoán chính xác loại file thực tế để báo rõ cho giáo viên (vẫn giữ chặt bảo mật BR-DOC-001)
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const b3 = buffer[3];

  if (b0 === 0x50 && b1 === 0x4b && (b2 === 0x03 || b2 === 0x05)) {
    throw new BadRequestException(
      'File này thực chất là tài liệu Word (.docx) hoặc file nén (.zip) bị đổi đuôi sang .pdf. Vui lòng mở file bằng Word/Google Docs rồi chọn "Lưu dưới dạng (Save As) → PDF" để xuất file PDF chuẩn.',
    );
  }
  if (b0 === 0xd0 && b1 === 0xcf && b2 === 0x11 && b3 === 0xe0) {
    throw new BadRequestException(
      'File này thực chất là file Word cũ (.doc) bị đổi đuôi sang .pdf. Vui lòng mở bằng Word và xuất sang định dạng PDF chuẩn.',
    );
  }
  if (
    (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) ||
    (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47)
  ) {
    throw new BadRequestException(
      'File này thực chất là tệp hình ảnh (JPG/PNG) bị đổi đuôi sang .pdf. Vui lòng in ra PDF (Print → Save as PDF) để tạo file PDF chuẩn.',
    );
  }

  const headAscii = headWindow
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (
    headAscii.startsWith('<!doctype html') ||
    headAscii.startsWith('<html') ||
    headAscii.startsWith('<?xml')
  ) {
    throw new BadRequestException(
      'File tải về thực chất là trang web HTML (do lỗi tải từ website gốc), không phải tệp PDF thật. Vui lòng mở kiểm tra lại file trên máy tính trước khi tải lên.',
    );
  }

  throw new BadRequestException(
    'Chỉ chấp nhận định dạng file PDF chuẩn (không tìm thấy chữ ký %PDF- trong tệp). Vui lòng mở kiểm tra lại file trên máy hoặc dùng "Print → Save as PDF" để tạo lại file PDF chuẩn.',
  );
}

const SUPERSCRIPT_CHAR_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  x: 'ˣ',
  m: 'ᵐ',
  k: 'ᵏ',
};

const SUBSCRIPT_CHAR_MAP: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  n: 'ₙ',
  i: 'ᵢ',
};

function mapAllChars(
  str: string,
  table: Record<string, string>,
): string | null {
  if (!str) return null;
  let out = '';
  for (const ch of str) {
    if (!table[ch]) return null;
    out += table[ch];
  }
  return out;
}

function wrapFractionPart(expr: string): string {
  const trimmed = expr.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z0-9πΔℕℤℚℝℂ⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉.,]+$/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return trimmed;
  }
  return `(${trimmed})`;
}

function replaceFakeOcrImageTags(input: string): string {
  return input.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, rawAlt: string) => {
    const alt = rawAlt.trim().toLowerCase();
    const isHalf = /half|nua|nửa|0[.,]5/.test(alt);
    const isLegend = /legend|key|quy_uoc|quy uoc|full|whole/.test(alt);

    let icon = '';
    if (/car|oto|ô tô|xe/.test(alt)) icon = '🚗';
    else if (/star|sao/.test(alt)) icon = '⭐';
    else if (/apple|tao|táo/.test(alt)) icon = '🍎';
    else if (/book|sach|sách/.test(alt)) icon = '📘';
    else if (/tree|cay|cây/.test(alt)) icon = '🌳';
    else if (/flower|hoa/.test(alt)) icon = '🌸';
    else if (/ball|bong|bóng/.test(alt)) icon = '⚽';
    else if (/house|nha|nhà/.test(alt)) icon = '🏠';
    else if (/person|student|hoc_sinh|nguoi|người/.test(alt)) icon = '🧑';
    else if (/fish|ca|cá/.test(alt)) icon = '🐟';
    else if (/pencil|but|bút/.test(alt)) icon = '✏️';

    if (icon) {
      if (isHalf) return `nửa ${icon}`;
      if (isLegend) return `1 ${icon}`;
      return icon;
    }
    const cleanAlt = rawAlt.replace(/[_-]+/g, ' ').trim();
    if (!cleanAlt || cleanAlt.toLowerCase() === 'image') {
      return '[Hình minh họa]';
    }
    return `[Hình: ${cleanAlt}]`;
  });
}

function formatCollapsedOrMarkdownTables(input: string): string {
  let text = input;

  // 1. Tách các bảng Markdown bị ép dính trên 1 dòng: "| Quý 1 | ... | | :--- | :--- | | Quý 2 | ... |"
  text = text.replace(/\|\s*\|\s*(?=(?:[:\-\s|]+|[^|\n]+\|))/g, '|\n| ');

  // 2. Chuyển đổi từng khối dòng bảng Markdown thành danh sách gạch đầu dòng sạch, loại bỏ hoàn toàn dòng "| :--- | :--- |"
  const lines = text.split('\n');
  const outLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    // Dòng chứa 1 đoạn mở đầu câu hỏi rồi nối liền bảng Markdown trên cùng 1 dòng (VD: "Tổng số xe là | Quý 1 | 🚗 |")
    const inlineTableMatch = !trimmed.startsWith('|')
      ? trimmed.match(/\s*\|(?=\s*[^|\n]+\|)/)
      : null;
    const inlineTableIdx =
      inlineTableMatch && typeof inlineTableMatch.index === 'number'
        ? inlineTableMatch.index
        : -1;
    let prefixText = '';
    let candidateTable = trimmed;
    if (inlineTableIdx > 0 && (trimmed.match(/\|/g) || []).length >= 2) {
      prefixText = trimmed.slice(0, inlineTableIdx).trim();
      candidateTable = trimmed.slice(inlineTableIdx).trim();
    }

    if (
      candidateTable.startsWith('|') &&
      (candidateTable.match(/\|/g) || []).length >= 2
    ) {
      // Nếu phần cuối dòng sau dấu | cuối cùng còn có chú thích (VD: "| 1 🚗: 10 chiếc xe; nửa 🚗: 5 chiếc xe")
      const lastPipe = candidateTable.lastIndexOf('|');
      const tablePart = candidateTable.slice(0, lastPipe + 1);
      const trailingNote = candidateTable.slice(lastPipe + 1).trim();

      const cells = tablePart
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());

      const isSeparatorRow =
        cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));

      if (prefixText) {
        outLines.push(prefixText);
      }

      if (!isSeparatorRow) {
        const nonEmptyCells = cells.filter(Boolean);
        if (nonEmptyCells.length === 2) {
          outLines.push(`• ${nonEmptyCells[0]}: ${nonEmptyCells[1]}`);
        } else if (nonEmptyCells.length > 2) {
          outLines.push(`• ${nonEmptyCells.join(' | ')}`);
        } else if (nonEmptyCells.length === 1) {
          outLines.push(`• ${nonEmptyCells[0]}`);
        }
      }

      if (trailingNote) {
        outLines.push(trailingNote);
      }
      continue;
    }

    outLines.push(rawLine);
  }

  return outLines.join('\n');
}

function convertLatexMathCore(raw: string, isMathBlock: boolean): string {
  let text = raw;

  // Môi trường cases / hệ phương trình
  text = text.replace(
    /\\begin\{d?cases\}([\s\S]*?)\\end\{d?cases\}/g,
    (_, body: string) => {
      const rows = body
        .replace(/\\\\(?:\[[^\]]*\])?/g, '\n')
        .split('\n')
        .map((r) =>
          r
            .replace(/\s*&\s*/g, ', ')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .filter(Boolean);
      return rows.map((r) => `• ${r}`).join('\n');
    },
  );

  // Loại bỏ wrapper môi trường LaTeX khác (align, array, equation...)
  text = text
    .replace(/\\begin\{array\}(?:\[[^\]]*\])?\{[^}]*\}/g, '')
    .replace(/\\begin\{[a-zA-Z*]+\}(?:\[[^\]]*\])?/g, '')
    .replace(/\\end\{[a-zA-Z*]+\}/g, '');

  if (isMathBlock) {
    text = text.replace(/\\{2}\*?(?:\[[^\]]*\])?/g, '\n');
    text = text.replace(/\s*&\s*/g, ' ');
  } else {
    text = text.replace(/\\{2}\*?(?:\[[^\]]*\])?(?=\s*(?:\n|$))/g, '\n');
  }

  // Ký hiệu độ và số mũ/chỉ số đơn giản đổi sớm để \frac{2023}{3^{2023}} -> 2023/3²⁰²³ không bị vướng ngoặc nhọn lồng nhau
  text = text
    .replace(/\^\s*\{\s*\\circ\s*\}/g, '°')
    .replace(/\^\s*\\circ\b/g, '°')
    .replace(/\\degree\b/g, '°')
    .replace(/\^\{([0-9+\-()nmkxi]+)\}/g, (_, g: string) => {
      const clean = g.trim();
      return mapAllChars(clean, SUPERSCRIPT_CHAR_MAP) ?? `^(${clean})`;
    })
    .replace(/\^([0-9]+)(?![a-zA-Z])/g, (_, g: string) => {
      return mapAllChars(g, SUPERSCRIPT_CHAR_MAP) ?? `^${g}`;
    })
    .replace(/_\{([0-9+\-()ni]+)\}/g, (_, g: string) => {
      const clean = g.trim();
      return mapAllChars(clean, SUBSCRIPT_CHAR_MAP) ?? `_${clean}`;
    });

  // Xử lý lặp nhiều vòng cho \frac, \dfrac, \tfrac, \sqrt, \mathbb, \text, \widehat lồng nhau
  for (let pass = 0; pass < 4; pass++) {
    const prev = text;
    text = text
      .replace(/\\mathbb\{N\}\s*\^\s*\{\*\}/g, 'ℕ*')
      .replace(/\\mathbb\{N\}\s*\^\s*\*/g, 'ℕ*')
      .replace(/\\mathbb\{N\}/g, 'ℕ')
      .replace(/\\mathbb\{Z\}/g, 'ℤ')
      .replace(/\\mathbb\{Q\}/g, 'ℚ')
      .replace(/\\mathbb\{R\}/g, 'ℝ')
      .replace(/\\mathbb\{C\}/g, 'ℂ')
      .replace(/\\boxed\{([^{}]+)\}/g, '$1')
      .replace(
        /\\(?:text|textbf|textit|textrm|mathrm|mathbf|mathit|mathsf|mathtt|operatorname)\{([^{}]+)\}/g,
        '$1',
      )
      .replace(/\\(?:overline|underline)\{([^{}]+)\}/g, '$1')
      .replace(/\\(?:widehat|hat)\{([A-Z]{1,3})\}/g, '∠$1')
      .replace(/\\(?:widehat|hat)\{([^{}]+)\}/g, '$1')
      .replace(/\\(?:overrightarrow|vec)\{([^{}]+)\}/g, '$1⃗')
      .replace(/\\phantom\{([^{}]+)\}/g, '')
      .replace(
        /\\sqrt\[([^\]]+)\]\{([^{}]+)\}/g,
        (_, deg: string, inner: string) => {
          const cleanDeg = deg.trim();
          const sup = mapAllChars(cleanDeg, SUPERSCRIPT_CHAR_MAP) ?? cleanDeg;
          return `${sup}√${wrapFractionPart(inner)}`;
        },
      )
      .replace(
        /\\sqrt\{([^{}]+)\}/g,
        (_, inner: string) => `√${wrapFractionPart(inner)}`,
      )
      .replace(
        /\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/g,
        (_, num: string, den: string) =>
          `${wrapFractionPart(num)}/${wrapFractionPart(den)}`,
      )
      // Dạng viết tắt \frac12 -> 1/2
      .replace(/\\(?:d|t)?frac\s*([0-9a-zA-Z])\s*([0-9a-zA-Z])/g, '$1/$2');
    if (text === prev) break;
  }

  // Ký hiệu độ: 90^{\circ}, 90^\circ, \degree
  text = text
    .replace(/\^\s*\{\s*\\circ\s*\}/g, '°')
    .replace(/\^\s*\\circ\b/g, '°')
    .replace(/\\degree\b/g, '°');

  // Lệnh định cỡ, khoảng trắng LaTeX
  text = text
    .replace(/\\(?:left|right)\s*\./g, '')
    .replace(
      /\\(?:left|right|bigl|bigr|Bigl|Bigr|biggl|biggr|Biggl|Biggr|big|Big|bigg|Bigg)\b/g,
      '',
    )
    .replace(
      /\\(?:displaystyle|textstyle|scriptstyle|limits|nolimits|notag|nonumber)\b/g,
      '',
    )
    .replace(/\\(?:qquad|quad)\b/g, ' ')
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/\\\{/g, '{')
    .replace(/\\\}/g, '}')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/\\#/g, '#');

  // Các ký hiệu toán học, quan hệ, tập hợp, Hy Lạp
  text = text
    .replace(/\\cdots\b/g, '···')
    .replace(/\\ldots\b|\\dots\b/g, '…')
    .replace(/\\times\b/g, '×')
    .replace(/\\cdot\b/g, '·')
    .replace(/\\div\b/g, '÷')
    .replace(/\\pm\b/g, '±')
    .replace(/\\mp\b/g, '∓')
    .replace(/\\neq\b|\\ne\b/g, '≠')
    .replace(/\\leqslant\b|\\leq\b|\\le\b/g, '≤')
    .replace(/\\geqslant\b|\\geq\b|\\ge\b/g, '≥')
    .replace(/\\approx\b/g, '≈')
    .replace(/\\equiv\b/g, '≡')
    .replace(/\\infty\b/g, '∞')
    .replace(/\\Delta\b/g, 'Δ')
    .replace(/\\delta\b/g, 'δ')
    .replace(/\\alpha\b/g, 'α')
    .replace(/\\beta\b/g, 'β')
    .replace(/\\gamma\b/g, 'γ')
    .replace(/\\theta\b|\\vartheta\b/g, 'θ')
    .replace(/\\pi\b/g, 'π')
    .replace(/\\Omega\b/g, 'Ω')
    .replace(/\\omega\b/g, 'ω')
    .replace(/\\measuredangle\b|\\angle\b/g, '∠')
    .replace(/\\perp\b/g, '⊥')
    .replace(/\\parallel\b/g, '∥')
    .replace(/\\bigtriangleup\b|\\triangle\b/g, '△')
    .replace(/\\therefore\b/g, '∴')
    .replace(/\\because\b/g, '∵')
    .replace(/\\notin\b/g, '∉')
    .replace(/\\in\b/g, '∈')
    .replace(/\\subseteq\b/g, '⊆')
    .replace(/\\subset\b/g, '⊂')
    .replace(/\\supseteq\b/g, '⊇')
    .replace(/\\supset\b/g, '⊃')
    .replace(/\\cup\b/g, '∪')
    .replace(/\\cap\b/g, '∩')
    .replace(/\\emptyset\b|\\varnothing\b/g, '∅')
    .replace(/\\Longleftrightarrow\b|\\Leftrightarrow\b|\\iff\b/g, '⇔')
    .replace(/\\Longrightarrow\b|\\Rightarrow\b|\\implies\b/g, '⇒')
    .replace(/\\Longleftarrow\b|\\Leftarrow\b/g, '⇐')
    .replace(/\\leftrightarrow\b/g, '↔')
    .replace(/\\rightarrow\b|\\to\b/g, '→')
    .replace(/\\leftarrow\b/g, '←')
    .replace(/\\circ\b/g, '°')
    .replace(/\\(sin|cos|tan|cot|log|ln|lg|lim|max|min|gcd|lcm|mod)\b/g, '$1');

  // Số mũ & chỉ số dưới (hỗ trợ cả số mũ nhiều chữ số như 3^{2023}, 3^2023 -> 3²⁰²³)
  text = text
    .replace(/\^\{([^{}]+)\}/g, (_, g: string) => {
      const clean = g.trim();
      return mapAllChars(clean, SUPERSCRIPT_CHAR_MAP) ?? `^(${clean})`;
    })
    .replace(/\^\(([0-9a-zA-Z+-]+)\)/g, (_, g: string) => {
      const clean = g.trim();
      return mapAllChars(clean, SUPERSCRIPT_CHAR_MAP) ?? `^(${clean})`;
    })
    .replace(/\^([0-9]+)(?![a-zA-Z])/g, (_, g: string) => {
      return mapAllChars(g, SUPERSCRIPT_CHAR_MAP) ?? `^${g}`;
    })
    .replace(/\^([nmkx])(?![0-9a-zA-Z])/g, (_, g: string) => {
      return SUPERSCRIPT_CHAR_MAP[g] ?? `^${g}`;
    })
    .replace(/_\{([^{}]+)\}/g, (_, g: string) => {
      const clean = g.trim();
      return mapAllChars(clean, SUBSCRIPT_CHAR_MAP) ?? `_${clean}`;
    })
    .replace(/_([0-9]+)(?![a-zA-Z])/g, (_, g: string) => {
      return mapAllChars(g, SUBSCRIPT_CHAR_MAP) ?? `_${g}`;
    });

  if (isMathBlock) {
    text = text
      .replace(/~/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  return text;
}

/**
 * Chuẩn hóa toàn diện văn bản Toán học/Khoa học sau OCR hoặc LLM:
 * - Xóa hoàn toàn dấu `$...$`, `$$...$$`, `\(...\)`, `\[...\]` và đổi `\frac{1}{2} + \frac{-3}{4}` -> `1/2 + (-3)/4`.
 * - Xóa tag ảnh giả của OCR (`![car](image)`, `![car_half](image)`, `![car_legend](image)`) thành biểu tượng Unicode trực quan.
 * - Định dạng lại bảng Markdown bị ép 1 dòng (`| Quý 1 | ... | | :--- | :--- |`) thành danh sách dòng gọn gàng dễ đọc.
 */
export function sanitizeMathAndMarkdownText(raw: string): string {
  if (!raw) return '';
  let text = String(raw)
    .replace(/\0/g, '')
    .replace(/\u200b/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n');

  // 1. Dọn tag ảnh giả do OCR sinh ra (VD: ![car](image), ![car_half](image))
  text = replaceFakeOcrImageTags(text);

  // 2. Chuyển đổi các khối LaTeX có cặp dấu mở-đóng: $$...$$, \[...\], \(...\), $...$
  text = text
    .replace(/\$\$([\s\S]*?)\$\$/g, (_, inner: string) =>
      convertLatexMathCore(inner, true),
    )
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, inner: string) =>
      convertLatexMathCore(inner, true),
    )
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, inner: string) =>
      convertLatexMathCore(inner, true),
    )
    .replace(/\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (_, inner: string) =>
      convertLatexMathCore(inner, true),
    );

  // 3. Xóa dấu $ lẻ do lỗi OCR khi đứng sát lệnh LaTeX hoặc ngay trước/sau biểu thức (VD: "Tổng $\frac{1}{2}")
  text = text
    .replace(/\\\[|\\\]|\\\(|\\\)/g, '')
    .replace(/\$\$/g, '')
    .replace(/\$(?=\\[a-zA-Z])/g, '')
    .replace(/(?<=\})\$|\$(?=\s*[=+\-×÷/])/g, '');

  // 4. Chuyển đổi phần lệnh LaTeX còn sót ngoài cặp $
  text = convertLatexMathCore(text, false);

  // 5. Định dạng lại bảng Markdown bị dính 1 dòng và bỏ dòng phân tách "| :--- | :--- |"
  text = formatCollapsedOrMarkdownTables(text);

  // 6. Chuẩn hóa khoảng trắng thừa mà vẫn giữ nguyên xuống dòng có chủ ý (các ý a), b), c), các dòng bảng)
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface SplitExamSectionsResult {
  examText: string;
  answerKeyText: string;
  hasExplicitAnswerSection: boolean;
  examPageNumbers: number[];
  answerPageNumbers: number[];
}

const ANSWER_SECTION_HEADING_REGEX =
  /^\s*(?:#{1,4}\s*)?(?:\*{1,2})?(?:(?:I|II|III|IV|V|[A-D]|\d+)[.)]\s*)?(?:HƯỚNG\s+DẪN\s+CHẤM(?:\s+VÀ\s+BIỂU\s+ĐIỂM|\s+BÀI\s+KIỂM\s+TRA|\s+ĐỀ\s+KIỂM\s+TRA|\s+CHI\s+TIẾT)?|ĐÁP\s+ÁN(?:\s+(?:VÀ|&|-)\s+(?:HƯỚNG\s+DẪN\s+CHẤM|BIỂU\s+ĐIỂM|LỜI\s+GIẢI(?:\s+THAM\s+KHẢO|\s+CHI\s+TIẾT)?|THANG\s+ĐIỂM)|\s+(?:CHI\s+TIẾT|THAM\s+KHẢO|ĐỀ\s+KIỂM\s+TRA|CHÍNH\s+THỨC))?|BẢNG\s+ĐÁP\s+ÁN(?:\s+TRẮC\s+NGHIỆM)?|BIỂU\s+ĐIỂM\s+(?:VÀ\s+)?(?:ĐÁP\s+ÁN|HƯỚNG\s+DẪN\s+CHẤM)|LỜI\s+GIẢI\s+(?:THAM\s+KHẢO|CHI\s+TIẾT))(?:\s*[:.\-*#]*.*)?$/i;

const EXAM_END_MARKER_REGEX = /^\s*[-_=*—–]{2,}\s*HẾT\s*[-_=*—–]{2,}\s*$/i;

export function stripExamEndMarkers(text: string): string {
  return String(text || '')
    .split('\n')
    .filter((line) => !EXAM_END_MARKER_REGEX.test(line.trim()))
    .join('\n')
    .replace(/\s*[-_=*—–]{2,}\s*HẾT\s*[-_=*—–]{2,}\s*$/gim, '')
    .trim();
}

const PAGE_MARKER_LINE_REGEX =
  /^\s*(?:---+|===+)\s*Trang\s+\d+\s*(?:---+|===+)\s*$/i;

const TRAILING_EXAM_NOISE_LINE_REGEX =
  /^(?:(?:#{1,4}\s*)?(?:\*{1,2})?)(?:(?:(?:I|II|III|IV|A|B|C)\.\s*(?:PHẦN\s+)?(?:TRẮC\s+NGHIỆM|TỰ\s+LUẬN)|PHẦN\s+(?:I|II|III|IV|\d+)\b)|(?:Hãy\s+viết\s+câu\s+trả\s+lời|Mỗi\s+ý\s+đúng\s+được|Thí\s+sinh\s+không\s+được|Giám\s+thị\s+không\s+giải\s+thích|Lưu\s+ý\s*:\s*Học\s+sinh)|[-_=*—–]{2,}\s*HẾT\s*[-_=*—–]{2,})/i;

/**
 * Làm sạch triệt để nội dung 1 câu hỏi đơn lẻ (cả câu mới đọc từ PDF lẫn câu đã lưu trong DB):
 * - Chuẩn hóa ký hiệu toán học Unicode, bảng biểu, thẻ ảnh OCR.
 * - Loại bỏ marker trang ("--- Trang 3 ---") và tiêu đề/hướng dẫn của phần tiếp theo bị dính ở cuối câu
 *   (VD: "Phần III: Trả lời ngắn (1 điểm)", "Hãy viết câu trả lời/", "----HẾT----").
 */
export function cleanExtractedQuestionContent(raw: string): string {
  const normalized = sanitizeMathAndMarkdownText(stripExamEndMarkers(raw));
  if (!normalized) return '';

  const lines = normalized
    .split('\n')
    .filter((line) => !PAGE_MARKER_LINE_REGEX.test(line.trim()));

  while (lines.length > 1) {
    const lastTrimmed = lines[lines.length - 1]
      .replace(/\*\*/g, '')
      .replace(/^#+\s*/, '')
      .trim();
    if (!lastTrimmed) {
      lines.pop();
      continue;
    }
    if (
      lastTrimmed.length <= 160 &&
      TRAILING_EXAM_NOISE_LINE_REGEX.test(lastTrimmed)
    ) {
      lines.pop();
      continue;
    }
    break;
  }

  return lines.join('\n').trim();
}

export interface ExamQuestionBlock {
  label: string;
  number: number;
  sectionHeader: string;
  rawText: string;
}

export interface ExamQuestionChunk {
  text: string;
  blocks: ExamQuestionBlock[];
}

const QUESTION_HEADING_LINE_REGEX =
  /^(?:(?:#{1,4}\s*)?(?:\*{1,2})?)(Câu|Bài|Question)\s+(\d{1,2})\b(?:\s*\([^)]{1,35}\))?(?:\s*[.:)-]|(?=\s*\([^)]{1,35}\)))/i;

const EXAM_SECTION_HEADING_REGEX =
  /^(?:(?:#{1,4}\s*)?(?:\*{1,2})?)(?:(?:I|II|III|IV|A|B|C)\.\s*(?:PHẦN\s+)?(?:TRẮC\s+NGHIỆM|TỰ\s+LUẬN)|PHẦN\s+(?:I|II|III|IV|\d+)\b)/i;

/**
 * Tách phần đề bài thành từng khối câu hỏi nguyên tử (Câu 1..15, Bài 1..3, Câu 6...)
 * kèm tiêu đề phần (Phần I Trắc nghiệm / Phần II Đúng-Sai / Phần III Trả lời ngắn / B. Tự luận)
 * để đảm bảo chia lô nhỏ cho LLM không bị cắt JSON và có thể kiểm tra/khôi phục câu bị sót.
 */
export function extractExamQuestionBlocks(
  examText: string,
): ExamQuestionBlock[] {
  const cleaned = stripExamEndMarkers(examText).replace(
    /^\s*---\s*Trang\s+\d+\s*---\s*$/gim,
    '',
  );
  const lines = cleaned.split('\n');
  const blocks: ExamQuestionBlock[] = [];
  let currentSection = '';
  let currentBlock: {
    label: string;
    number: number;
    sectionHeader: string;
    lines: string[];
  } | null = null;

  const flushCurrent = () => {
    if (!currentBlock) return;
    const rawText = stripExamEndMarkers(currentBlock.lines.join('\n')).trim();
    if (rawText.length >= 6) {
      blocks.push({
        label: currentBlock.label,
        number: currentBlock.number,
        sectionHeader: currentBlock.sectionHeader,
        rawText,
      });
    }
    currentBlock = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (currentBlock) currentBlock.lines.push('');
      continue;
    }

    const plainLine = trimmed
      .replace(/\*\*/g, '')
      .replace(/^#+\s*/, '')
      .trim();

    if (EXAM_SECTION_HEADING_REGEX.test(plainLine) && plainLine.length <= 140) {
      flushCurrent();
      currentSection = plainLine;
      continue;
    }

    const qMatch = plainLine.match(QUESTION_HEADING_LINE_REGEX);
    if (qMatch) {
      flushCurrent();
      const prefixWord = qMatch[1];
      const qNum = Number(qMatch[2]);
      currentBlock = {
        label: `${prefixWord} ${qNum}`,
        number: qNum,
        sectionHeader: currentSection,
        lines: [rawLine],
      };
      continue;
    }

    // Dòng hướng dẫn phụ nằm ngay dưới tiêu đề phần (VD: "Hãy viết câu trả lời/ đáp án vào bài làm...")
    if (!currentBlock) {
      if (
        currentSection &&
        plainLine.length <= 160 &&
        /^(?:hãy|mỗi\s+ý|thí\s+sinh|chọn|trả\s+lời)/i.test(plainLine)
      ) {
        currentSection = `${currentSection} (${plainLine})`;
      }
      continue;
    }

    currentBlock.lines.push(rawLine);
  }

  flushCurrent();
  return blocks;
}

/**
 * Chia phần đề bài thành các lô nhỏ cân đối (mặc định 5-6 câu/lô) theo đúng ranh giới câu hỏi
 * để đầu ra JSON của LLM không bao giờ chạm trần token và không bao giờ bỏ sót câu.
 */
export function chunkExamQuestionBlocks(
  examText: string,
  maxQuestionsPerChunk = 6,
  maxCharsPerChunk = 3400,
): ExamQuestionChunk[] {
  const blocks = extractExamQuestionBlocks(examText);
  if (blocks.length === 0) {
    const cleanExam = stripExamEndMarkers(examText);
    return cleanExam ? [{ text: cleanExam, blocks: [] }] : [];
  }

  const chunks: ExamQuestionChunk[] = [];
  let bucket: ExamQuestionBlock[] = [];
  let bucketChars = 0;

  const buildChunkText = (items: ExamQuestionBlock[]): string => {
    const parts: string[] = [];
    let lastSection = '';
    for (const item of items) {
      if (item.sectionHeader && item.sectionHeader !== lastSection) {
        parts.push(`[${item.sectionHeader}]`);
        lastSection = item.sectionHeader;
      }
      parts.push(item.rawText);
    }
    return parts.join('\n\n').trim();
  };

  for (const blk of blocks) {
    const blkLen = blk.rawText.length + blk.sectionHeader.length + 10;
    if (
      bucket.length > 0 &&
      (bucket.length >= maxQuestionsPerChunk ||
        bucketChars + blkLen > maxCharsPerChunk)
    ) {
      chunks.push({ text: buildChunkText(bucket), blocks: bucket });
      bucket = [];
      bucketChars = 0;
    }
    bucket.push(blk);
    bucketChars += blkLen;
  }

  if (bucket.length > 0) {
    chunks.push({ text: buildChunkText(bucket), blocks: bucket });
  }

  return chunks;
}

/**
 * Parse mảng JSON an toàn trước tình huống LLM bị cắt cụt ở cuối chuỗi (max_tokens):
 * nếu JSON.parse toàn mảng thất bại, tự động cứu tất cả các đối tượng `{...}` hoàn chỉnh đã sinh.
 */
export function parseJsonArrayResilient(
  raw: string,
): Record<string, unknown>[] {
  const trimmed = String(raw || '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();
  if (!trimmed) return [];

  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    try {
      const parsed: unknown = JSON.parse(
        trimmed.slice(firstBracket, lastBracket + 1),
      );
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === 'object' && !Array.isArray(item),
        );
      }
    } catch {
      // Fall through to object-by-object salvage
    }
  }

  // Cứu từng object {...} hoàn chỉnh trong mảng bị cắt dở
  const startPos = firstBracket !== -1 ? firstBracket : 0;
  const salvaged: Record<string, unknown>[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = startPos; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart !== -1) {
          const candidate = trimmed.slice(objStart, i + 1);
          try {
            const parsedObj: unknown = JSON.parse(candidate);
            if (
              parsedObj &&
              typeof parsedObj === 'object' &&
              !Array.isArray(parsedObj)
            ) {
              salvaged.push(parsedObj as Record<string, unknown>);
            }
          } catch {
            // Skip malformed fragment
          }
          objStart = -1;
        }
      }
    }
  }

  return salvaged;
}

function isAnswerSectionHeadingLine(line: string): boolean {
  const trimmed = line
    .replace(/\*\*/g, '')
    .replace(/^#+\s*/, '')
    .trim();
  if (!trimmed || trimmed.length > 120) return false;
  // Loại trừ các dòng dặn dò làm bài nằm ngay trong đề thi (VD: "Hãy viết câu trả lời/ đáp án vào bài làm...")
  if (/^(?:hãy|viết|chọn|khoanh|làm|trình\s+bày|điền|nêu)\b/i.test(trimmed)) {
    return false;
  }
  // Loại trừ câu trả lời đơn lẻ ngay dưới 1 câu hỏi (VD: "Đáp án: A" hoặc "Đáp án đúng: 12")
  if (/^đáp\s+án(?:\s+đúng)?\s*[:.]\s*\S+/i.test(trimmed)) {
    return false;
  }
  return ANSWER_SECTION_HEADING_REGEX.test(trimmed);
}

/**
 * Tách rạch ròi PHẦN ĐỀ BÀI (bên trên: Trắc nghiệm + Tự luận) và PHẦN ĐÁP ÁN / HƯỚNG DẪN CHẤM (bên dưới)
 * trong đề kiểm tra PDF chuẩn Việt Nam, tránh tuyệt đối việc AI đọc nhầm bảng đáp án thành câu hỏi thừa.
 */
export function splitExamAndAnswerSections(
  pages: Array<{ pageNumber: number; text: string }>,
): SplitExamSectionsResult {
  const examParts: string[] = [];
  const answerParts: string[] = [];
  const examPageNumbers: number[] = [];
  const answerPageNumbers: number[] = [];

  let inAnswerSection = false;
  let sawExamEndMarker = false;
  let accumulatedExamChars = 0;

  for (const page of pages) {
    const pageText = String(page.text || '').trim();
    if (!pageText) continue;

    if (inAnswerSection) {
      answerParts.push(`--- Trang ${page.pageNumber} ---\n${pageText}`);
      answerPageNumbers.push(page.pageNumber);
      continue;
    }

    // Nếu trang trước đã kết thúc bằng "--- HẾT ---" thì các trang tiếp theo trong đề Việt Nam là phần Đáp án / Hướng dẫn chấm
    if (sawExamEndMarker && accumulatedExamChars >= 200) {
      inAnswerSection = true;
      answerParts.push(`--- Trang ${page.pageNumber} ---\n${pageText}`);
      answerPageNumbers.push(page.pageNumber);
      continue;
    }

    const lines = pageText.split('\n');
    let splitLineIdx = -1;
    let endMarkerLineIdx = -1;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (EXAM_END_MARKER_REGEX.test(line.trim())) {
        endMarkerLineIdx = i;
      }
      if (
        accumulatedExamChars + lines.slice(0, i).join('\n').length >= 180 &&
        isAnswerSectionHeadingLine(line)
      ) {
        splitLineIdx = i;
        break;
      }
    }

    if (splitLineIdx >= 0) {
      const before = lines.slice(0, splitLineIdx).join('\n').trim();
      const after = lines.slice(splitLineIdx).join('\n').trim();
      if (before) {
        examParts.push(`--- Trang ${page.pageNumber} ---\n${before}`);
        examPageNumbers.push(page.pageNumber);
        accumulatedExamChars += before.length;
      }
      if (after) {
        answerParts.push(`--- Trang ${page.pageNumber} ---\n${after}`);
        answerPageNumbers.push(page.pageNumber);
      }
      inAnswerSection = true;
      continue;
    }

    // Trường hợp dòng "--- HẾT ---" nằm giữa trang và phía dưới cùng trang đó là nội dung đáp án
    if (endMarkerLineIdx >= 0) {
      const beforeEnd = lines.slice(0, endMarkerLineIdx).join('\n').trim();
      const afterEnd = lines
        .slice(endMarkerLineIdx + 1)
        .join('\n')
        .trim();
      if (beforeEnd) {
        examParts.push(`--- Trang ${page.pageNumber} ---\n${beforeEnd}`);
        examPageNumbers.push(page.pageNumber);
        accumulatedExamChars += beforeEnd.length;
      }
      sawExamEndMarker = true;
      if (afterEnd.length >= 60) {
        inAnswerSection = true;
        answerParts.push(`--- Trang ${page.pageNumber} ---\n${afterEnd}`);
        answerPageNumbers.push(page.pageNumber);
      }
      continue;
    }

    examParts.push(`--- Trang ${page.pageNumber} ---\n${pageText}`);
    examPageNumbers.push(page.pageNumber);
    accumulatedExamChars += pageText.length;
  }

  const examText = examParts.join('\n\n').trim();
  const answerKeyText = answerParts.join('\n\n').trim();

  // An toàn: nếu toàn bộ đề vô tình bị xếp sang answerKeyText -> giữ lại nguyên đề làm examText
  if (!examText && answerKeyText) {
    return {
      examText: answerKeyText,
      answerKeyText: '',
      hasExplicitAnswerSection: false,
      examPageNumbers: answerPageNumbers,
      answerPageNumbers: [],
    };
  }

  return {
    examText,
    answerKeyText,
    hasExplicitAnswerSection: Boolean(answerKeyText),
    examPageNumbers,
    answerPageNumbers,
  };
}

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
        `Hãy đọc CHÍNH XÁC toàn bộ nội dung chữ, tiêu đề phần (PHẦN I: TRẮC NGHIỆM, PHẦN II: ĐÚNG/SAI, PHẦN III: TRẢ LỜI NGẮN, B. TỰ LUẬN, HƯỚNG DẪN CHẤM / ĐÁP ÁN...), câu hỏi (Câu 1, Câu 2, Bài 1...), các đáp án A/B/C/D, bảng đáp án và lời giải có trong hình ảnh trang ${item.pageNumber} của tài liệu "${fileName}".`,
        `QUY TẮC ĐỊNH DẠNG BẮT BUỘC:`,
        `1. TUYỆT ĐỐI KHÔNG dùng dấu $ hay $$ hay mã LaTeX (như \\frac, \\dfrac, \\sqrt, \\cdot, \\times). Mọi phân số viết dạng a/b (VD: 1/2 + (-3)/4), số mũ viết Unicode (², ³, ⁴, ⁵, ²⁰²³), ký hiệu toán viết Unicode (√, ×, ·, ÷, ≥, ≤, ≠, ⇒, ⇔, ∠, °, ℤ, ℕ).`,
        `2. TUYỆT ĐỐI KHÔNG tạo thẻ ảnh giả Markdown như ![car](image) hay bảng ký tự | :--- | :--- |. Nếu trang có biểu đồ tranh hoặc bảng thống kê, hãy mô tả trực tiếp bằng văn bản từng dòng rõ ràng (VD: "Quý 1: 3 biểu tượng ô tô; Quý 2: 4 biểu tượng ô tô; Quy ước: 1 biểu tượng ô tô = 10 chiếc xe, nửa biểu tượng = 5 chiếc xe").`,
        `3. Giữ nguyên dấu phân cách "--- HẾT ---" và tiêu đề "HƯỚNG DẪN CHẤM" / "ĐÁP ÁN" nếu có trên trang.`,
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

      const text = sanitizeMathAndMarkdownText(
        stripReasoningBlocks(
          typeof resp.content === 'string' ? resp.content : '',
        ).trim(),
      );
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
      text: sanitizeMathAndMarkdownText(cleanPdfExtractedText(p.text)),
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
