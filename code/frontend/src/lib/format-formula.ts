const SUPERSCRIPT_MAP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  i: "ⁱ",
  m: "ᵐ",
  k: "ᵏ",
  x: "ˣ",
};

const SUBSCRIPT_MAP: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
  n: "ₙ",
  i: "ᵢ",
};

function mapChars(str: string, table: Record<string, string>): string | null {
  if (!str) return null;
  let out = "";
  for (const ch of str) {
    if (!table[ch]) return null;
    out += table[ch];
  }
  return out;
}

function wrapFractionAtom(expr: string): string {
  const trimmed = expr.trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z0-9πΔℕℤℚℝℂ⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉.,]+$/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return trimmed;
  }
  return `(${trimmed})`;
}

function cleanFakeOcrImages(input: string): string {
  return input.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, rawAlt: string) => {
    const alt = rawAlt.trim().toLowerCase();
    const isHalf = /half|nua|nửa|0[.,]5/.test(alt);
    const isLegend = /legend|key|quy_uoc|quy uoc|full|whole/.test(alt);

    let icon = "";
    if (/car|oto|ô tô|xe/.test(alt)) icon = "🚗";
    else if (/star|sao/.test(alt)) icon = "⭐";
    else if (/apple|tao|táo/.test(alt)) icon = "🍎";
    else if (/book|sach|sách/.test(alt)) icon = "📘";
    else if (/tree|cay|cây/.test(alt)) icon = "🌳";
    else if (/flower|hoa/.test(alt)) icon = "🌸";
    else if (/ball|bong|bóng/.test(alt)) icon = "⚽";
    else if (/house|nha|nhà/.test(alt)) icon = "🏠";
    else if (/person|student|hoc_sinh|nguoi|người/.test(alt)) icon = "🧑";
    else if (/fish|ca|cá/.test(alt)) icon = "🐟";
    else if (/pencil|but|bút/.test(alt)) icon = "✏️";

    if (icon) {
      if (isHalf) return `nửa ${icon}`;
      if (isLegend) return `1 ${icon}`;
      return icon;
    }
    const cleanAlt = rawAlt.replace(/[_-]+/g, " ").trim();
    if (!cleanAlt || cleanAlt.toLowerCase() === "image") {
      return "[Hình minh họa]";
    }
    return `[Hình: ${cleanAlt}]`;
  });
}

function cleanInlineMarkdownTables(input: string): string {
  const splitRows = input.replace(
    /\|\s*\|\s*(?=(?:[:\-\s|]+|[^|\n]+\|))/g,
    "|\n| ",
  );
  const lines = splitRows.split("\n");
  const outLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const inlineMatch = !trimmed.startsWith("|")
      ? trimmed.match(/\s*\|(?=\s*[^|\n]+\|)/)
      : null;
    const inlineIdx =
      inlineMatch && typeof inlineMatch.index === "number"
        ? inlineMatch.index
        : -1;
    let prefix = "";
    let candidate = trimmed;

    if (inlineIdx > 0 && (trimmed.match(/\|/g) || []).length >= 2) {
      prefix = trimmed.slice(0, inlineIdx).trim();
      candidate = trimmed.slice(inlineIdx).trim();
    }

    if (candidate.startsWith("|") && (candidate.match(/\|/g) || []).length >= 2) {
      const lastPipe = candidate.lastIndexOf("|");
      const tablePart = candidate.slice(0, lastPipe + 1);
      const trailingNote = candidate.slice(lastPipe + 1).trim();

      const cells = tablePart
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim());

      const isSeparator =
        cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));

      if (prefix) outLines.push(prefix);

      if (!isSeparator) {
        const nonEmpty = cells.filter(Boolean);
        if (nonEmpty.length === 2) {
          outLines.push(`• ${nonEmpty[0]}: ${nonEmpty[1]}`);
        } else if (nonEmpty.length > 2) {
          outLines.push(`• ${nonEmpty.join(" | ")}`);
        } else if (nonEmpty.length === 1) {
          outLines.push(`• ${nonEmpty[0]}`);
        }
      }

      if (trailingNote) outLines.push(trailingNote);
      continue;
    }

    outLines.push(rawLine);
  }

  return outLines.join("\n");
}

