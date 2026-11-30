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
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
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
};

function mapChars(str: string, table: Record<string, string>): string | null {
  let out = "";
  for (const ch of str) {
    if (!table[ch]) return null;
    out += table[ch];
  }
  return out;
}

/**
 * Chuẩn hóa ký hiệu toán/lý/hóa/sinh/công nghệ/ngữ pháp sang Unicode trực quan, dễ đọc trên Web.
 */
export function formatReadableFormula(raw?: string | null): string {
  if (!raw) return "";
  return raw
    .replace(/\$\$|\\\[|\\\]|\\\(|\\\)/g, "")
    .replace(/\\times\b/g, "×")
    .replace(/\\div\b/g, "÷")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\neq\b|\\ne\b/g, "≠")
    .replace(/\\leq\b|\\leqslant\b/g, "≤")
    .replace(/\\geq\b|\\geqslant\b/g, "≥")
    .replace(/\\Rightarrow\b|\\implies\b/g, "⇒")
    .replace(/\\Leftrightarrow\b|\\iff\b/g, "⇔")
    .replace(/\\rightarrow\b|\\to\b/g, "→")
    .replace(/\\Delta\b/g, "Δ")
    .replace(/\\pi\b/g, "π")
    .replace(/\\Omega\b/g, "Ω")
    .replace(/<=>/g, "⇔")
    .replace(/=>/g, "⇒")
    .replace(/->/g, "→")
    .replace(/>=/g, "≥")
    .replace(/<=/g, "≤")
    .replace(/!=/g, "≠")
    .replace(/\^\{([^{}]+)\}/g, (_, g: string) => mapChars(g.trim(), SUPERSCRIPT_MAP) ?? `^(${g.trim()})`)
    .replace(/\^\(([0-9a-zA-Z+-]+)\)/g, (_, g: string) => mapChars(g.trim(), SUPERSCRIPT_MAP) ?? `^(${g.trim()})`)
    .replace(/\^([0-9nmkx])(?![0-9a-zA-Z])/g, (_, g: string) => SUPERSCRIPT_MAP[g] ?? `^${g}`)
    .replace(/_\{([^{}]+)\}/g, (_, g: string) => mapChars(g.trim(), SUBSCRIPT_MAP) ?? `_${g.trim()}`)
    .replace(/_([0-9])(?![0-9])/g, (_, g: string) => SUBSCRIPT_MAP[g] ?? `_${g}`)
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
