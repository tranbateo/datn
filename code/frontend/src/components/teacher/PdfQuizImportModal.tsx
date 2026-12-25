"use client";

import { useState, useRef } from "react";
import {
  X,
  Upload,
  FileText,
  Sparkles,
  Loader2,
  CheckCircle2,
  Bot,
  Trash2,
  Plus,
  RotateCcw,
} from "lucide-react";
import { teacherService } from "@/services/teacher.service";
import { notify } from "@/lib/toast";
import { formatReadableFormula } from "@/lib/format-formula";

interface CourseOption {
  id: string;
  title: string;
  subject?: string;
  grade?: string;
  gradeNum?: number | null;
  assignedClasses?: string[];
}

interface ParsedPdfQuestion {
  content: string;
  questionType: "MULTIPLE_CHOICE" | "ESSAY";
  options: string[];
  correctOption: string;
  explanation: string;
  hasAnswerInPdf: boolean;
  solvedByAi: boolean;
}

interface PdfQuizImportModalProps {
  isOpen: boolean;
  courses: CourseOption[];
  onClose: () => void;
  onSuccess: () => void;
}

export default function PdfQuizImportModal({
  isOpen,
  courses,
  onClose,
  onSuccess,
}: PdfQuizImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [courseId, setCourseId] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [autoSolveMissing, setAutoSolveMissing] = useState(true);
  const [parsing, setParsing] = useState(false);
  const [parseStage, setParseStage] = useState("");
  const [parseProgress, setParseProgress] = useState(0);

  // Step 2: Preview & Edit state
  const [quizTitle, setQuizTitle] = useState("");
  const [duration, setDuration] = useState(30);
  const [metaInfo, setMetaInfo] = useState<{
    fileName: string;
    totalPages: number;
    usedOcr: boolean;
    hasExplicitAnswerSection: boolean;
    examPageCount: number;
    answerPageCount: number;
    answeredFromPdfCount: number;
    solvedByAiCount: number;
  } | null>(null);
  const [questions, setQuestions] = useState<ParsedPdfQuestion[]>([]);
  const [solvingMore, setSolvingMore] = useState(false);
  const [saving, setSaving] = useState(false);

  const effectiveCourseId = courseId || courses[0]?.id || "";

  if (!isOpen) return null;

  const resetAll = () => {
    setStep(1);
    setSelectedFile(null);
    setQuizTitle("");
    setDuration(30);
    setMetaInfo(null);
    setQuestions([]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleClose = () => {
    if (parsing || saving) return;
    resetAll();
    onClose();
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      notify("Chỉ chấp nhận tệp đề kiểm tra định dạng .pdf!");
      e.target.value = "";
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      notify("File PDF không được vượt quá 20MB.");
      e.target.value = "";
      return;
    }
    setSelectedFile(file);
  };

  const handleParsePdf = async () => {
    if (!selectedFile) {
      notify("Vui lòng chọn file PDF đề kiểm tra.");
      return;
    }
    if (!effectiveCourseId) {
      notify("Vui lòng chọn Môn học / Khóa học áp dụng.");
      return;
    }

    setParsing(true);
    setParseStage("Đang tải file đề PDF lên máy chủ...");
    setParseProgress(10);
    try {
      const startRes = await teacherService.importQuizFromPdf(
        selectedFile,
        effectiveCourseId,
        autoSolveMissing,
      );

      let finalResult =
        startRes.questions && startRes.fileName
          ? {
              fileName: startRes.fileName,
              suggestedTitle: startRes.suggestedTitle || "",
              totalPages: startRes.totalPages || 1,
              usedOcr: Boolean(startRes.usedOcr),
              hasExplicitAnswerSection: Boolean(
                startRes.hasExplicitAnswerSection,
              ),
              examPageCount: startRes.examPageCount || startRes.totalPages || 1,
              answerPageCount: startRes.answerPageCount || 0,
              extractedCount:
                startRes.extractedCount || startRes.questions.length,
              answeredFromPdfCount: startRes.answeredFromPdfCount || 0,
              solvedByAiCount: startRes.solvedByAiCount || 0,
              questions: startRes.questions,
            }
          : null;

      // Async Job + Polling chống timeout Netlify (hỗ trợ đề scan OCR & Qwen3-8B Colab)
      if (!finalResult && startRes.jobId) {
        setParseStage(startRes.stage || "Đang phân tích & OCR đề PDF...");
        setParseProgress(startRes.progress || 15);
        const deadline = Date.now() + 180_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1800));
          const poll = await teacherService.getImportPdfJobStatus(startRes.jobId);
          setParseStage(poll.stage || "Đang xử lý đề PDF...");
          setParseProgress(poll.progress || 20);
          if (poll.status === "COMPLETED" && poll.result) {
            finalResult = {
              ...poll.result,
              hasExplicitAnswerSection: Boolean(
                poll.result.hasExplicitAnswerSection,
              ),
              examPageCount:
                poll.result.examPageCount || poll.result.totalPages || 1,
              answerPageCount: poll.result.answerPageCount || 0,
            };
            break;
          }
          if (poll.status === "FAILED") {
            throw new Error(
              poll.error || "Không thể phân tích file PDF đề thi.",
            );
          }
        }
        if (!finalResult) {
          throw new Error(
            "Quá thời gian chờ phân tích đề PDF. Vui lòng thử lại hoặc tách đề ngắn hơn.",
          );
        }
      }

      if (!finalResult) {
        throw new Error("Không nhận được kết quả trích xuất từ máy chủ.");
      }

      setQuizTitle(
        finalResult.suggestedTitle || selectedFile.name.replace(/\.pdf$/i, ""),
      );
      setDuration(
        Math.min(60, Math.max(15, Math.ceil(finalResult.extractedCount * 1.5))),
      );
      setMetaInfo({
        fileName: finalResult.fileName,
        totalPages: finalResult.totalPages,
        usedOcr: finalResult.usedOcr,
        hasExplicitAnswerSection: Boolean(finalResult.hasExplicitAnswerSection),
        examPageCount: finalResult.examPageCount || finalResult.totalPages || 1,
        answerPageCount: finalResult.answerPageCount || 0,
        answeredFromPdfCount: finalResult.answeredFromPdfCount,
        solvedByAiCount: finalResult.solvedByAiCount,
      });
      setQuestions(
        (finalResult.questions || []).map((q) => ({
          ...q,
          content: formatReadableFormula(q.content),
          correctOption: formatReadableFormula(q.correctOption),
          explanation: formatReadableFormula(q.explanation),
          options:
            q.questionType === "MULTIPLE_CHOICE"
              ? [...q.options.map((o) => formatReadableFormula(o)), "", "", "", ""].slice(0, 4)
              : [],
        })),
      );
      setStep(2);
      notify(
        `Đã đọc thành công ${finalResult.extractedCount} câu hỏi từ PDF${
          finalResult.usedOcr ? " (đã tự động OCR bản scan)" : ""
        }${
          finalResult.solvedByAiCount > 0
            ? ` — AI tự giải ${finalResult.solvedByAiCount} câu`
            : ""
        }!`,
      );
    } catch (err: unknown) {
      notify(
        err instanceof Error
          ? err.message
          : "Không thể phân tích file PDF đề thi. Vui lòng thử lại.",
      );
    } finally {
      setParsing(false);
      setParseStage("");
      setParseProgress(0);
    }
  };

  const handleSolveMissingWithAi = async () => {
    const missingIdx: number[] = [];
    questions.forEach((q, i) => {
      if (!q.correctOption.trim() || !q.explanation.trim()) {
        missingIdx.push(i);
      }
    });
    if (missingIdx.length === 0) {
      notify("Tất cả các câu hỏi đều đã có đáp án và hướng dẫn giải!");
      return;
    }

    setSolvingMore(true);
    try {
      const batch = missingIdx.slice(0, 15);
      const solved = await teacherService.solveManualQuestions({
        courseId: effectiveCourseId,
        questions: batch.map((idx) => ({
          content: questions[idx].content,
          options:
            questions[idx].questionType === "MULTIPLE_CHOICE"
              ? questions[idx].options.map((o) => o.trim()).filter(Boolean)
              : [],
          correctOption: questions[idx].correctOption || undefined,
          explanation: questions[idx].explanation || undefined,
        })),
      });

      setQuestions((prev) => {
        const next = [...prev];
        batch.forEach((origIdx, bIdx) => {
          const item = solved[bIdx];
          if (!item) return;
          next[origIdx] = {
            ...next[origIdx],
            correctOption: item.correctOption || next[origIdx].correctOption,
            explanation: item.explanation || next[origIdx].explanation,
            solvedByAi: true,
          };
        });
        return next;
      });
      notify(`AI đã giải bổ sung ${batch.length} câu hỏi thành công!`);
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "AI chưa thể giải bổ sung lúc này.",
      );
    } finally {
      setSolvingMore(false);
    }
  };

  const handleSaveDraftQuiz = async () => {
    if (!quizTitle.trim()) {
      notify("Vui lòng nhập tên đề kiểm tra.");
      return;
    }
    const validQuestions = questions
      .map((q) => {
        const cleanOpts =
          q.questionType === "MULTIPLE_CHOICE"
            ? q.options.map((o) => o.trim()).filter(Boolean)
            : [];
        return {
          content: q.content.trim(),
          options: cleanOpts,
          correctOption: q.correctOption.trim(),
          explanation: q.explanation.trim(),
        };
      })
      .filter((q) => q.content.length > 0);

    if (validQuestions.length === 0) {
      notify("Đề kiểm tra phải có ít nhất 1 câu hỏi hợp lệ.");
      return;
    }

    setSaving(true);
    try {
      await teacherService.createQuizWithAiQuestions({
        title: quizTitle.trim(),
        courseId: effectiveCourseId || undefined,
        duration: Number(duration) || 30,
        autoSolveWithAi: autoSolveMissing,
        questions: validQuestions,
      });
      notify(
        `Đã lưu đề "${quizTitle.trim()}" (${validQuestions.length} câu) ở trạng thái Bản nháp (DRAFT). Bấm "Duyệt" → "Giao bài" để gửi ngay cho học sinh!`,
      );
      onSuccess();
      resetAll();
      onClose();
    } catch (err: unknown) {
      notify(
        err instanceof Error ? err.message : "Không thể lưu đề kiểm tra.",
      );
    } finally {
      setSaving(false);
    }
  };

  const mcCount = questions.filter((q) => q.questionType === "MULTIPLE_CHOICE").length;
  const essayCount = questions.length - mcCount;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-3 sm:p-4">
      <div className="bg-white dark:bg-gray-900 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl border border-gray-100 dark:border-gray-800 overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 p-5 border-b border-gray-100 dark:border-gray-800 bg-gradient-to-r from-emerald-50/70 via-white to-blue-50/70 dark:from-emerald-950/30 dark:via-gray-900 dark:to-blue-950/30">
          <div>
            <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <FileText className="w-5 h-5 text-emerald-600" />
              Nhập Đề Kiểm Tra Từ File PDF (AI Tự Giải & Chấm Sửa Lỗi)
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              Hỗ trợ cả đề đã có lời giải hoặc chưa có đáp án — AI sẽ tách câu hỏi (Trắc nghiệm & Tự luận), tự giải đáp án chi tiết để giáo viên duyệt giao và tự động sửa lỗi cho học sinh.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-gray-400 hover:text-gray-600 p-1.5 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        {step === 1 ? (
          <div className="p-6 space-y-5 overflow-y-auto">
            <div>
              <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                Khóa học / Môn học áp dụng *
              </label>
              <select
                value={effectiveCourseId}
                onChange={(e) => setCourseId(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-gray-300 dark:border-gray-700 rounded-xl bg-white dark:bg-gray-800 text-sm font-medium"
              >
                <option value="">-- Chọn khóa học / môn học --</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                    {c.assignedClasses && c.assignedClasses.length > 0
                      ? ` (Lớp ${c.assignedClasses.join(", ")})`
                      : ""}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                Tệp đề kiểm tra định dạng PDF *
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                onChange={handleFilePick}
                className="hidden"
              />
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-emerald-300 dark:border-emerald-800 rounded-2xl p-8 text-center cursor-pointer hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20 transition-colors"
              >
                <Upload className="w-10 h-10 text-emerald-600 mx-auto mb-3" />
                {selectedFile ? (
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-emerald-700 dark:text-emerald-300 break-all">
                      {selectedFile.name}
                    </div>
                    <div className="text-xs text-gray-500">
                      {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB • Nhấn để chọn tệp khác
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-gray-800 dark:text-gray-200">
                      Nhấn để chọn file đề PDF từ máy tính
                    </div>
                    <div className="text-xs text-gray-500">
                      Chấp nhận file PDF chuẩn (tối đa 20MB) — có thể kèm hoặc chưa kèm bảng đáp án/lời giải
                    </div>
                  </div>
                )}
              </div>
            </div>

            <label className="flex items-start gap-3 p-4 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSolveMissing}
                onChange={(e) => setAutoSolveMissing(e.target.checked)}
                className="mt-0.5 rounded border-blue-400 text-blue-600"
              />
              <div className="text-xs leading-relaxed text-blue-900 dark:text-blue-200">
                <div className="font-bold flex items-center gap-1.5">
                  <Bot className="w-4 h-4 text-blue-600" />
                  AI tự động giải đáp án & viết hướng dẫn chi tiết nếu đề PDF chưa có lời giải
                </div>
                <p className="text-blue-700/90 dark:text-blue-300/80 mt-0.5">
                  Nếu đề PDF đã có đáp án sẵn, AI sẽ giữ nguyên đáp án chuẩn của giáo viên. Nếu câu nào chưa có lời giải, AI tự giải và tạo lời giải từng bước để sau này sửa lỗi cho học sinh.
                </p>
              </div>
            </label>

            {parsing && (
              <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-emerald-800 dark:text-emerald-200">
                  <span className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                    {parseStage || "Đang phân tích file PDF..."}
                  </span>
                  <span>{parseProgress}%</span>
                </div>
                <div className="w-full h-2 bg-emerald-100 dark:bg-emerald-900/60 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 rounded-full transition-all duration-500"
                    style={{ width: `${Math.max(8, parseProgress)}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-3 pt-2 border-t border-gray-100 dark:border-gray-800">
              <button
                type="button"
                onClick={handleClose}
                disabled={parsing}
                className="px-4 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 rounded-xl"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleParsePdf}
                disabled={parsing || !selectedFile || !effectiveCourseId}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50 shadow-sm"
              >
                {parsing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    AI đang đọc đề PDF & giải đáp án...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    Phân tích đề PDF bằng AI
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Step 2 Summary & Config */}
            <div className="p-4 sm:p-5 border-b border-gray-100 dark:border-gray-800 space-y-3 bg-gray-50/60 dark:bg-gray-900/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                  <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                    {questions.length} câu ({mcCount} Trắc nghiệm • {essayCount} Tự luận)
                  </span>
                  {metaInfo && metaInfo.answeredFromPdfCount > 0 && (
                    <span className="px-2.5 py-1 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
                      Có sẵn trong PDF: {metaInfo.answeredFromPdfCount} câu
                    </span>
                  )}
                  {metaInfo && metaInfo.solvedByAiCount > 0 && (
                    <span className="px-2.5 py-1 rounded-full bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300">
                      AI tự giải: {metaInfo.solvedByAiCount} câu
                    </span>
                  )}
                  {metaInfo?.hasExplicitAnswerSection && (
                    <span className="px-2.5 py-1 rounded-full bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300">
                      Đã tách riêng Đề ({metaInfo.examPageCount} trang) & Đáp án ({metaInfo.answerPageCount} trang)
                    </span>
                  )}
                  {metaInfo?.usedOcr && (
                    <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800">
                      Đã OCR PDF scan
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSolveMissingWithAi}
                    disabled={solvingMore}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 disabled:opacity-50"
                  >
                    {solvingMore ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Bot className="w-3.5 h-3.5" />
                    )}
                    AI giải câu còn trống
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Chọn PDF khác
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-9">
                  <label className="block text-[11px] font-bold text-gray-500 mb-1">
                    Tên đề kiểm tra *
                  </label>
                  <input
                    type="text"
                    value={quizTitle}
                    onChange={(e) => setQuizTitle(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-xl bg-white dark:bg-gray-800 text-sm font-semibold"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-bold text-gray-500 mb-1">
                    Thời gian (phút)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={120}
                    value={duration}
                    onChange={(e) => setDuration(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-xl bg-white dark:bg-gray-800 text-sm font-semibold"
                  />
                </div>
              </div>
            </div>

            {/* Editable Questions List */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {questions.map((q, qIdx) => (
                <div
                  key={qIdx}
                  className="p-4 rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900/60 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-extrabold text-gray-900 dark:text-white">
                        Câu {qIdx + 1}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          q.questionType === "MULTIPLE_CHOICE"
                            ? "bg-blue-50 text-blue-700"
                            : "bg-pink-50 text-pink-700"
                        }`}
                      >
                        {q.questionType === "MULTIPLE_CHOICE"
                          ? "Trắc nghiệm"
                          : "Tự luận"}
                      </span>
                      {q.hasAnswerInPdf ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" /> Đáp án từ PDF
                        </span>
                      ) : q.solvedByAi ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 inline-flex items-center gap-1">
                          <Sparkles className="w-3 h-3" /> AI tự giải
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">
                          Chưa có đáp án
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setQuestions((prev) => prev.filter((_, i) => i !== qIdx))
                      }
                      className="text-rose-500 hover:bg-rose-50 p-1 rounded-lg"
                      title="Xóa câu này"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <textarea
                    rows={2}
                    value={q.content}
                    onChange={(e) => {
                      const next = [...questions];
                      next[qIdx] = { ...next[qIdx], content: e.target.value };
                      setQuestions(next);
                    }}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-sm resize-none"
                  />

                  {q.questionType === "MULTIPLE_CHOICE" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {q.options.map((opt, oIdx) => {
                        const isRight =
                          Boolean(opt.trim()) &&
                          q.correctOption.trim().toLowerCase() ===
                            opt.trim().toLowerCase();
                        return (
                          <div key={oIdx} className="flex items-center gap-2">
                            <input
                              type="radio"
                              name={`pdf-ans-${qIdx}`}
                              checked={isRight}
                              onChange={() => {
                                const next = [...questions];
                                next[qIdx] = {
                                  ...next[qIdx],
                                  correctOption: opt.trim(),
                                };
                                setQuestions(next);
                              }}
                              title="Chọn làm đáp án đúng"
                            />
                            <span className="text-xs font-bold text-gray-400 w-4">
                              {String.fromCharCode(65 + oIdx)}.
                            </span>
                            <input
                              type="text"
                              value={opt}
                              onChange={(e) => {
                                const next = [...questions];
                                const nextOpts = [...next[qIdx].options];
                                const oldVal = nextOpts[oIdx];
                                nextOpts[oIdx] = e.target.value;
                                next[qIdx] = {
                                  ...next[qIdx],
                                  options: nextOpts,
                                  correctOption:
                                    next[qIdx].correctOption === oldVal
                                      ? e.target.value
                                      : next[qIdx].correctOption,
                                };
                                setQuestions(next);
                              }}
                              className={`flex-1 px-2.5 py-1.5 border rounded-lg text-xs ${
                                isRight
                                  ? "border-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/20 font-semibold"
                                  : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800"
                              }`}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-emerald-700 dark:text-emerald-400 mb-1">
                        Đáp án chuẩn
                      </label>
                      <input
                        type="text"
                        value={q.correctOption}
                        onChange={(e) => {
                          const next = [...questions];
                          next[qIdx] = {
                            ...next[qIdx],
                            correctOption: e.target.value,
                          };
                          setQuestions(next);
                        }}
                        placeholder="Đáp án đúng..."
                        className="w-full px-3 py-1.5 border border-emerald-200 dark:border-emerald-800 rounded-lg bg-emerald-50/40 dark:bg-emerald-950/20 text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-gray-500 mb-1">
                        Hướng dẫn giải (AI dùng để sửa lỗi khi HS làm sai)
                      </label>
                      <textarea
                        rows={2}
                        value={q.explanation}
                        onChange={(e) => {
                          const next = [...questions];
                          next[qIdx] = {
                            ...next[qIdx],
                            explanation: e.target.value,
                          };
                          setQuestions(next);
                        }}
                        placeholder="Công thức: ... Bước 1..., Bước 2..."
                        className="w-full px-3 py-1.5 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-xs resize-y"
                      />
                    </div>
                  </div>
                </div>
              ))}

              <button
                type="button"
                onClick={() =>
                  setQuestions((prev) => [
                    ...prev,
                    {
                      questionType: "MULTIPLE_CHOICE",
                      content: "",
                      options: ["", "", "", ""],
                      correctOption: "",
                      explanation: "",
                      hasAnswerInPdf: false,
                      solvedByAi: false,
                    },
                  ])
                }
                className="w-full py-2.5 border border-dashed border-gray-300 dark:border-gray-700 rounded-xl text-xs font-bold text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 inline-flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" /> Thêm câu hỏi bổ sung
              </button>
            </div>

            {/* Footer */}
            <div className="p-4 sm:p-5 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between gap-3 bg-gray-50/70 dark:bg-gray-900">
              <div className="text-xs text-gray-500">
                Đề sẽ lưu ở trạng thái <strong>Bản nháp (DRAFT)</strong> để giáo viên duyệt trước khi giao cho học sinh (<code>BR-QUIZ-001</code>).
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={saving}
                  className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleSaveDraftQuiz}
                  disabled={saving || questions.length === 0}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {saving
                    ? "Đang lưu đề kiểm tra..."
                    : `Lưu đề (${questions.length} câu — Chờ duyệt)`}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
