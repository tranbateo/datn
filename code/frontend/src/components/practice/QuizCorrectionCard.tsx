"use client";

import {
  AlertTriangle,
  BookOpenCheck,
  Lightbulb,
  MessageSquareText,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  formatReadableFormula,
  parseFallbackCorrectionSteps,
} from "@/lib/format-formula";

interface QuizCorrectionCardProps {
  errorAnalysis?: string | null;
  studentAnswer?: string | null;
  correctOption: string;
  formulas?: string[];
  correctionSteps?: string[];
  correction?: string | null;
  explanation?: string | null;
  rememberTip?: string | null;
  subjectName?: string | null;
  onAskAi?: () => void;
}

export function QuizCorrectionCard({
  errorAnalysis,
  studentAnswer,
  correctOption,
  formulas,
  correctionSteps,
  correction,
  explanation,
  rememberTip,
  subjectName,
  onAskAi,
}: QuizCorrectionCardProps) {
  const cleanFormulas = (formulas || [])
    .map((f) => formatReadableFormula(f).trim())
    .filter(Boolean);

  const steps =
    correctionSteps && correctionSteps.length > 0
      ? correctionSteps.map((s) => formatReadableFormula(s))
      : parseFallbackCorrectionSteps(correction || explanation).map((s) =>
          formatReadableFormula(s),
        );

  const errorText = formatReadableFormula(
    errorAnalysis ||
      `Câu trả lời của em ("${studentAnswer?.trim() || "Bỏ trống"}") chưa chính xác.`,
  );

  return (
    <div className="mt-5 rounded-2xl border border-red-200 dark:border-red-800/70 overflow-hidden shadow-xs">
      {/* 1. Chỉ ra lỗi sai */}
      <div className="p-4 bg-red-50/90 dark:bg-red-950/30 border-b border-red-100 dark:border-red-900/50 flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
        <div className="text-sm flex-1 min-w-0">
          <p className="font-extrabold text-red-800 dark:text-red-300 mb-1">
            Chỉ ra lỗi sai của em
          </p>
          <p className="text-red-700 dark:text-red-200 leading-relaxed">
            {errorText}
          </p>
        </div>
      </div>

      {/* 2. Công thức / Cấu trúc sử dụng (Toán, Vật lí, Hóa học, Sinh học, Công nghệ, Tin học, Địa lí, Tiếng Anh...) */}
      {cleanFormulas.length > 0 && (
        <div className="p-4 bg-indigo-50/80 dark:bg-indigo-950/30 border-b border-indigo-100 dark:border-indigo-900/50 flex items-start gap-3">
          <BookOpenCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0 space-y-2">
            <p className="text-sm font-extrabold text-indigo-900 dark:text-indigo-200">
              Công thức / Cấu trúc áp dụng
            </p>
            <div className="flex flex-col gap-2">
              {cleanFormulas.map((formula, idx) => (
                <div
                  key={`f-${idx}`}
                  className="px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900/90 border border-indigo-200 dark:border-indigo-800 text-indigo-950 dark:text-indigo-100 font-semibold text-sm sm:text-[15px] leading-relaxed shadow-2xs"
                >
                  {formula}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 3. Sửa bài & Hướng dẫn giải chi tiết từng bước */}
      <div className="p-4 bg-emerald-50/70 dark:bg-emerald-950/20 space-y-3">
        <div className="flex items-start gap-3">
          <Wrench className="w-5 h-5 text-emerald-600 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-extrabold text-emerald-900 dark:text-emerald-200">
                Sửa bài & Hướng dẫn giải chi tiết
              </p>
              <span className="inline-flex items-center px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-extrabold shadow-2xs">
                Đáp án chuẩn: {formatReadableFormula(correctOption)}
              </span>
            </div>

            {steps.length > 0 && (
              <ol className="space-y-2">
                {steps.map((step, idx) => (
                  <li
                    key={`st-${idx}`}
                    className="flex items-start gap-2.5 text-sm text-gray-800 dark:text-gray-200 leading-relaxed"
                  >
                    <span className="mt-0.5 w-5 h-5 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-xs font-extrabold flex items-center justify-center flex-shrink-0">
                      {idx + 1}
                    </span>
                    <span className="flex-1 whitespace-pre-line">{step}</span>
                  </li>
                ))}
              </ol>
            )}

            {rememberTip && (
              <div className="mt-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-start gap-2.5 text-xs sm:text-sm text-amber-900 dark:text-amber-200 leading-relaxed">
                <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                <div>
                  <span className="font-extrabold">Mẹo ghi nhớ: </span>
                  {formatReadableFormula(rememberTip)}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 4. Nút Phương án B: Chuyển sang AI Gia sư bộ môn & tự động gửi câu hỏi */}
        {onAskAi && (
          <div className="pt-2 border-t border-emerald-200/70 dark:border-emerald-800/40 flex justify-end">
            <button
              type="button"
              onClick={onAskAi}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white text-xs sm:text-sm font-bold shadow-sm transition-all cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>
                Chưa hiểu kĩ? Hỏi AI Gia sư
                {subjectName ? ` môn ${subjectName}` : ""} giải thích sâu hơn
              </span>
              <MessageSquareText className="w-4 h-4 opacity-90" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
