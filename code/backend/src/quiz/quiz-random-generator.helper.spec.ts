import {
  buildQuestionCanonicalKey,
  buildRandomizedFullExamQuestions,
  cleanStackedQuestionTags,
  evaluateAndCorrectQuestion,
  extractFormulasAndRules,
  isCrossSubjectFormulaCorruption,
  normalizeAndValidateLlmQuestion,
} from './quiz-random-generator.helper';

describe('quiz-random-generator.helper regression tests', () => {
  it('maps Pythagore Math 8 question to Pythagore formula and NEVER matches English Past Simple ("ago")', () => {
    const questionContent =
      '[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Tam giác ABC vuông tại A có AB = 6 cm, AC = 8 cm. Theo định lí Pythagore, độ dài cạnh huyền BC bằng:';
    const explanation =
      'Theo định lí Pythagore: BC² = AB² + AC² = 6² + 8² = 36 + 64 = 100 ⇒ BC = 10 cm.';

    const evalRes = evaluateAndCorrectQuestion({
      questionContent,
      options: ['10 cm', '14 cm', '12 cm', '48 cm'],
      correctOption: '10 cm',
      explanation,
      userAnswer: '14 cm',
      subjectName: 'Toán',
    });

    expect(evalRes.isCorrect).toBe(false);
    expect(evalRes.formulas.length).toBeGreaterThan(0);
    expect(evalRes.formulas.join(' ')).toMatch(/BC²\s*=\s*AB²\s*\+\s*AC²/i);
    expect(evalRes.formulas.join(' ')).not.toMatch(
      /Quá khứ đơn|didn't|V₂\/ed/i,
    );
    expect(evalRes.rememberTip || '').not.toMatch(/yesterday|ago|bất quy tắc/i);
    expect(evalRes.rememberTip || '').toMatch(/cạnh huyền|căn bậc hai/i);
  });

  it('still matches English Past Simple ("ago") when subject is Tiếng Anh', () => {
    const info = extractFormulasAndRules({
      questionContent:
        '[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] They ______ badminton two days ago.',
      explanation: 'Dấu hiệu "two days ago" dùng thì quá khứ đơn: played.',
      correctOption: 'played',
      subjectName: 'Tiếng Anh',
    });

    expect(info.formulas.join(' ')).toMatch(/Quá khứ đơn/i);
    expect(info.catalogTip || '').toMatch(/yesterday|ago/i);
  });

  it('detects legacy cross-subject English formula corruption stored on Math attempts', () => {
    expect(
      isCrossSubjectFormulaCorruption(
        "Quá khứ đơn: S + V₂/ed | Phủ định: S + didn't + V₀",
        'Toán',
        'Theo định lí Pythagore, tính cạnh huyền BC',
      ),
    ).toBe(true);
    expect(
      isCrossSubjectFormulaCorruption(
        'Gạch chân dấu hiệu quá khứ (yesterday, last..., ... ago) và kiểm tra động từ bất quy tắc.',
        'Toán',
        'Theo định lí Pythagore, tính cạnh huyền BC',
      ),
    ).toBe(true);
    expect(
      isCrossSubjectFormulaCorruption(
        "Quá khứ đơn: S + V₂/ed | Phủ định: S + didn't + V₀",
        'Tiếng Anh',
        'They played badminton two days ago.',
      ),
    ).toBe(false);
  });

  it('cleans stacked [Trắc nghiệm] tags down to at most one level tag and one type tag', () => {
    const stacked =
      '[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] [Trắc nghiệm] [Trắc nghiệm] Cho tam giác ABC có M, N là trung điểm AB, AC. Biết BC = 10 cm, độ dài MN bằng:';
    expect(cleanStackedQuestionTags(stacked)).toBe(
      '[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Cho tam giác ABC có M, N là trung điểm AB, AC. Biết BC = 10 cm, độ dài MN bằng:',
    );
  });

  it('generates 0 duplicate questions, 0 stacked tags, and 4 unique valid options across 50-question exams', () => {
    const duplicateSeeds = [
      {
        content:
          '[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] [Trắc nghiệm] [Trắc nghiệm] Cho tam giác ABC có M, N lần lượt là trung điểm của hai cạnh AB và AC. Biết BC = 10 cm, độ dài đường trung bình MN bằng:',
        options: ['5 cm', '10 cm', '20 cm', '2,5 cm'],
        correctOption: '5 cm',
        explanation: 'MN = BC / 2 = 5 cm.',
      },
      {
        content:
          '[Mức 2: Thông hiểu - Trung bình] Cho tam giác ABC có M, N lần lượt là trung điểm của hai cạnh AB và AC. Biết BC = 10 cm, độ dài đường trung bình MN bằng:',
        options: ['5 cm', '10 cm', '20 cm', '2,5 cm'],
        correctOption: '5 cm',
        explanation: 'MN = BC / 2 = 5 cm.',
      },
      {
        content:
          '[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] [Trắc nghiệm] Khai triển hằng đẳng thức bình phương của một hiệu (x - 2)² ta được:',
        options: ['x² - 4x + 4', 'x² + 4x + 4', 'x² - 4', 'x² - 2x + 4'],
        correctOption: 'x² - 4x + 4',
        explanation: '(x - 2)² = x² - 4x + 4.',
      },
    ];

    const subjects: Array<{
      name: string;
      grade: number;
      lessons?: Array<{ title: string; content: string }>;
    }> = [
      { name: 'Toán', grade: 6 },
      { name: 'Toán', grade: 7 },
      { name: 'Toán', grade: 8 },
      { name: 'Toán', grade: 9 },
      { name: 'Khoa học tự nhiên', grade: 6 },
      { name: 'Khoa học tự nhiên', grade: 7 },
      { name: 'Khoa học tự nhiên', grade: 8 },
      { name: 'Khoa học tự nhiên', grade: 9 },
      { name: 'Tiếng Anh', grade: 8 },
      { name: 'Lịch sử và Địa lí', grade: 8 },
      { name: 'Tin học', grade: 8 },
      { name: 'Công nghệ', grade: 8 },
      {
        name: 'Ngữ văn',
        grade: 8,
        lessons: [
          {
            title: 'Bài 1: Câu chuyện của lịch sử',
            content:
              'Truyện lịch sử: Tái hiện nhân vật và sự kiện lịch sử gắn với bối cảnh thời đại cụ thể.\nBiện pháp tu từ ẩn dụ: Gọi tên sự vật hiện tượng này bằng tên sự vật hiện tượng khác có nét tương đồng.\nBiện pháp tu từ hoán dụ: Gọi tên sự vật dựa trên quan hệ gần gũi thực tế giữa hai đối tượng.',
          },
        ],
      },
      {
        name: 'Giáo dục công dân',
        grade: 8,
        lessons: [
          {
            title: 'Bài 1: Tự hào về truyền thống dân tộc Việt Nam',
            content:
              'An toàn lao động: Tuân thủ đầy đủ quy tắc bảo hộ để phòng ngừa tai nạn đáng tiếc.\nPhòng chống bạo lực học đường: Tôn trọng bạn bè, chia sẻ và báo thầy cô khi có xung đột.',
          },
        ],
      },
      { name: 'Nghệ thuật', grade: 8 },
    ];

    for (const subj of subjects) {
      const questions = buildRandomizedFullExamQuestions({
        subjectName: subj.name,
        grade: subj.grade,
        numQuestions: 50,
        seedQuestions:
          subj.name === 'Toán' && subj.grade === 8 ? duplicateSeeds : [],
        lessons: subj.lessons || [],
      });

      expect(questions.length).toBeGreaterThanOrEqual(30);

      const seenCanonical = new Set<string>();
      for (const q of questions) {
        // Không còn lặp thẻ [Trắc nghiệm] [Trắc nghiệm]
        expect(q.content).not.toMatch(/\[Trắc nghiệm[^\]]*\]\s*\[Trắc nghiệm/i);
        expect(q.content).not.toMatch(/\[Mức[^\]]*\]\s*\[Mức/i);

        // Không trùng câu hỏi
        const canonical = buildQuestionCanonicalKey(q.content);
        expect(seenCanonical.has(canonical)).toBe(false);
        seenCanonical.add(canonical);

        if (q.questionType === 'MULTIPLE_CHOICE') {
          expect(q.options.length).toBe(4);
          expect(q.options).toContain(q.correctOption);
          const uniqueLower = new Set(
            q.options.map((o) => o.trim().toLowerCase()),
          );
          expect(uniqueLower.size).toBe(4);
        }
      }
    }
  });

  it('keeps formulas strictly isolated per subject (no false MATH match on "an toàn"/"tính toán" and no English leak)', () => {
    const khtnPhysics = evaluateAndCorrectQuestion({
      questionContent:
        '[Mức 2: Thông hiểu] [Trắc nghiệm - Vật lí 8] Hãy tính toán áp suất p biết áp lực F = 400 N tác dụng lên diện tích S = 0,2 m²:',
      options: ['2000 Pa', '80 Pa', '400 Pa', '200 Pa'],
      correctOption: '2000 Pa',
      explanation: 'Áp dụng công thức áp suất p = F / S = 400 / 0,2 = 2000 Pa.',
      userAnswer: '80 Pa',
      subjectName: 'Khoa học tự nhiên',
    });
    expect(khtnPhysics.formulas.join(' ')).toMatch(/p\s*=\s*F\s*\/\s*S/i);
    expect(khtnPhysics.formulas.join(' ')).not.toMatch(/Quá khứ đơn/i);

    const gdcd = evaluateAndCorrectQuestion({
      questionContent:
        '[Mức 1: Nhận biết] [Trắc nghiệm] Quy tắc an toàn giao thông nào sau đây học sinh phải tuân thủ?',
      options: [
        'Đội mũ bảo hiểm',
        'Đi ngược chiều',
        'Vượt đèn đỏ',
        'Đi hàng ba',
      ],
      correctOption: 'Đội mũ bảo hiểm',
      explanation: 'Luôn đội mũ bảo hiểm đạt chuẩn khi ngồi trên xe máy.',
      userAnswer: 'Vượt đèn đỏ',
      subjectName: 'Giáo dục công dân',
    });
    expect(gdcd.formulas).toEqual([]);
    expect(gdcd.rememberTip).toBeNull();

    const art = evaluateAndCorrectQuestion({
      questionContent:
        '[Mức 1: Nhận biết] [Trắc nghiệm] Trong Nghệ thuật, gam màu nóng gồm những màu nào?',
      options: [
        'Đỏ, cam, vàng',
        'Xanh lam, tím',
        'Đen, trắng',
        'Xám, nâu nhạt',
      ],
      correctOption: 'Đỏ, cam, vàng',
      explanation: 'Gam màu nóng gồm đỏ, cam, vàng tạo cảm giác ấm áp.',
      userAnswer: 'Đen, trắng',
      subjectName: 'Nghệ thuật',
    });
    expect(art.formulas).toEqual([]);
  });

  it('normalizes letter-based LLM correctOption and rejects mismatched answers', () => {
    const resolvedLetter = normalizeAndValidateLlmQuestion({
      content:
        '[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] [Trắc nghiệm] Kết quả phép tính 2³ là:',
      options: ['6', '8', '9', '12'],
      correctOption: 'B',
      explanation: '2³ = 2 × 2 × 2 = 8.',
    });
    expect(resolvedLetter).not.toBeNull();
    expect(resolvedLetter?.correctOption).toBe('8');
    expect(resolvedLetter?.content).not.toMatch(
      /\[Trắc nghiệm\]\s*\[Trắc nghiệm\]/,
    );

    const resolvedPrefixed = normalizeAndValidateLlmQuestion({
      content: '[Mức 1: Nhận biết - Dễ] Thủ đô của Việt Nam là:',
      options: ['Hà Nội', 'Đà Nẵng', 'Huế', 'Cần Thơ'],
      correctOption: 'A. Hà Nội',
      explanation: 'Hà Nội là thủ đô của nước CHXHCN Việt Nam.',
    });
    expect(resolvedPrefixed?.correctOption).toBe('Hà Nội');

    const invalidMismatch = normalizeAndValidateLlmQuestion({
      content: '[Mức 2: Thông hiểu] Kết quả 3 + 4 bằng bao nhiêu?',
      options: ['5', '6', '7', '8'],
      correctOption: '999',
      explanation: 'Sai lệch hoàn toàn với options.',
    });
    expect(invalidMismatch).toBeNull();
  });

  it('grades multiple-choice answers accurately across Unicode minus and ASCII hyphen', () => {
    const res = evaluateAndCorrectQuestion({
      questionContent:
        '[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Khai triển (x - 2)²:',
      options: ['x² − 4x + 4', 'x² + 4x + 4', 'x² − 4', 'x² − 2x + 4'],
      correctOption: 'x² − 4x + 4',
      explanation: '(x − 2)² = x² − 4x + 4.',
      userAnswer: 'x² - 4x + 4',
      subjectName: 'Toán',
    });
    expect(res.isCorrect).toBe(true);
  });
});