function convertLatexToUnicode(raw: string, isMathBlock: boolean): string {
  let text = raw;

  text = text.replace(
    /\\begin\{d?cases\}([\s\S]*?)\\end\{d?cases\}/g,
    (_, body: string) => {
      const rows = body
        .replace(/\\\\(?:\[[^\]]*\])?/g, "\n")
        .split("\n")
        .map((r) =>
          r
            .replace(/\s*&\s*/g, ", ")
            .replace(/\s+/g, " ")
            .trim(),
        )
        .filter(Boolean);
      return rows.map((r) => `• ${r}`).join("\n");
    },
  );

  text = text
    .replace(/\\begin\{array\}(?:\[[^\]]*\])?\{[^}]*\}/g, "")
    .replace(/\\begin\{[a-zA-Z*]+\}(?:\[[^\]]*\])?/g, "")
    .replace(/\\end\{[a-zA-Z*]+\}/g, "");

  if (isMathBlock) {
    text = text.replace(/\\{2}\*?(?:\[[^\]]*\])?/g, "\n");
    text = text.replace(/\s*&\s*/g, " ");
  } else {
    text = text.replace(/\\{2}\*?(?:\[[^\]]*\])?(?=\s*(?:\n|$))/g, "\n");
  }

  // Đổi độ & số mũ sớm để \frac{2023}{3^{2023}} -> 2023/3²⁰²³
  text = text
    .replace(/\^\s*\{\s*\\circ\s*\}/g, "°")
    .replace(/\^\s*\\circ\b/g, "°")
    .replace(/\\degree\b/g, "°")
    .replace(/\^\{([0-9+\-()nmkxi]+)\}/g, (_, g: string) => {
      const clean = g.trim();
      return mapChars(clean, SUPERSCRIPT_MAP) ?? `^(${clean})`;
    })
    .replace(/\^([0-9]+)(?![a-zA-Z])/g, (_, g: string) => {
      return mapChars(g, SUPERSCRIPT_MAP) ?? `^${g}`;
    })
    .replace(/_\{([0-9+\-()ni]+)\}/g, (_, g: string) => {
      const clean = g.trim();
      return mapChars(clean, SUBSCRIPT_MAP) ?? `_${clean}`;
    });

  for (let pass = 0; pass < 4; pass++) {
    const prev = text;
    text = text
      .replace(/\\mathbb\{N\}\s*\^\s*\{\*\}/g, "ℕ*")
      .replace(/\\mathbb\{N\}\s*\^\s*\*/g, "ℕ*")
      .replace(/\\mathbb\{N\}/g, "ℕ")
      .replace(/\\mathbb\{Z\}/g, "ℤ")
      .replace(/\\mathbb\{Q\}/g, "ℚ")
      .replace(/\\mathbb\{R\}/g, "ℝ")
      .replace(/\\mathbb\{C\}/g, "ℂ")
      .replace(/\\boxed\{([^{}]+)\}/g, "$1")
      .replace(
        /\\(?:text|textbf|textit|textrm|mathrm|mathbf|mathit|mathsf|mathtt|operatorname)\{([^{}]+)\}/g,
        "$1",
      )
      .replace(/\\(?:overline|underline)\{([^{}]+)\}/g, "$1")
      .replace(/\\(?:widehat|hat)\{([A-Z]{1,3})\}/g, "∠$1")
      .replace(/\\(?:widehat|hat)\{([^{}]+)\}/g, "$1")
      .replace(/\\(?:overrightarrow|vec)\{([^{}]+)\}/g, "$1⃗")
      .replace(/\\phantom\{([^{}]+)\}/g, "")
      .replace(/\\sqrt\[([^\]]+)\]\{([^{}]+)\}/g, (_, deg: string, inner: string) => {
        const cleanDeg = deg.trim();
        const sup = mapChars(cleanDeg, SUPERSCRIPT_MAP) ?? cleanDeg;
        return `${sup}√${wrapFractionAtom(inner)}`;
      })
      .replace(/\\sqrt\{([^{}]+)\}/g, (_, inner: string) => `√${wrapFractionAtom(inner)}`)
      .replace(
        /\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/g,
        (_, num: string, den: string) =>
          `${wrapFractionAtom(num)}/${wrapFractionAtom(den)}`,
      )
      .replace(/\\(?:d|t)?frac\s*([0-9a-zA-Z])\s*([0-9a-zA-Z])/g, "$1/$2");
    if (text === prev) break;
  }

  text = text
    .replace(/\\(?:left|right)\s*\./g, "")
    .replace(
      /\\(?:left|right|bigl|bigr|Bigl|Bigr|biggl|biggr|Biggl|Biggr|big|Big|bigg|Bigg)\b/g,
      "",
    )
    .replace(
      /\\(?:displaystyle|textstyle|scriptstyle|limits|nolimits|notag|nonumber)\b/g,
      "",
    )
    .replace(/\\(?:qquad|quad)\b/g, " ")
    .replace(/\\[,;:! ]/g, " ")
    .replace(/\\\{/g, "{")
    .replace(/\\\}/g, "}")
    .replace(/\\%/g, "%")
    .replace(/\\_/g, "_")
    .replace(/\\#/g, "#")
    .replace(/\\cdots\b/g, "···")
    .replace(/\\ldots\b|\\dots\b/g, "…")
    .replace(/\\times\b/g, "×")
    .replace(/\\div\b/g, "÷")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\pm\b/g, "±")
    .replace(/\\mp\b/g, "∓")
    .replace(/\\neq\b|\\ne\b/g, "≠")
    .replace(/\\leq\b|\\leqslant\b|\\le\b/g, "≤")
    .replace(/\\geq\b|\\geqslant\b|\\ge\b/g, "≥")
    .replace(/\\approx\b/g, "≈")
    .replace(/\\equiv\b/g, "≡")
    .replace(/\\infty\b/g, "∞")
    .replace(/\\Rightarrow\b|\\implies\b|\\Longrightarrow\b/g, "⇒")
    .replace(/\\Leftrightarrow\b|\\iff\b|\\Longleftrightarrow\b/g, "⇔")
    .replace(/\\rightarrow\b|\\to\b/g, "→")
    .replace(/\\leftarrow\b/g, "←")
    .replace(/\\Delta\b/g, "Δ")
    .replace(/\\delta\b/g, "δ")
    .replace(/\\alpha\b/g, "α")
    .replace(/\\beta\b/g, "β")
    .replace(/\\gamma\b/g, "γ")
    .replace(/\\theta\b|\\vartheta\b/g, "θ")
    .replace(/\\pi\b/g, "π")
    .replace(/\\Omega\b/g, "Ω")
    .replace(/\\omega\b/g, "ω")
    .replace(/\\measuredangle\b|\\angle\b/g, "∠")
    .replace(/\\perp\b/g, "⊥")
    .replace(/\\parallel\b/g, "∥")
    .replace(/\\bigtriangleup\b|\\triangle\b/g, "△")
    .replace(/\\therefore\b/g, "∴")
    .replace(/\\because\b/g, "∵")
    .replace(/\\notin\b/g, "∉")
    .replace(/\\in\b/g, "∈")
    .replace(/\\subseteq\b/g, "⊆")
    .replace(/\\subset\b/g, "⊂")
    .replace(/\\supseteq\b/g, "⊇")
    .replace(/\\supset\b/g, "⊃")
    .replace(/\\cup\b/g, "∪")
    .replace(/\\cap\b/g, "∩")
    .replace(/\\emptyset\b|\\varnothing\b/g, "∅")
    .replace(/\\circ\b/g, "°")
    .replace(/\\(sin|cos|tan|cot|log|ln|lg|lim|max|min|gcd|lcm|mod)\b/g, "$1")
    .replace(/<=>/g, "⇔")
    .replace(/=>/g, "⇒")
    .replace(/->/g, "→")
    .replace(/>=/g, "≥")
    .replace(/<=/g, "≤")
    .replace(/!=/g, "≠")
    .replace(/\^\{([^{}]+)\}/g, (_, g: string) => mapChars(g.trim(), SUPERSCRIPT_MAP) ?? `^(${g.trim()})`)
    .replace(/\^\(([0-9a-zA-Z+-]+)\)/g, (_, g: string) => mapChars(g.trim(), SUPERSCRIPT_MAP) ?? `^(${g.trim()})`)
    .replace(/\^([0-9]+)(?![a-zA-Z])/g, (_, g: string) => mapChars(g, SUPERSCRIPT_MAP) ?? `^${g}`)
    .replace(/\^([nmkx])(?![0-9a-zA-Z])/g, (_, g: string) => SUPERSCRIPT_MAP[g] ?? `^${g}`)
    .replace(/_\{([^{}]+)\}/g, (_, g: string) => mapChars(g.trim(), SUBSCRIPT_MAP) ?? `_${g.trim()}`)
    .replace(/_([0-9]+)(?![a-zA-Z])/g, (_, g: string) => mapChars(g, SUBSCRIPT_MAP) ?? `_${g}`)
    .replace(/\b([nZxRdFS])1\b/g, "$1₁")
    .replace(/\b([nZxRdFS])2\b/g, "$1₂")
    .replace(/\b([nZxRdF])0\b/g, "$1₀")
    .replace(/\bV0\b/g, "V₀")
    .replace(/\bV2\b/g, "V₂")
    .replace(/\bV3\b/g, "V₃")
    .replace(/\bH2O\b/g, "H₂O")
    .replace(/\bCO2\b/g, "CO₂")
    .replace(/\bO2\b/g, "O₂")
    .replace(/\blog2\b/gi, "log₂");

  if (isMathBlock) {
    text = text
      .replace(/~/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  return text;
}

/**
 * Chuẩn hóa ký hiệu toán/lý/hóa/sinh/công nghệ/ngữ pháp sang Unicode trực quan, dễ đọc trên Web.
 * Xử lý triệt để cả LaTeX ($...$, \frac, \sqrt, 3^{2023}), thẻ ảnh OCR giả (![car](image)) và bảng Markdown dính 1 dòng.
 */
export function formatReadableFormula(raw?: string | null): string {
  if (!raw) return "";
  let text = String(raw)
    .replace(/\0/g, "")
    .replace(/\u200b/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n/g, "\n");

  text = cleanFakeOcrImages(text);

  text = text
    .replace(/\$\$([\s\S]*?)\$\$/g, (_, inner: string) =>
      convertLatexToUnicode(inner, true),
    )
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, inner: string) =>
      convertLatexToUnicode(inner, true),
    )
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, inner: string) =>
      convertLatexToUnicode(inner, true),
    )
    .replace(/\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (_, inner: string) =>
      convertLatexToUnicode(inner, true),
    );

  text = text
    .replace(/\\\[|\\\]|\\\(|\\\)/g, "")
    .replace(/\$\$/g, "")
    .replace(/\$(?=\\[a-zA-Z])/g, "")
    .replace(/(?<=\})\$|\$(?=\s*[=+\-×÷/])/g, "");

  text = convertLatexToUnicode(text, false);
  text = cleanInlineMarkdownTables(text);

  const pageMarkerRegex = /^\s*(?:---+|===+)\s*Trang\s+\d+\s*(?:---+|===+)\s*$/i;
  const trailingExamNoiseRegex =
    /^(?:(?:#{1,4}\s*)?(?:\*{1,2})?)(?:(?:(?:I|II|III|IV|A|B|C)\.\s*(?:PHẦN\s+)?(?:TRẮC\s+NGHIỆM|TỰ\s+LUẬN)|PHẦN\s+(?:I|II|III|IV|\d+)\b)|(?:Hãy\s+viết\s+câu\s+trả\s+lời|Mỗi\s+ý\s+đúng\s+được|Thí\s+sinh\s+không\s+được|Giám\s+thị\s+không\s+giải\s+thích)|[-_=*—–]{2,}\s*HẾT\s*[-_=*—–]{2,})/i;

  const lines = text
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trimEnd())
    .filter((line) => !pageMarkerRegex.test(line.trim()));

  while (lines.length > 1) {
    const lastTrimmed = lines[lines.length - 1]
      .replace(/\*\*/g, "")
      .replace(/^#+\s*/, "")
      .trim();
    if (!lastTrimmed) {
      lines.pop();
      continue;
    }
    if (lastTrimmed.length <= 160 && trailingExamNoiseRegex.test(lastTrimmed)) {
      lines.pop();
      continue;
    }
    break;
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Tách chuỗi hướng dẫn sửa lỗi thành danh sách bước sạch sẽ (fallback cho dữ liệu cũ).
 */
export function parseFallbackCorrectionSteps(rawText?: string | null): string[] {
  const trimmed = (rawText || "").trim();
  if (!trimmed) return [];

  const cleaned = trimmed
    .replace(
      /^(?:Đáp án\s*\/\s*Lời giải chuẩn|Đáp án chuẩn|Sửa lại cho đúng|Hướng dẫn sửa(?: lại bài giải)?)\s*:\s*[^.\n]+\.\s*/i,
      "",
    )
    .trim();

  if (!cleaned) return [];

  if (cleaned.includes("\n")) {
    return cleaned
      .split("\n")
      .map((line) => line.replace(/^(?:Bước\s*\d+\s*[:.-]?|[-•*\d.)]+)\s*/i, "").trim())
      .filter((line) => line.length >= 3);
  }

  const byStep = cleaned.split(/(?=Bước\s*\d+\s*[:.(])/i).map((s) => s.trim());
  if (byStep.length >= 2) {
    return byStep
      .map((part) =>
        part
          .replace(/^Bước\s*\d+\s*(?:\([^)]+\))?\s*[:.-]?\s*/i, (m) => {
            const lm = m.match(/\(([^)]+)\)/);
            return lm ? `${lm[1]}: ` : "";
          })
          .trim(),
      )
      .filter((s) => s.length >= 3);
  }

  const safeCleaned = cleaned.replace(
    /([a-zA-Z0-9₀₁₂₃²³)])\s+\.\s+([a-zA-Z0-9₀₁₂₃²³(])/g,
    "$1 · $2",
  );

  return safeCleaned
    .split(/(?<=[.!?])\s+(?=[A-ZÀ-Ỹ0-9Δ√(|])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
}

export const PENDING_AI_TUTOR_PROMPT_KEY = "eduai_pending_tutor_prompt";

/**
 * Tạo câu hỏi học sinh hiển thị rõ ràng trong khung chat AI Gia sư khi bấm "Hỏi AI giải thích sâu hơn".
 */
export function buildDeepExplainPrompt(params: {
  questionContent: string;
  studentAnswer?: string | null;
  correctAnswer: string;
  formulas?: string[];
}): string {
  const cleanQ = formatReadableFormula(
    params.questionContent
      .replace(/^\[[^\]]+\]\s*/g, "")
      .replace(/^\[[^\]]+\]\s*/g, "")
      .trim(),
  );
  const cleanStudent = params.studentAnswer?.trim()
    ? formatReadableFormula(params.studentAnswer.trim())
    : "(Em bỏ trống chưa trả lời)";
  const cleanCorrect = formatReadableFormula(params.correctAnswer.trim());
  const formulaLine =
    params.formulas && params.formulas.length > 0
      ? `\n- Công thức / Cấu trúc liên quan: ${params.formulas.map(formatReadableFormula).join(" ; ")}`
      : "";

  return [
    `Thầy/Cô giải thích sâu hơn giúp em câu làm sai này với ạ:`,
    `- Đề bài: ${cleanQ}`,
    `- Câu trả lời của em: ${cleanStudent}`,
    `- Đáp án chuẩn: ${cleanCorrect}${formulaLine}`,
    `Em chưa hiểu rõ vì sao mình sai và cách áp dụng công thức/các bước giải đúng. Thầy/Cô hướng dẫn chi tiết từng bước kèm 1 ví dụ tương tự giúp em nhé!`,
  ].join("\n");
}
