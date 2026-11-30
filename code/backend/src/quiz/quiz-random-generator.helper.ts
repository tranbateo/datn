export interface GeneratedQuizQuestionItem {
  content: string;
  options: string[]; // Mảng 4 phương án cho Trắc nghiệm, hoặc mảng rỗng [] cho Tự luận
  correctOption: string; // Đáp án đúng (Trắc nghiệm) hoặc Đáp án / Lời giải chuẩn (Tự luận)
  explanation: string;
  questionType: 'MULTIPLE_CHOICE' | 'ESSAY';
  difficulty: 'EASY' | 'MEDIUM' | 'HARD' | 'ADVANCED';
}

const CONNECTOR_STOP_WORDS = new Set([
  'va',
  'la',
  'cua',
  'cac',
  'nhung',
  'trong',
  'cho',
  'voi',
  'theo',
  'khi',
  'thi',
  'sau',
  'day',
  'nhau',
  'khac',
  'thuoc',
  'duoc',
  'khong',
  'phai',
  'hoac',
  'nhu',
  'nay',
  'kia',
  've',
  'ra',
  'di',
  'ma',
  'bi',
  'da',
  'se',
  'ta',
  'em',
  'and',
  'the',
  'our',
  'for',
  'with',
  'of',
  'in',
  'to',
  'on',
  'at',
  'is',
  'or',
  'as',
  'by',
  'be',
  'chuong',
  'bai',
  'unit',
  'units',
  'mon',
  'lop',
  'khoi',
  'sgk',
  'ket',
  'noi',
  'tri',
  'thuc',
  'cuoc',
  'song',
  'muc',
  'trac',
  'nghiem',
  'luan',
  'ii',
  'iii',
  'iv',
  'vi',
  'vii',
  'viii',
  'ix',
]);

const UNIGRAM_STOP_WORDS = new Set([
  ...CONNECTOR_STOP_WORDS,
  'phan',
  'chu',
  'chuyen',
  'hoc',
  'tap',
  'nang',
  'cao',
  'boi',
  'duong',
  'ban',
  'mot',
  'hai',
  'hinh',
  'tinh',
  'quy',
  'tac',
  'khai',
  'niem',
  'phep',
  'dung',
  'sai',
  'bang',
  'lon',
  'hon',
  'nho',
  'nhat',
  'truoc',
  'giua',
  'ngoai',
  'duoi',
  'tren',
  'hieu',
  'biet',
  'van',
  'tong',
  'tich',
  'thuong',
  'qua',
  'dai',
  'rong',
  'gia',
  'cach',
  'loai',
  'nhom',
  'chinh',
  'phuong',
  'phap',
  'dieu',
  'kien',
  'luat',
  'chuan',
  'xac',
]);

export function normalizeVietnameseText(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase();
}

function extractScopeKeywords(text: string): Set<string> {
  const normalized = normalizeVietnameseText(text)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const rawWords = normalized
    .split(' ')
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w));

  const tokens = new Set<string>();

  // Informative unigrams (length >= 3 and not overly generic)
  for (const w of rawWords) {
    if (w.length >= 3 && !UNIGRAM_STOP_WORDS.has(w)) {
      tokens.add(w);
    }
  }

  // Informative Vietnamese 2-word bigrams (preserves 2-letter roots like "so nguyen", "phan so", "hinh thoi", "do dai", "tu lay")
  for (let i = 0; i < rawWords.length - 1; i++) {
    const a = rawWords[i];
    const b = rawWords[i + 1];
    if (CONNECTOR_STOP_WORDS.has(a) || CONNECTOR_STOP_WORDS.has(b)) continue;
    if (UNIGRAM_STOP_WORDS.has(a) && UNIGRAM_STOP_WORDS.has(b)) continue;
    tokens.add(`${a} ${b}`);
  }

  return tokens;
}

export function buildScopeMatcher(
  selectedLessons: { title: string; content: string | null }[],
  unselectedLessons: { title: string; content: string | null }[],
  extraTopic?: string,
) {
  const selectedTitleTokens = new Set<string>();
  const selectedTokens = new Set<string>();

  for (const l of selectedLessons) {
    for (const tok of extractScopeKeywords(l.title)) {
      selectedTitleTokens.add(tok);
      selectedTokens.add(tok);
    }
    for (const tok of extractScopeKeywords(l.content || '')) {
      selectedTokens.add(tok);
    }
  }
  if (extraTopic?.trim()) {
    for (const tok of extractScopeKeywords(extraTopic)) {
      selectedTitleTokens.add(tok);
      selectedTokens.add(tok);
    }
  }

  const unselectedOnlyTitleTokens = new Set<string>();
  const unselectedOnlyTokens = new Set<string>();
  for (const l of unselectedLessons) {
    for (const tok of extractScopeKeywords(l.title)) {
      if (!selectedTokens.has(tok)) {
        unselectedOnlyTitleTokens.add(tok);
        unselectedOnlyTokens.add(tok);
      }
    }
    for (const tok of extractScopeKeywords(l.content || '')) {
      if (!selectedTokens.has(tok)) {
        unselectedOnlyTokens.add(tok);
      }
    }
  }

  return (text: string): boolean => {
    if (selectedTokens.size === 0) return true;
    const norm = ` ${normalizeVietnameseText(text)
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()} `;
    let selectedScore = 0;
    let unselectedScore = 0;

    for (const tok of selectedTokens) {
      if (norm.includes(` ${tok} `)) {
        const isBigram = tok.includes(' ');
        const inTitle = selectedTitleTokens.has(tok);
        selectedScore +=
          (isBigram ? 4 : 1) + (inTitle ? (isBigram ? 3 : 2) : 0);
      }
    }
    for (const tok of unselectedOnlyTokens) {
      if (norm.includes(` ${tok} `)) {
        const isBigram = tok.includes(' ');
        const inTitle = unselectedOnlyTitleTokens.has(tok);
        unselectedScore +=
          (isBigram ? 4 : 1) + (inTitle ? (isBigram ? 3 : 2) : 0);
      }
    }

    if (selectedScore === 0) return false;
    return selectedScore >= unselectedScore * 1.25;
  };
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/**
 * Tính thời gian làm bài (30 - 60 phút) dựa trên số lượng câu hỏi (30 - 50 câu)
 */
export function calculateDurationFromQuestionCount(
  numQuestions: number,
): number {
  if (numQuestions <= 30) return 30;
  if (numQuestions >= 50) return 60;
  // Nội suy tuyến tính từ 30 câu (30 phút) đến 50 câu (60 phút), làm tròn đến 5 phút
  const rawMinutes = 30 + ((numQuestions - 30) / 20) * 30;
  return Math.round(rawMinutes / 5) * 5;
}

/**
 * Sinh các câu hỏi Trắc nghiệm & Tự luận biến thiên số liệu ngẫu nhiên theo môn học & khối lớp
 */
function buildParametricSubjectQuestions(
  subjectName: string,
  grade: number,
  targetCount: number,
): GeneratedQuizQuestionItem[] {
  const results: GeneratedQuizQuestionItem[] = [];
  const subj = subjectName.toLowerCase();

  for (let i = 0; i < targetCount; i++) {
    // -----------------------------------------------------------------------
    // 1. MÔN TOÁN (KHỐI 6, 7, 8, 9)
    // -----------------------------------------------------------------------
    if (subj.includes('toán')) {
      const variantType = i % 6;
      if (grade === 6) {
        if (variantType === 0) {
          const a = randomInt(2, 5);
          const m = randomInt(2, 4);
          const n = randomInt(1, 3);
          const ans = `${a}^${m + n}`;
          const opts = shuffleArray([
            ans,
            `${a}^${m * n}`,
            `${a * 2}^${m + n}`,
            `${a}^${Math.abs(m - n)}`,
          ]);
          results.push({
            content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] Kết quả của phép nhân hai lũy thừa cùng cơ số ${a}^${m} . ${a}^${n} viết dưới dạng một lũy thừa là:`,
            options: opts,
            correctOption: ans,
            explanation: `Khi nhân hai lũy thừa cùng cơ số ${a}, ta giữ nguyên cơ số và cộng hai số mũ: ${a}^(${m}+${n}) = ${ans}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'EASY',
          });
        } else if (variantType === 1) {
          const k = randomInt(4, 12);
          const a = k * 2;
          const b = k * 3;
          const ucln = gcd(a, b);
          const bcnn = (a * b) / ucln;
          const opts = shuffleArray([
            `ƯCLN = ${ucln} và BCNN = ${bcnn}`,
            `ƯCLN = ${bcnn} và BCNN = ${ucln}`,
            `ƯCLN = ${k} và BCNN = ${a + b}`,
            `ƯCLN = 2 và BCNN = ${a * b}`,
          ]);
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Cho hai số tự nhiên ${a} và ${b}. Ước chung lớn nhất (ƯCLN) và Bội chung nhỏ nhất (BCNN) của hai số đó lần lượt là:`,
            options: opts,
            correctOption: `ƯCLN = ${ucln} và BCNN = ${bcnn}`,
            explanation: `Ta có ${a} = 2 . ${k} và ${b} = 3 . ${k} nên ƯCLN(${a}, ${b}) = ${ucln} và BCNN(${a}, ${b}) = (${a} . ${b}) / ${ucln} = ${bcnn}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        } else if (variantType === 2) {
          const x = randomInt(6, 18);
          const y = randomInt(4, 15);
          const prod = x * y;
          const opts = shuffleArray([
            `${prod}`,
            `-${prod}`,
            `-${x + y}`,
            `${x + y}`,
          ]);
          results.push({
            content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] Kết quả của phép nhân hai số nguyên âm (-${x}) . (-${y}) bằng:`,
            options: opts,
            correctOption: `${prod}`,
            explanation: `Tích của hai số nguyên cùng dấu âm luôn là một số nguyên dương: (-${x}) . (-${y}) = ${x} . ${y} = ${prod}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'EASY',
          });
        } else if (variantType === 3) {
          const d1 = randomInt(4, 12) * 2;
          const d2 = randomInt(5, 15) * 2;
          const area = (d1 * d2) / 2;
          const opts = shuffleArray([
            `${area} cm²`,
            `${d1 * d2} cm²`,
            `${d1 + d2} cm²`,
            `${(d1 + d2) * 2} cm²`,
          ]);
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Một hình thoi có độ dài hai đường chéo lần lượt là ${d1} cm và ${d2} cm. Diện tích của hình thoi đó bằng:`,
            options: opts,
            correctOption: `${area} cm²`,
            explanation: `Diện tích hình thoi bằng nửa tích độ dài hai đường chéo: S = (${d1} × ${d2}) / 2 = ${area} (cm²).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        } else if (variantType === 4) {
          const n = randomInt(20, 90);
          const ans = `${n}/${n + 1}`;
          const opts = shuffleArray([
            ans,
            `${n + 1}/${n}`,
            `1/${n + 1}`,
            `${n - 1}/${n + 1}`,
          ]);
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm] Tính tổng dãy phân số theo quy luật: S = 1/(1.2) + 1/(2.3) + 1/(3.4) + ... + 1/(${n}.${n + 1}). Kết quả thu gọn của S là:`,
            options: opts,
            correctOption: ans,
            explanation: `Áp dụng công thức khử liên tiếp 1/[k(k+1)] = 1/k - 1/(k+1), ta có S = 1 - 1/${n + 1} = ${ans}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'HARD',
          });
        } else {
          // Câu hỏi TỰ LUẬN Toán 6
          const base = randomInt(15, 45);
          const p = randomInt(2, 3);
          const mult = randomInt(2, 5);
          const powerVal = Math.pow(2, p);
          const total = base + mult * powerVal;
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Tự luận] Thực hiện phép tính từng bước và ghi kết quả cuối cùng của biểu thức: A = ${base} + ${mult} × 2^${p} - 2026^0.`,
            options: [],
            correctOption: `${total - 1}`,
            explanation: `Bước 1 (Tính lũy thừa): 2^${p} = ${powerVal} và 2026^0 = 1. Bước 2 (Tính nhân): ${mult} × ${powerVal} = ${mult * powerVal}. Bước 3 (Cộng, trừ): A = ${base} + ${mult * powerVal} - 1 = ${total - 1}.`,
            questionType: 'ESSAY',
            difficulty: 'ADVANCED',
          });
        }
      } else if (grade === 7) {
        if (variantType === 0) {
          const a = randomInt(3, 12);
          const sq = a * a;
          const opts = shuffleArray([`${a}`, `-${a}`, `${sq}`, `±${a}`]);
          results.push({
            content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] Căn bậc hai số học của số ${sq} là:`,
            options: opts,
            correctOption: `${a}`,
            explanation: `Căn bậc hai số học của số a không âm là số x không âm sao cho x² = a. Vì ${a} > 0 và ${a}² = ${sq} nên √${sq} = ${a}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'EASY',
          });
        } else if (variantType === 1) {
          const gB = randomInt(40, 75);
          const gC = randomInt(35, 60);
          const gA = 180 - gB - gC;
          const opts = shuffleArray([
            `${gA}°`,
            `${gB + gC}°`,
            `${90 - gB}°`,
            `${180 - gB}°`,
          ]);
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Cho tam giác ABC có số đo góc B = ${gB}° và góc C = ${gC}°. Số đo góc A của tam giác ABC bằng:`,
            options: opts,
            correctOption: `${gA}°`,
            explanation: `Tổng ba góc trong một tam giác bằng 180° nên góc A = 180° - (${gB}° + ${gC}°) = ${gA}°.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        } else if (variantType === 2) {
          const k = randomInt(4, 10);
          const r1 = 2;
          const r2 = 3;
          const sum = k * (r1 + r2);
          const x = k * r1;
          const y = k * r2;
          const ans = `x = ${x}, y = ${y}`;
          const opts = shuffleArray([
            ans,
            `x = ${y}, y = ${x}`,
            `x = ${k}, y = ${sum - k}`,
            `x = ${r1}, y = ${r2}`,
          ]);
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm] Tìm hai số x, y biết x/${r1} = y/${r2} và x + y = ${sum}:`,
            options: opts,
            correctOption: ans,
            explanation: `Áp dụng tính chất dãy tỉ số bằng nhau: x/${r1} = y/${r2} = (x + y)/(${r1} + ${r2}) = ${sum}/${r1 + r2} = ${k} => x = ${x}, y = ${y}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'HARD',
          });
        } else if (variantType === 3) {
          const a = randomInt(1, 5);
          const b = a + randomInt(3, 8);
          const minVal = b - a;
          const opts = shuffleArray([`${minVal}`, `${a + b}`, `0`, `${a}`]);
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Trắc nghiệm] Giá trị nhỏ nhất của biểu thức P = |x - ${a}| + |x - ${b}| với mọi số thực x là:`,
            options: opts,
            correctOption: `${minVal}`,
            explanation: `Áp dụng bất đẳng thức |A| + |B| >= |A + B|: P = |x - ${a}| + |${b} - x| >= |x - ${a} + ${b} - x| = ${minVal}. Dấu "=" xảy ra khi ${a} <= x <= ${b}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'ADVANCED',
          });
        } else {
          // Tự luận Toán 7
          const root = randomInt(2, 9);
          const c = 2 * root;
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Tự luận] Tìm nghiệm của đa thức một biến P(x) = 2x - ${c} (ghi giá trị số của nghiệm x).`,
            options: [],
            correctOption: `${root}`,
            explanation: `Cho P(x) = 0 <=> 2x - ${c} = 0 <=> 2x = ${c} <=> x = ${root}. Vậy nghiệm của đa thức P(x) là x = ${root}.`,
            questionType: 'ESSAY',
            difficulty: 'HARD',
          });
        }
      } else if (grade === 8) {
        if (variantType === 0) {
          const a = randomInt(2, 7);
          const ans = `x² - ${2 * a}x + ${a * a}`;
          const opts = shuffleArray([
            ans,
            `x² + ${2 * a}x + ${a * a}`,
            `x² - ${a * a}`,
            `x² - ${a}x + ${a * a}`,
          ]);
          results.push({
            content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] Khai triển hằng đẳng thức bình phương của một hiệu (x - ${a})² ta được:`,
            options: opts,
            correctOption: ans,
            explanation: `Áp dụng hằng đẳng thức (A - B)² = A² - 2AB + B²: (x - ${a})² = x² - 2.x.${a} + ${a}² = ${ans}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'EASY',
          });
        } else if (variantType === 1) {
          const mn = randomInt(4, 15);
          const bc = mn * 2;
          const opts = shuffleArray([
            `${mn} cm`,
            `${bc * 2} cm`,
            `${bc} cm`,
            `${mn + 2} cm`,
          ]);
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Cho tam giác ABC có M, N lần lượt là trung điểm của AB và AC. Biết cạnh BC = ${bc} cm, độ dài đường trung bình MN bằng:`,
            options: opts,
            correctOption: `${mn} cm`,
            explanation: `Đường trung bình MN của tam giác ABC song song với BC và bằng nửa cạnh BC: MN = ${bc} / 2 = ${mn} (cm).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        } else if (variantType === 2) {
          const x1 = randomInt(1, 5);
          const x2 = x1 + randomInt(1, 4);
          const sum = x1 + x2;
          const prod = x1 * x2;
          const ans = `x = ${x1} hoặc x = ${x2}`;
          const opts = shuffleArray([
            ans,
            `x = -${x1} hoặc x = -${x2}`,
            `x = ${sum} hoặc x = ${prod}`,
            `x = 0 hoặc x = ${sum}`,
          ]);
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm] Tập nghiệm của phương trình x² - ${sum}x + ${prod} = 0 (giải bằng phương pháp tách hạng tử đưa về phương trình tích) là:`,
            options: opts,
            correctOption: ans,
            explanation: `Ta tách -${sum}x = -${x1}x - ${x2}x, phương trình trở thành (x - ${x1})(x - ${x2}) = 0 <=> x = ${x1} hoặc x = ${x2}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'HARD',
          });
        } else if (variantType === 3) {
          const h = randomInt(2, 6);
          const k = randomInt(3, 12);
          const b = -2 * h;
          const c = h * h + k;
          const opts = shuffleArray([`${k}`, `${c}`, `${h}`, `0`]);
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Trắc nghiệm] Giá trị nhỏ nhất của biểu thức bậc hai A = x² ${b}x + ${c} với mọi số thực x bằng:`,
            options: opts,
            correctOption: `${k}`,
            explanation: `Biến đổi về hằng đẳng thức: A = (x² - ${2 * h}x + ${h * h}) + ${k} = (x - ${h})² + ${k} >= ${k} với mọi x. Dấu "=" xảy ra khi x = ${h}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'ADVANCED',
          });
        } else {
          // Tự luận Toán 8
          const a = randomInt(2, 5);
          const root = randomInt(2, 8);
          const b = a * root;
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Tự luận] Giải phương trình bậc nhất một ẩn: ${a}x - ${b} = 0 (ghi giá trị nghiệm x).`,
            options: [],
            correctOption: `${root}`,
            explanation: `Ta có ${a}x - ${b} = 0 <=> ${a}x = ${b} <=> x = ${b} / ${a} = ${root}. Vậy nghiệm của phương trình là x = ${root}.`,
            questionType: 'ESSAY',
            difficulty: 'HARD',
          });
        }
      } else {
        // Toán 9
        if (variantType === 0) {
          const val = randomInt(2, 10);
          const b = 2 * val;
          const ans = `x >= ${val}`;
          const opts = shuffleArray([
            ans,
            `x > ${val}`,
            `x <= ${val}`,
            `x != ${val}`,
          ]);
          results.push({
            content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] Điều kiện xác định của biểu thức căn bậc hai √(2x - ${b}) là:`,
            options: opts,
            correctOption: ans,
            explanation: `Biểu thức √(2x - ${b}) xác định khi biểu thức dưới dấu căn không âm: 2x - ${b} >= 0 <=> x >= ${val}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'EASY',
          });
        } else if (variantType === 1) {
          const arc = randomInt(3, 8) * 20;
          const inscribed = arc / 2;
          const opts = shuffleArray([
            `${inscribed}°`,
            `${arc}°`,
            `${arc * 2}°`,
            `${180 - inscribed}°`,
          ]);
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Trong một đường tròn, góc nội tiếp chắn cung có số đo ${arc}° thì có số đo bằng:`,
            options: opts,
            correctOption: `${inscribed}°`,
            explanation: `Trong một đường tròn, số đo của góc nội tiếp bằng nửa số đo của cung bị chắn: ${arc}° / 2 = ${inscribed}°.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        } else if (variantType === 2) {
          const s = randomInt(4, 8);
          const p = randomInt(1, 5);
          const sumSq = s * s - 2 * p;
          const opts = shuffleArray([
            `${sumSq}`,
            `${s * s}`,
            `${s * s + 2 * p}`,
            `${s * s - p}`,
          ]);
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm] Gọi x1, x2 là hai nghiệm của phương trình x² - ${s}x + ${p} = 0. Không giải phương trình, theo hệ thức Viète giá trị của biểu thức A = x1² + x2² bằng:`,
            options: opts,
            correctOption: `${sumSq}`,
            explanation: `Theo định lí Viète: S = x1 + x2 = ${s} và P = x1.x2 = ${p}. Ta có A = x1² + x2² = S² - 2P = ${s}² - 2.${p} = ${sumSq}.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'HARD',
          });
        } else if (variantType === 3) {
          const ma = randomInt(2, 5);
          const k = randomInt(2, 4);
          const mb = ma * k * k;
          const mt = ma * k;
          const opts = shuffleArray([
            `${mt} cm`,
            `${ma + mb} cm`,
            `${mt * mt} cm`,
            `${mb - ma} cm`,
          ]);
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Trắc nghiệm] Từ điểm M nằm ngoài đường tròn (O), kẻ tiếp tuyến MT và cát tuyến MAB (A nằm giữa M và B). Biết MA = ${ma} cm và MB = ${mb} cm. Độ dài đoạn tiếp tuyến MT bằng:`,
            options: opts,
            correctOption: `${mt} cm`,
            explanation: `Áp dụng hệ thức phương tích ΔMTA ∽ ΔMBT (g.g): MT² = MA . MB = ${ma} . ${mb} = ${mt * mt} => MT = ${mt} (cm).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'ADVANCED',
          });
        } else {
          // Tự luận Toán 9
          const x1 = randomInt(2, 5);
          const x2 = x1 + randomInt(1, 4);
          const s = x1 + x2;
          const p = x1 * x2;
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Tự luận] Giải phương trình bậc hai x² - ${s}x + ${p} = 0 và tính tổng bình phương hai nghiệm x1² + x2² (ghi kết quả của x1² + x2²).`,
            options: [],
            correctOption: `${x1 * x1 + x2 * x2}`,
            explanation: `Theo định lí Viète: x1 + x2 = ${s}, x1.x2 = ${p} (hai nghiệm là x1 = ${x1}, x2 = ${x2}). Tổng bình phương hai nghiệm: x1² + x2² = ${s}² - 2.${p} = ${x1 * x1 + x2 * x2}.`,
            questionType: 'ESSAY',
            difficulty: 'ADVANCED',
          });
        }
      }
      continue;
    }

    // -----------------------------------------------------------------------
    // 2. MÔN KHOA HỌC TỰ NHIÊN: VẬT LÍ - HÓA HỌC - SINH HỌC (KHỐI 6, 7, 8, 9)
    // -----------------------------------------------------------------------
    if (
      subj.includes('khoa học tự nhiên') ||
      subj.includes('vật') ||
      subj.includes('hóa') ||
      subj.includes('sinh')
    ) {
      const subBranch = i % 4; // 0: Vật lí, 1: Hóa học, 2: Sinh học, 3: Tự luận KHTN
      if (subBranch === 0) {
        // Vật lí
        if (grade === 6) {
          const m = randomInt(2, 15);
          const p = m * 10;
          results.push({
            content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm - Vật lí 6] Một vật có khối lượng m = ${m} kg đặt trên mặt đất thì có trọng lượng P bằng bao nhiêu Newton?`,
            options: shuffleArray([
              `${p} N`,
              `${m} N`,
              `${p * 10} N`,
              `${m / 10} N`,
            ]),
            correctOption: `${p} N`,
            explanation: `Áp dụng công thức liên hệ giữa trọng lượng và khối lượng: P = 10 . m = 10 . ${m} = ${p} (N).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'EASY',
          });
        } else if (grade === 7) {
          const v = randomInt(40, 80);
          const t = randomInt(2, 5);
          const s = v * t;
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm - Vật lí 7] Một ô tô chuyển động trên quãng đường dài s = ${s} km trong thời gian t = ${t} giờ. Tốc độ trung bình của ô tô là:`,
            options: shuffleArray([
              `${v} km/h`,
              `${s * t} km/h`,
              `${v / 2} km/h`,
              `${s + t} km/h`,
            ]),
            correctOption: `${v} km/h`,
            explanation: `Áp dụng công thức tính tốc độ: v = s / t = ${s} / ${t} = ${v} (km/h).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        } else if (grade === 8) {
          const f = randomInt(2, 9) * 100;
          const s = 0.2;
          const p = f / s;
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm - Vật lí 8] Một áp lực F = ${f} N tác dụng vuông góc lên mặt bị ép có diện tích S = 0,2 m². Áp suất p do lực đó gây ra là:`,
            options: shuffleArray([
              `${p} Pa`,
              `${f * 0.2} Pa`,
              `${f} Pa`,
              `${p / 10} Pa`,
            ]),
            correctOption: `${p} Pa`,
            explanation: `Áp dụng công thức tính áp suất: p = F / S = ${f} / 0,2 = ${p} (Pa).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        } else {
          const r = randomInt(4, 12);
          const iAmp = randomInt(2, 5);
          const u = r * iAmp;
          const pMax = (u * u) / (4 * r);
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Trắc nghiệm - Vật lí 9] Cho mạch điện có hiệu điện thế U = ${u} V không đổi, điện trở R0 = ${r} Ω mắc nối tiếp với biến trở Rx. Khi điều chỉnh Rx = R0 = ${r} Ω thì công suất tiêu thụ cực đại P_max trên biến trở Rx bằng:`,
            options: shuffleArray([
              `${pMax} W`,
              `${pMax * 2} W`,
              `${u * iAmp} W`,
              `${r} W`,
            ]),
            correctOption: `${pMax} W`,
            explanation: `Theo chuyên đề cực trị công suất điện, khi Rx = R0 = ${r} Ω thì công suất trên Rx đạt cực đại: P_max = U² / (4.R0) = ${u}² / (4 . ${r}) = ${pMax} (W).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'ADVANCED',
          });
        }
      } else if (subBranch === 1) {
        // Hóa học
        if (grade <= 7) {
          const p = randomInt(6, 17);
          const n = p + randomInt(0, 2);
          const total = 2 * p + n;
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm - Hóa học ${grade}] Nguyên tử của một nguyên tố X có số proton là P = ${p} và số neutron là N = ${n}. Tổng số hạt cơ bản (proton, neutron, electron) trong nguyên tử X là:`,
            options: shuffleArray([
              `${total} hạt`,
              `${p + n} hạt`,
              `${2 * p} hạt`,
              `${total + p} hạt`,
            ]),
            correctOption: `${total} hạt`,
            explanation: `Vì nguyên tử trung hòa về điện nên số electron E = số proton P = ${p}. Tổng số hạt cơ bản S = P + E + N = ${p} + ${p} + ${n} = ${total} (hạt).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'HARD',
          });
        } else {
          const mCt = randomInt(1, 4) * 10;
          const mDd = 200;
          const cPercent = (mCt / mDd) * 100;
          results.push({
            content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm - Hóa học ${grade}] Hòa tan ${mCt} gam muối ăn vào ${mDd - mCt} gam nước thu được ${mDd} gam dung dịch. Nồng độ phần trăm (C%) của dung dịch thu được là:`,
            options: shuffleArray([
              `${cPercent}%`,
              `${cPercent * 2}%`,
              `${mCt}%`,
              `${((mCt / (mDd - mCt)) * 100).toFixed(1)}%`,
            ]),
            correctOption: `${cPercent}%`,
            explanation: `Khối lượng dung dịch m_dd = ${mCt} + ${mDd - mCt} = ${mDd} (g). Nồng độ phần trăm: C% = (m_ct / m_dd) . 100% = (${mCt} / ${mDd}) . 100% = ${cPercent}%.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'MEDIUM',
          });
        }
      } else if (subBranch === 2) {
        // Sinh học
        const k = randomInt(3, 6);
        const aCells = randomInt(1, 3);
        const totalCells = aCells * Math.pow(2, k);
        results.push({
          content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm - Sinh học ${grade}] Từ ${aCells} tế bào ban đầu cùng tiến hành nguyên phân (phân chia) liên tiếp ${k} lần. Tổng số tế bào con được tạo thành là:`,
          options: shuffleArray([
            `${totalCells} tế bào`,
            `${aCells * k * 2} tế bào`,
            `${Math.pow(2, k)} tế bào`,
            `${totalCells / 2} tế bào`,
          ]),
          correctOption: `${totalCells} tế bào`,
          explanation: `Áp dụng công thức phân chia tế bào: N = a . 2^k = ${aCells} . 2^${k} = ${totalCells} (tế bào con).`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: 'HARD',
        });
      } else {
        // Tự luận KHTN
        if (grade === 9) {
          const aNu = randomInt(3, 6) * 100;
          const gNu = randomInt(4, 8) * 100;
          const hBonds = 2 * aNu + 3 * gNu;
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Tự luận - Sinh học 9] Một phân tử DNA mạch kép có số nucleotide loại Adenine là A = ${aNu} và loại Guanine là G = ${gNu}. Hãy tính tổng số liên kết Hydrogen (H) của phân tử DNA đó (ghi kết quả bằng số).`,
            options: [],
            correctOption: `${hBonds}`,
            explanation: `Theo nguyên tắc bổ sung, A liên kết với T bằng 2 liên kết Hydrogen, G liên kết với C bằng 3 liên kết Hydrogen. Tổng số liên kết Hydrogen: H = 2A + 3G = 2 × ${aNu} + 3 × ${gNu} = ${hBonds} (liên kết).`,
            questionType: 'ESSAY',
            difficulty: 'ADVANCED',
          });
        } else {
          const sDist = randomInt(6, 15) * 10;
          const tTime = 2;
          const vSpeed = sDist / tTime;
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Tự luận - Vật lí ${grade}] Một vật chuyển động đều đi được quãng đường s = ${sDist} km trong thời gian t = ${tTime} giờ. Tính tốc độ v của vật theo đơn vị km/h (ghi kết quả số).`,
            options: [],
            correctOption: `${vSpeed}`,
            explanation: `Áp dụng công thức tính tốc độ: v = s / t = ${sDist} / ${tTime} = ${vSpeed} (km/h).`,
            questionType: 'ESSAY',
            difficulty: 'HARD',
          });
        }
      }
      continue;
    }

    // -----------------------------------------------------------------------
    // 3. MÔN LỊCH SỬ VÀ ĐỊA LÍ (KHỐI 6, 7, 8, 9)
    // -----------------------------------------------------------------------
    if (subj.includes('lịch sử') || subj.includes('địa')) {
      const mod = i % 3;
      if (mod === 0) {
        const h = randomInt(10, 25) * 100;
        const t0 = randomInt(25, 30);
        const drop = (h / 100) * 0.6;
        const tHigh = Number((t0 - drop).toFixed(1));
        results.push({
          content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm - Địa lí ${grade}] Ở chân núi (độ cao 0 m) có nhiệt độ không khí là ${t0}°C. Biết trong tầng đối lưu cứ lên cao 100 m thì nhiệt độ giảm 0,6°C. Nhiệt độ tại độ cao ${h} m trên sườn núi đó là:`,
          options: shuffleArray([
            `${tHigh}°C`,
            `${(t0 + drop).toFixed(1)}°C`,
            `${(t0 - drop / 2).toFixed(1)}°C`,
            `${t0}°C`,
          ]),
          correctOption: `${tHigh}°C`,
          explanation: `Khi lên cao ${h} m (= ${h / 100} lần 100 m), nhiệt độ giảm Δt = ${h / 100} × 0,6 = ${drop.toFixed(1)}°C. Vậy nhiệt độ ở độ cao ${h} m là ${t0} - ${drop.toFixed(1)} = ${tHigh}°C.`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: 'HARD',
        });
      } else if (mod === 1) {
        const londonHour = randomInt(6, 15);
        const hanoiHour = londonHour + 7;
        results.push({
          content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm - Địa lí ${grade}] Khi tại thủ đô Luân Đôn (múi giờ GMT+0) đang là ${londonHour} giờ ngày 15/11 thì cùng lúc đó tại thủ đô Hà Nội (múi giờ GMT+7) là mấy giờ?`,
          options: shuffleArray([
            `${hanoiHour} giờ cùng ngày`,
            `${londonHour - 5} giờ cùng ngày`,
            `${londonHour} giờ cùng ngày`,
            `${hanoiHour - 2} giờ cùng ngày`,
          ]),
          correctOption: `${hanoiHour} giờ cùng ngày`,
          explanation: `Hà Nội ở múi giờ số 7 (phía Đông của Luân Đôn múi giờ 0) nên giờ Hà Nội nhanh hơn 7 tiếng: T_Hà_Nội = ${londonHour} + 7 = ${hanoiHour} giờ cùng ngày.`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: 'MEDIUM',
        });
      } else {
        // Tự luận Lịch sử & Địa lí
        const pop = randomInt(12, 30) * 100000;
        const area = 1000;
        const density = pop / area;
        results.push({
          content: `[Mức 4: Vận dụng cao - Khó] [Tự luận - Địa lí ${grade}] Một tỉnh có số dân là ${pop.toLocaleString('vi-VN')} người và diện tích tự nhiên là ${area} km². Hãy tính mật độ dân số của tỉnh đó theo đơn vị người/km² (ghi kết quả bằng số).`,
          options: [],
          correctOption: `${density}`,
          explanation: `Áp dụng công thức tính mật độ dân số: Mật độ dân số = Số dân / Diện tích = ${pop} / ${area} = ${density} (người/km²).`,
          questionType: 'ESSAY',
          difficulty: 'ADVANCED',
        });
      }
      continue;
    }

    // -----------------------------------------------------------------------
    // 4. MÔN TIN HỌC & CÔNG NGHỆ (KHỐI 6, 7, 8, 9)
    // -----------------------------------------------------------------------
    if (subj.includes('tin học') || subj.includes('công nghệ')) {
      if (subj.includes('tin học')) {
        if (i % 3 !== 2) {
          const k = randomInt(4, 10);
          const n = Math.pow(2, k);
          const steps = k + 1;
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm - Tin học ${grade}] Với danh sách gồm N = ${n} phần tử đã được sắp xếp theo thứ tự tăng dần, thuật toán Tìm kiếm nhị phân cần tối đa bao nhiêu bước chia đôi so sánh?`,
            options: shuffleArray([
              `${steps} bước`,
              `${n} bước`,
              `${n / 2} bước`,
              `${k * 2} bước`,
            ]),
            correctOption: `${steps} bước`,
            explanation: `Vì ${n} = 2^${k}, mỗi bước tìm kiếm nhị phân chia đôi vùng tìm kiếm nên số lần so sánh tối đa là log2(${n}) + 1 = ${k} + 1 = ${steps} bước.`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'HARD',
          });
        } else {
          const dec = randomInt(8, 31);
          const bin = dec.toString(2);
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Tự luận - Tin học ${grade}] Hãy chuyển đổi số tự nhiên ${dec} từ hệ thập phân (cơ số 10) sang biểu diễn dãy bit trong hệ nhị phân (cơ số 2).`,
            options: [],
            correctOption: bin,
            explanation: `Chia liên tiếp ${dec} cho 2 và lấy phần dư viết theo chiều ngược lại, ta được kết quả biểu diễn nhị phân của ${dec} là ${bin}.`,
            questionType: 'ESSAY',
            difficulty: 'ADVANCED',
          });
        }
      } else {
        // Công nghệ
        if (i % 3 !== 2) {
          const z1 = randomInt(3, 6) * 12;
          const z2 = 12;
          const n1 = randomInt(4, 10) * 10;
          const n2 = (n1 * z1) / z2;
          results.push({
            content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm - Công nghệ ${grade}] Bộ truyền động ăn khớp có bánh dẫn Z1 = ${z1} răng quay với tốc độ n1 = ${n1} vòng/phút và bánh bị dẫn có Z2 = ${z2} răng. Tốc độ quay n2 của bánh bị dẫn là:`,
            options: shuffleArray([
              `${n2} vòng/phút`,
              `${n1} vòng/phút`,
              `${n1 / 2} vòng/phút`,
              `${z1 + z2} vòng/phút`,
            ]),
            correctOption: `${n2} vòng/phút`,
            explanation: `Áp dụng công thức truyền chuyển động ăn khớp: n1 . Z1 = n2 . Z2 => n2 = (${n1} × ${z1}) / ${z2} = ${n2} (vòng/phút).`,
            questionType: 'MULTIPLE_CHOICE',
            difficulty: 'HARD',
          });
        } else {
          const pWatt = 1000;
          const hours = randomInt(2, 5);
          const days = 30;
          const kwh = (pWatt / 1000) * hours * days;
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Tự luận - Công nghệ ${grade}] Một thiết bị điện gia đình có công suất định mức P = ${pWatt} W hoạt động trung bình ${hours} giờ mỗi ngày. Tính điện năng tiêu thụ A (số điện kWh) của thiết bị đó trong ${days} ngày (ghi kết quả bằng số).`,
            options: [],
            correctOption: `${kwh}`,
            explanation: `Công thức: A = P × t (trong đó P đổi sang kW, t tính theo giờ). Bước 1: Đổi công suất P = ${pWatt} W = ${pWatt / 1000} kW. Bước 2: Tính tổng thời gian hoạt động t = ${hours} × ${days} = ${hours * days} giờ. Bước 3: Tính điện năng tiêu thụ A = ${pWatt / 1000} × ${hours * days} = ${kwh} (kWh). Lưu ý: Phải đổi W sang kW (chia 1000) trước khi nhân để ra đơn vị kWh.`,
            questionType: 'ESSAY',
            difficulty: 'ADVANCED',
          });
        }
      }
      continue;
    }

    // -----------------------------------------------------------------------
    // 5. MÔN TIẾNG ANH (KHỐI 6, 7, 8, 9 — CÔNG THỨC NGỮ PHÁP RÕ RÀNG)
    // -----------------------------------------------------------------------
    if (subj.includes('tiếng anh') || subj.includes('english')) {
      const enMod = i % 5;
      if (enMod === 0) {
        const subjectsPool = [
          {
            sub: 'Nam',
            verbBase: 'go',
            verbS: 'goes',
            verbIng: 'is going',
            verbPast: 'went',
            obj: 'to school by bike every morning',
          },
          {
            sub: 'Lan',
            verbBase: 'study',
            verbS: 'studies',
            verbIng: 'is studying',
            verbPast: 'studied',
            obj: 'English every evening',
          },
          {
            sub: 'My father',
            verbBase: 'watch',
            verbS: 'watches',
            verbIng: 'is watching',
            verbPast: 'watched',
            obj: 'the news every night',
          },
        ];
        const pick = subjectsPool[i % subjectsPool.length];
        results.push({
          content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm - Tiếng Anh ${grade}] Choose the correct answer (Present Simple): "${pick.sub} usually ______ ${pick.obj}."`,
          options: shuffleArray([
            pick.verbS,
            pick.verbBase,
            pick.verbIng,
            pick.verbPast,
          ]),
          correctOption: pick.verbS,
          explanation: `Cấu trúc: S + V(s/es) với chủ ngữ số ít (He/She/It/Danh từ số ít) ở thì Hiện tại đơn (Present Simple). Bước 1: Nhận diện dấu hiệu "usually" và "every..." chỉ thói quen lặp lại → dùng thì Hiện tại đơn. Bước 2: Chủ ngữ "${pick.sub}" là ngôi thứ 3 số ít nên động từ "${pick.verbBase}" phải thêm -s/-es thành "${pick.verbS}". Lưu ý: Chỉ dùng dạng nguyên thể "${pick.verbBase}" với I/You/We/They.`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: 'EASY',
        });
      } else if (enMod === 1) {
        const pastPool = [
          {
            sub: 'We',
            verb: 'visit',
            past: 'visited',
            cont: 'are visiting',
            fut: 'will visit',
            tail: 'Ha Long Bay last summer',
          },
          {
            sub: 'She',
            verb: 'buy',
            past: 'bought',
            cont: 'is buying',
            fut: 'will buy',
            tail: 'a new dictionary yesterday',
          },
          {
            sub: 'They',
            verb: 'play',
            past: 'played',
            cont: 'are playing',
            fut: 'will play',
            tail: 'badminton two days ago',
          },
        ];
        const pick = pastPool[i % pastPool.length];
        results.push({
          content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm - Tiếng Anh ${grade}] Choose the correct verb form (Past Simple): "${pick.sub} ______ ${pick.tail}."`,
          options: shuffleArray([pick.past, pick.verb, pick.cont, pick.fut]),
          correctOption: pick.past,
          explanation: `Cấu trúc: S + V₂/ed (Thì Quá khứ đơn - Past Simple). Bước 1: Dấu hiệu thời gian quá khứ ("last summer / yesterday / ... ago") cho biết hành động đã kết thúc trong quá khứ. Bước 2: Chia động từ "${pick.verb}" sang dạng V₂/ed là "${pick.past}". Lưu ý: Ghi nhớ bảng động từ bất quy tắc (ví dụ buy → bought) để tránh thêm -ed sai.`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: 'MEDIUM',
        });
      } else if (enMod === 2) {
        const compPool = [
          {
            s1: 'Life in the countryside',
            s2: 'life in the city',
            adj: 'peaceful',
            ans: 'more peaceful than',
            w1: 'peacefuler than',
            w2: 'most peaceful than',
            w3: 'as peaceful than',
          },
          {
            s1: 'This river',
            s2: 'that river',
            adj: 'long',
            ans: 'longer than',
            w1: 'more long than',
            w2: 'longest than',
            w3: 'the longer',
          },
        ];
        const pick = compPool[i % compPool.length];
        results.push({
          content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm - Tiếng Anh ${grade}] Choose the correct comparative form: "${pick.s1} is ______ ${pick.s2}." (${pick.adj})`,
          options: shuffleArray([pick.ans, pick.w1, pick.w2, pick.w3]),
          correctOption: pick.ans,
          explanation: `Cấu trúc: So sánh hơn: Tính từ ngắn: S₁ + be + adj-er + than + S₂ | Tính từ dài (≥ 2 âm tiết): S₁ + be + more + adj + than + S₂. Bước 1: Xác định tính từ "${pick.adj}" là tính từ ${pick.adj === 'long' ? 'ngắn (1 âm tiết)' : 'dài (2 âm tiết trở lên)'}. Bước 2: Áp dụng đúng công thức so sánh hơn → "${pick.ans}". Lưu ý: Không bao giờ dùng đồng thời cả "more" và đuôi "-er".`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: 'MEDIUM',
        });
      } else if (enMod === 3) {
        const condPool = [
          {
            clause: 'If we plant more trees',
            sub: 'the air',
            ans: 'will be',
            w1: 'was',
            w2: 'is being',
            w3: 'would be',
            tail: 'fresher and cleaner',
          },
          {
            clause: 'If she studies hard',
            sub: 'she',
            ans: 'will pass',
            w1: 'passed',
            w2: 'passes',
            w3: 'would pass',
            tail: 'the final exam easily',
          },
        ];
        const pick = condPool[i % condPool.length];
        results.push({
          content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm - Tiếng Anh ${grade}] Complete the First Conditional sentence: "${pick.clause}, ${pick.sub} ______ ${pick.tail}."`,
          options: shuffleArray([pick.ans, pick.w1, pick.w2, pick.w3]),
          correctOption: pick.ans,
          explanation: `Cấu trúc: Câu điều kiện loại 1 (First Conditional): If + S + V(Hiện tại đơn), S + will/can/may + V₀. Bước 1: Mệnh đề If ("${pick.clause}") đang chia ở thì Hiện tại đơn → đây là câu điều kiện loại 1 diễn tả khả năng có thật ở tương lai. Bước 2: Mệnh đề chính bắt buộc dùng "will + V₀" nên đáp án đúng là "${pick.ans}". Lưu ý: Không dùng "would" (thuộc điều kiện loại 2) khi mệnh đề If ở hiện tại đơn.`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: 'HARD',
        });
      } else {
        const passive = grade >= 8;
        if (passive) {
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Tự luận - Tiếng Anh ${grade}] Viết lại câu sau sang thể Bị động (Passive Voice): "Students clean the classroom every day."`,
            options: [],
            correctOption: 'The classroom is cleaned by students every day.',
            explanation: `Cấu trúc: Câu bị động thì Hiện tại đơn: S(mới) + am/is/are + V₃/ed (+ by O). Bước 1: Đưa tân ngữ "The classroom" lên làm chủ ngữ mới (số ít → dùng "is"). Bước 2: Chuyển động từ "clean" sang phân từ II (V₃/ed) là "cleaned". Bước 3: Ghép tác nhân "by students" và trạng từ thời gian "every day" ở cuối → "The classroom is cleaned by students every day." Lưu ý: Trạng từ thời gian luôn đặt sau "by + O".`,
            questionType: 'ESSAY',
            difficulty: 'ADVANCED',
          });
        } else {
          results.push({
            content: `[Mức 4: Vận dụng cao - Khó] [Tự luận - Tiếng Anh ${grade}] Chia động từ trong ngoặc ở thì Hiện tại tiếp diễn (Present Continuous): "Look! The children (play) ______ in the school yard right now." (chỉ ghi cụm động từ đã chia)`,
            options: [],
            correctOption: 'are playing',
            explanation: `Cấu trúc: Thì Hiện tại tiếp diễn (Present Continuous): S + am/is/are + V-ing. Bước 1: Dấu hiệu "Look!" và "right now" cho biết hành động đang diễn ra ngay lúc nói. Bước 2: Chủ ngữ "The children" là danh từ số nhiều → dùng trợ động từ "are" + "playing" → "are playing". Lưu ý: "children" là dạng số nhiều bất quy tắc của "child", không dùng "is".`,
            questionType: 'ESSAY',
            difficulty: 'ADVANCED',
          });
        }
      }
      continue;
    }
  }

  return results;
}

/**
 * Xây dựng đề thi 30 - 50 câu (Trắc nghiệm + Tự luận, 4 mức độ từ Dễ -> Khó)
 * đảm bảo mỗi lần tạo đề là một đề khác nhau từ kho học liệu và bộ sinh tham số động.
 */
export function buildRandomizedFullExamQuestions(params: {
  subjectName: string;
  grade: number;
  numQuestions: number;
  seedQuestions: {
    content: string;
    options: string[];
    correctOption: string;
    explanation: string;
  }[];
  priorityAiQuestions?: {
    content: string;
    options: string[];
    correctOption: string;
    explanation: string;
  }[];
  lessons: { title: string; content: string | null }[];
  unselectedLessons?: { title: string; content: string | null }[];
  strictScope?: boolean;
  topic?: string;
}): GeneratedQuizQuestionItem[] {
  const {
    subjectName,
    grade,
    numQuestions,
    seedQuestions,
    priorityAiQuestions = [],
    lessons,
    unselectedLessons = [],
    strictScope = false,
    topic,
  } = params;
  const totalTarget = Math.min(Math.max(numQuestions || 35, 1), 60);
  const matchesScope = strictScope
    ? buildScopeMatcher(lessons, unselectedLessons, topic)
    : () => true;

  const easyPool: GeneratedQuizQuestionItem[] = [];
  const mediumPool: GeneratedQuizQuestionItem[] = [];
  const hardPool: GeneratedQuizQuestionItem[] = [];
  const advancedEssayPool: GeneratedQuizQuestionItem[] = [];

  const pushQuestionToDifficultyPool = (
    sq: {
      content: string;
      options: string[];
      correctOption: string;
      explanation: string;
    },
    idx: number,
    prioritize = false,
  ) => {
    const isEssay =
      !Array.isArray(sq.options) ||
      sq.options.length < 2 ||
      sq.content.includes('[Tự luận');

    if (isEssay) {
      const hasPrefix = sq.content.startsWith('[');
      const item: GeneratedQuizQuestionItem = {
        content: hasPrefix
          ? sq.content
          : `[Mức 4: Vận dụng cao - Khó] [Tự luận] ${sq.content}`,
        options: [],
        correctOption: sq.correctOption,
        explanation: sq.explanation,
        questionType: 'ESSAY',
        difficulty: 'ADVANCED',
      };
      if (prioritize) advancedEssayPool.unshift(item);
      else advancedEssayPool.push(item);
      return;
    }

    const isAdv =
      sq.content.includes('Mức 3') ||
      sq.content.includes('Mức 4') ||
      sq.content.includes('Vận dụng') ||
      sq.content.includes('Nâng cao') ||
      sq.content.includes('Chuyên') ||
      sq.content.includes('Advanced');
    const isMediumTag =
      sq.content.includes('Mức 2') || sq.content.includes('Thông hiểu');
    const isEasyTag =
      sq.content.includes('Mức 1') || sq.content.includes('Nhận biết');

    const cleanText = sq.content
      .replace(/^\[[^\]]+\]\s*/g, '')
      .replace(/^\[[^\]]+\]\s*/g, '');
    const shuffledOpts = shuffleArray(sq.options);

    let item: GeneratedQuizQuestionItem;
    let targetPool: GeneratedQuizQuestionItem[];
    if (isAdv) {
      item = {
        content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm] ${cleanText}`,
        options: shuffledOpts,
        correctOption: sq.correctOption,
        explanation: sq.explanation,
        questionType: 'MULTIPLE_CHOICE',
        difficulty: 'HARD',
      };
      targetPool = hardPool;
    } else if (isMediumTag || (!isEasyTag && idx % 2 === 1)) {
      item = {
        content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] ${cleanText}`,
        options: shuffledOpts,
        correctOption: sq.correctOption,
        explanation: sq.explanation,
        questionType: 'MULTIPLE_CHOICE',
        difficulty: 'MEDIUM',
      };
      targetPool = mediumPool;
    } else {
      item = {
        content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] ${cleanText}`,
        options: shuffledOpts,
        correctOption: sq.correctOption,
        explanation: sq.explanation,
        questionType: 'MULTIPLE_CHOICE',
        difficulty: 'EASY',
      };
      targetPool = easyPool;
    }

    if (prioritize) targetPool.unshift(item);
    else targetPool.push(item);
  };

  // 1a. Đưa các câu hỏi AI vừa sinh riêng cho các chương đã chọn vào ưu tiên cao nhất
  priorityAiQuestions.forEach((sq, idx) =>
    pushQuestionToDifficultyPool(sq, idx, true),
  );

  // 1b. Chuyển đổi các câu hỏi gốc của môn học (đã lọc theo chương khi strictScope = true)
  const scopedSeeds = strictScope
    ? seedQuestions.filter((sq) =>
        matchesScope(`${sq.content} ${sq.explanation || ''}`),
      )
    : seedQuestions;

  shuffleArray(scopedSeeds).forEach((sq, idx) =>
    pushQuestionToDifficultyPool(sq, idx, false),
  );

  // 2. Khai thác từng mệnh đề kiến thức trong các bài giảng (Lessons) ĐÃ CHỌN của môn học
  const allStatements: {
    lessonTitle: string;
    statement: string;
    isAdv: boolean;
  }[] = [];
  lessons.forEach((l) => {
    const isAdv = l.title.includes('Nâng cao') || l.title.includes('Chuyên đề');
    const rawLines = (l.content || '')
      .split('\n')
      .map((s) =>
        s
          .trim()
          .replace(/^[-+•]|\d+\.\s*/g, '')
          .trim(),
      )
      .filter((s) => s.length >= 20);

    // Split multi-clause sentences (separated by "; ") into granular facts when scoped so 1 chapter yields rich questions
    const granularFacts: string[] = [];
    for (const line of rawLines) {
      granularFacts.push(line);
      if (strictScope && line.includes('; ')) {
        const subParts = line
          .split(/;\s+/)
          .map((p) => p.trim())
          .filter((p) => p.length >= 28 && p.length < line.length - 10);
        granularFacts.push(...subParts);
      }
    }

    const seen = new Set<string>();
    granularFacts.forEach((st) => {
      if (!seen.has(st)) {
        seen.add(st);
        allStatements.push({ lessonTitle: l.title, statement: st, isAdv });
      }
    });
  });

  const distractorPool = [
    'Chỉ áp dụng cho các trường hợp ngoại lệ ngoài chương trình học phổ thông.',
    'Các yếu tố trong quy tắc này hoàn toàn độc lập và ngược chiều với định nghĩa sách giáo khoa.',
    'Không cần xét đến điều kiện xác định hay ngữ cảnh áp dụng của kiến thức.',
    'Kết quả luôn bằng không trong mọi điều kiện biến đổi thông thường.',
    'Chỉ đúng khi bỏ qua toàn bộ các quy tắc cơ bản đã học trong bài.',
    'Thay đổi ngẫu nhiên không tuân theo quy luật hay công thức của chương trình.',
  ];

  shuffleArray(allStatements).forEach((item, idx) => {
    const shortCorrect =
      item.statement.length > 180
        ? item.statement.substring(0, 177) + '...'
        : item.statement;

    // Lấy câu nhiễu làm phương án sai
    const otherDistractors = shuffleArray(distractorPool).slice(0, 3);
    const options = shuffleArray([shortCorrect, ...otherDistractors]);

    if (idx % 5 === 0) {
      // Tạo câu hỏi TỰ LUẬN từ bài học
      advancedEssayPool.push({
        content: `[Mức 4: Vận dụng cao - Khó] [Tự luận] Dựa vào kiến thức "${item.lessonTitle}" (${subjectName} ${grade}), em hãy trình bày quy tắc/nội dung cốt lõi và giải thích ngắn gọn về vấn đề sau: "${shortCorrect.split(':')[0] || item.lessonTitle}".`,
        options: [],
        correctOption: shortCorrect,
        explanation: `Theo nội dung chuẩn trong "${item.lessonTitle}": ${item.statement}`,
        questionType: 'ESSAY',
        difficulty: 'ADVANCED',
      });
    } else if (item.isAdv) {
      hardPool.push({
        content: `[Mức 3: Vận dụng - Khá] [Trắc nghiệm] Khi vận dụng chuyên đề "${item.lessonTitle}" (${subjectName} lớp ${grade}), khẳng định nào sau đây là ĐÚNG và chính xác nhất?`,
        options,
        correctOption: shortCorrect,
        explanation: `Theo tài liệu chuyên đề "${item.lessonTitle}": ${item.statement}`,
        questionType: 'MULTIPLE_CHOICE',
        difficulty: 'HARD',
      });
    } else if (idx % 2 === 0) {
      easyPool.push({
        content: `[Mức 1: Nhận biết - Dễ] [Trắc nghiệm] Theo nội dung bài học "${item.lessonTitle}" (${subjectName} lớp ${grade}), phát biểu nào sau đây là ĐÚNG?`,
        options,
        correctOption: shortCorrect,
        explanation: `Kiến thức trọng tâm bài "${item.lessonTitle}": ${item.statement}`,
        questionType: 'MULTIPLE_CHOICE',
        difficulty: 'EASY',
      });
    } else {
      mediumPool.push({
        content: `[Mức 2: Thông hiểu - Trung bình] [Trắc nghiệm] Trong chương trình ${subjectName} lớp ${grade} ("${item.lessonTitle}"), nhận định nào dưới đây phản ánh đúng bản chất bài học?`,
        options,
        correctOption: shortCorrect,
        explanation: `Giải thích theo "${item.lessonTitle}": ${item.statement}`,
        questionType: 'MULTIPLE_CHOICE',
        difficulty: 'MEDIUM',
      });
    }
  });

  // 3. Bổ sung bộ câu hỏi biến thiên số liệu động (Parametric Questions) — KHI CHỌN CHƯƠNG, CHỈ GIỮ CÂU THUỘC CHƯƠNG ĐÃ CHỌN!
  const rawParametricItems = buildParametricSubjectQuestions(
    subjectName,
    grade,
    totalTarget,
  );
  const parametricItems = strictScope
    ? rawParametricItems.filter((pItem) =>
        matchesScope(`${pItem.content} ${pItem.explanation}`),
      )
    : rawParametricItems;

  parametricItems.forEach((pItem) => {
    if (pItem.questionType === 'ESSAY') {
      advancedEssayPool.push(pItem);
    } else if (pItem.difficulty === 'EASY') {
      easyPool.push(pItem);
    } else if (pItem.difficulty === 'MEDIUM') {
      mediumPool.push(pItem);
    } else {
      hardPool.push(pItem);
    }
  });

  // Loại bỏ câu hỏi trùng nội dung giữa các nguồn trước khi đếm bù
  const seenContent = new Set<string>();
  const dedupePool = (pool: GeneratedQuizQuestionItem[]) => {
    const out: GeneratedQuizQuestionItem[] = [];
    for (const q of pool) {
      const key = q.content.trim().toLowerCase();
      if (!seenContent.has(key)) {
        seenContent.add(key);
        out.push(q);
      }
    }
    return out;
  };
  const dedupEasy = dedupePool(easyPool);
  const dedupMedium = dedupePool(mediumPool);
  const dedupHard = dedupePool(hardPool);
  const dedupEssay = dedupePool(advancedEssayPool);
  easyPool.length = 0;
  easyPool.push(...dedupEasy);
  mediumPool.length = 0;
  mediumPool.push(...dedupMedium);
  hardPool.length = 0;
  hardPool.push(...dedupHard);
  advancedEssayPool.length = 0;
  advancedEssayPool.push(...dedupEssay);

  // Bổ sung câu hỏi tình huống & tự luận TỪ ĐÚNG CÁC CHƯƠNG ĐÃ CHỌN nếu chưa đủ số lượng mục tiêu
  let extraCounter = 1;
  while (
    easyPool.length +
      mediumPool.length +
      hardPool.length +
      advancedEssayPool.length <
    totalTarget + 10
  ) {
    const refLesson = lessons[extraCounter % Math.max(lessons.length, 1)] || {
      title: topic?.trim() || `Chuyên đề ${subjectName} ${grade}`,
      content: `Nắm vững lý thuyết và vận dụng giải bài tập ${subjectName} lớp ${grade}.`,
    };
    const lines = (refLesson.content || '')
      .split(/\n|;\s+/)
      .map((s) => s.replace(/^[-+•]|\d+\.\s*/g, '').trim())
      .filter((s) => s.length >= 18);
    const fact =
      lines[extraCounter % Math.max(lines.length, 1)] ||
      `Kiến thức trọng tâm ${refLesson.title}`;
    const cleanFact = fact.replace(/^\d+\.\s*/, '').trim();

    if (extraCounter % 5 === 0) {
      const content = `[Mức 4: Vận dụng cao - Khó] [Tự luận - TĐ #${extraCounter}] Dựa vào "${refLesson.title}" (Môn ${subjectName} lớp ${grade}), em hãy phân tích ngắn gọn ý nghĩa hoặc cách vận dụng nội dung: "${cleanFact.substring(0, 120)}..."`;
      if (!seenContent.has(content.trim().toLowerCase())) {
        seenContent.add(content.trim().toLowerCase());
        advancedEssayPool.push({
          content,
          options: [],
          correctOption: cleanFact,
          explanation: `Lời giải chuẩn theo "${refLesson.title}": ${cleanFact}`,
          questionType: 'ESSAY',
          difficulty: 'ADVANCED',
        });
      }
    } else {
      const dOpts = shuffleArray(distractorPool).slice(0, 3);
      const qOpts = shuffleArray([cleanFact, ...dOpts]);
      const diffLevel =
        extraCounter % 3 === 0
          ? 'HARD'
          : extraCounter % 2 === 0
            ? 'MEDIUM'
            : 'EASY';
      const label =
        diffLevel === 'EASY'
          ? '[Mức 1: Nhận biết - Dễ]'
          : diffLevel === 'MEDIUM'
            ? '[Mức 2: Thông hiểu - Trung bình]'
            : '[Mức 3: Vận dụng - Khá]';

      const targetArr =
        diffLevel === 'EASY'
          ? easyPool
          : diffLevel === 'MEDIUM'
            ? mediumPool
            : hardPool;
      const content = `${label} [Trắc nghiệm - Ý #${extraCounter}] Trong "${refLesson.title}" (${subjectName} ${grade}), nội dung nào sau đây là chuẩn xác nhất?`;
      if (!seenContent.has(content.trim().toLowerCase())) {
        seenContent.add(content.trim().toLowerCase());
        targetArr.push({
          content,
          options: qOpts,
          correctOption: cleanFact,
          explanation: `Theo tài liệu "${refLesson.title}": ${cleanFact}`,
          questionType: 'MULTIPLE_CHOICE',
          difficulty: diffLevel,
        });
      }
    }
    extraCounter++;
  }

  // 4. Phân bổ số lượng câu hỏi theo đúng ma trận đề từ Dễ đến Khó (80% Trắc nghiệm + 20% Tự luận)
  // Giữ các câu AI mới sinh ở đầu pool (ưu tiên được chọn trước các câu template dự phòng)
  const essayCount =
    totalTarget >= 10 ? Math.max(2, Math.round(totalTarget * 0.2)) : 1;
  const mcCount = totalTarget - essayCount;

  const easyCount = Math.round(mcCount * 0.4);
  const mediumCount = Math.round(mcCount * 0.35);
  const hardCount = Math.max(0, mcCount - easyCount - mediumCount);

  const pickWithPriority = (
    pool: GeneratedQuizQuestionItem[],
    count: number,
  ) => {
    if (priorityAiQuestions.length === 0) {
      return shuffleArray(pool).slice(0, count);
    }
    // Preserve leading AI questions, shuffle the remainder
    const aiLeadCount = Math.min(pool.length, Math.ceil(count * 0.7));
    const head = pool.slice(0, aiLeadCount);
    const tail = shuffleArray(pool.slice(aiLeadCount));
    return [...head, ...tail].slice(0, count);
  };

  const selectedEasy = pickWithPriority(easyPool, easyCount);
  const selectedMedium = pickWithPriority(mediumPool, mediumCount);
  const selectedHard = pickWithPriority(hardPool, hardCount);
  const selectedEssay = pickWithPriority(advancedEssayPool, essayCount);

  // Sắp xếp đề thi tăng dần độ khó: Nhận biết (Dễ) -> Thông hiểu (TB) -> Vận dụng (Khá) -> Tự luận / Vận dụng cao (Khó)
  const combined = [
    ...selectedEasy,
    ...selectedMedium,
    ...selectedHard,
    ...selectedEssay,
  ];

  // Bù thêm nếu thiếu do làm tròn
  const fallbackAll = shuffleArray([
    ...easyPool,
    ...mediumPool,
    ...hardPool,
    ...advancedEssayPool,
  ]);
  for (const item of fallbackAll) {
    if (combined.length >= totalTarget) break;
    if (!combined.includes(item)) {
      combined.push(item);
    }
  }

  return combined.slice(0, totalTarget);
}

export interface StructuredCorrectionFeedback {
  isCorrect: boolean;
  questionType: 'MULTIPLE_CHOICE' | 'ESSAY';
  errorAnalysis: string | null;
  correction: string | null;
  formulas: string[];
  correctionSteps: string[];
  rememberTip: string | null;
}

const FORMULA_CATALOG: Array<{
  pattern: RegExp;
  formula: string;
  tip?: string;
}> = [
  // --- TOÁN HỌC ---
  {
    pattern: /nhân hai lũy thừa cùng cơ số|a\^m\s*\.\s*a\^n/i,
    formula: 'aᵐ · aⁿ = aᵐ⁺ⁿ (giữ nguyên cơ số, cộng hai số mũ)',
    tip: 'Nhân hai lũy thừa cùng cơ số thì CỘNG số mũ (không nhân số mũ, không cộng cơ số).',
  },
  {
    pattern: /chia hai lũy thừa cùng cơ số|a\^m\s*:\s*a\^n/i,
    formula: 'aᵐ : aⁿ = aᵐ⁻ⁿ (a ≠ 0, m ≥ n)  |  Quy ước: a⁰ = 1',
    tip: 'Chia hai lũy thừa cùng cơ số thì TRỪ số mũ; mọi số khác 0 mũ 0 đều bằng 1.',
  },
  {
    pattern: /202\d\^0|a\^0\s*=\s*1|thứ tự thực hiện phép tính/i,
    formula: 'Thứ tự: Lũy thừa → Nhân, chia → Cộng, trừ  |  a⁰ = 1 (a ≠ 0)',
    tip: 'Luôn tính lũy thừa trước, rồi nhân chia, cuối cùng mới cộng trừ.',
  },
  {
    pattern: /ưcln.*bcnn|bcnn.*ưcln/i,
    formula: 'BCNN(a, b) = (a · b) / ƯCLN(a, b)',
    tip: 'ƯCLN là ước lớn nhất (nhỏ hơn hoặc bằng hai số), còn BCNN là bội nhỏ nhất (lớn hơn hoặc bằng hai số) — tránh đảo ngược hai giá trị.',
  },
  {
    pattern: /hai số nguyên âm|nhân.*số nguyên|cùng dấu/i,
    formula: '(−a) · (−b) = +(a · b)  |  (−a) · (+b) = −(a · b)',
    tip: 'Nhân hai số nguyên CÙNG DẤU luôn cho kết quả DƯƠNG (+), KHÁC DẤU cho kết quả ÂM (−).',
  },
  {
    pattern: /diện tích.*hình thoi|hình thoi.*đường chéo/i,
    formula: 'S_hình_thoi = (d₁ · d₂) / 2',
    tip: 'Nhớ CHIA CHO 2 sau khi lấy tích hai đường chéo (d₁ · d₂) và đảm bảo cùng đơn vị đo.',
  },
  {
    pattern: /diện tích.*hình thang|hình thang cân/i,
    formula: 'S_hình_thang = (a + b) · h / 2',
    tip: 'Cộng hai đáy trước, nhân chiều cao rồi chia cho 2.',
  },
  {
    pattern: /khử liên tiếp|1\/\[k\(k\+1\)\]|1\/\(1\.2\)\s*\+\s*1\/\(2\.3\)/i,
    formula: '1 / [k · (k + 1)] = 1/k − 1/(k + 1)',
    tip: 'Tách từng phân số thành hiệu hai phân số liên tiếp để triệt tiêu các số hạng ở giữa, chỉ còn số đầu trừ số cuối.',
  },
  {
    pattern: /căn bậc hai số học/i,
    formula: '√a = x ⇔ x ≥ 0 và x² = a',
    tip: 'Căn bậc hai số học của số dương luôn là số KHÔNG ÂM (không lấy dấu âm hay ±).',
  },
  {
    pattern: /tổng ba góc.*tam giác|góc a.*góc b.*góc c/i,
    formula: '∠A + ∠B + ∠C = 180°',
    tip: 'Lấy 180° trừ đi tổng hai góc đã biết để tìm góc còn lại.',
  },
  {
    pattern: /dãy tỉ số bằng nhau/i,
    formula: 'x / a = y / b = (x + y) / (a + b) = k  ⇒  x = k · a, y = k · b',
    tip: 'Tìm hệ số tỉ lệ k trước, sau đó nhân k lần lượt với mẫu của x và mẫu của y.',
  },
  {
    pattern: /\|a\|\s*\+\s*\|b\||giá trị nhỏ nhất.*\|x\s*-/i,
    formula: '|A| + |B| ≥ |A + B|  (dấu "=" xảy ra khi A · B ≥ 0)',
    tip: 'Đổi dấu bên trong một trị tuyệt đối (|x − b| = |b − x|) để triệt tiêu biến x khi cộng lại.',
  },
  {
    pattern: /hằng đẳng thức.*hiệu|\(a\s*-\s*b\)[²2]|\(x\s*-\s*\d+\)[²2]/i,
    formula: '(A − B)² = A² − 2AB + B²',
    tip: 'Đừng quên hạng tử giữa −2AB và dấu cộng trước +B².',
  },
  {
    pattern: /hằng đẳng thức.*tổng|\(a\s*\+\s*b\)[²2]/i,
    formula: '(A + B)² = A² + 2AB + B²',
    tip: 'Khai triển đầy đủ 3 hạng tử, chú ý hệ số 2 ở giữa (2AB).',
  },
  {
    pattern: /đường trung bình.*tam giác/i,
    formula: 'MN ∥ BC  và  MN = BC / 2',
    tip: 'Đường trung bình nối trung điểm hai cạnh bằng MỘT NỬA cạnh đáy tương ứng.',
  },
  {
    pattern: /nghiệm của đa thức|phương trình bậc nhất một ẩn/i,
    formula: 'a · x + b = 0 (a ≠ 0)  ⇔  x = −b / a',
    tip: 'Chuyển vế nhớ đổi dấu, sau đó chia cả hai vế cho hệ số của x.',
  },
  {
    pattern: /tách hạng tử|phương trình tích/i,
    formula: '(x − x₁)(x − x₂) = 0  ⇔  x = x₁ hoặc x = x₂',
    tip: 'Đổi dấu đúng khi giải từng nhân tử x − x₁ = 0 ⇒ x = x₁.',
  },
  {
    pattern: /điều kiện xác định.*căn|√\(/i,
    formula: '√A xác định  ⇔  A ≥ 0',
    tip: 'Biểu thức dưới dấu căn bậc hai chỉ cần KHÔNG ÂM (≥ 0), không phải > 0 (trừ khi nằm ở mẫu số).',
  },
  {
    pattern: /góc nội tiếp.*cung bị chắn/i,
    formula: 'Số đo góc nội tiếp = (1/2) · Số đo cung bị chắn',
    tip: 'Góc ở tâm bằng số đo cung bị chắn, còn góc nội tiếp chỉ bằng MỘT NỬA số đo cung bị chắn.',
  },
  {
    pattern: /viète|vi-ét|x1²\s*\+\s*x2²/i,
    formula:
      'S = x₁ + x₂ = −b / a  |  P = x₁ · x₂ = c / a  |  x₁² + x₂² = S² − 2P',
    tip: 'Nhớ trừ đi 2P trong công thức x₁² + x₂² = (x₁ + x₂)² − 2x₁x₂ và kiểm tra dấu của −b/a.',
  },
  {
    pattern: /phương tích|tiếp tuyến mt.*cát tuyến/i,
    formula: 'MT² = MA · MB  ⇒  MT = √(MA · MB)',
    tip: 'Sau khi tính MA · MB phải lấy căn bậc hai để ra độ dài đoạn MT.',
  },
  // --- VẬT LÍ ---
  {
    pattern: /trọng lượng.*khối lượng|p\s*=\s*10\s*[.×*]\s*m/i,
    formula: 'P = 10 · m  (m: kg, P: N)',
    tip: 'Đổi khối lượng sang kg trước khi nhân với 10 để ra trọng lượng đơn vị Newton (N).',
  },
  {
    pattern: /tốc độ.*quãng đường|v\s*=\s*s\s*\/\s*t/i,
    formula: 'v = s / t  ⇒  s = v · t,  t = s / v',
    tip: 'Kiểm tra đồng bộ đơn vị (km và giờ → km/h; m và giây → m/s).',
  },
  {
    pattern: /áp suất.*áp lực|p\s*=\s*f\s*\/\s*s/i,
    formula: 'p = F / S  (F: N, S: m², p: Pa)',
    tip: 'Diện tích mặt bị ép S phải đổi về m² trước khi chia để ra đơn vị Pascal (Pa).',
  },
  {
    pattern: /p_max|cực trị công suất|công suất tiêu thụ cực đại/i,
    formula: 'Khi Rₓ = R₀ thì P_max = U² / (4 · R₀)',
    tip: 'Chú ý hệ số 4 ở mẫu số và bình phương hiệu điện thế U².',
  },
  {
    pattern: /định luật ôm|cường độ dòng điện.*điện trở/i,
    formula: 'I = U / R  ⇒  U = I · R,  R = U / I',
    tip: 'Hiệu điện thế U (V), cường độ dòng điện I (A), điện trở R (Ω).',
  },
  // --- HÓA HỌC ---
  {
    pattern: /tổng số hạt cơ bản|proton.*neutron.*electron/i,
    formula: 'E = P  ⇒  Tổng số hạt S = P + E + N = 2P + N',
    tip: 'Nguyên tử trung hòa điện nên số electron E luôn bằng số proton P (đừng quên cộng cả E).',
  },
  {
    pattern: /nồng độ phần trăm|c%/i,
    formula: 'm_dd = m_ct + m_dm  |  C% = (m_ct / m_dd) × 100%',
    tip: 'Mẫu số là khối lượng DUNG DỊCH (m_ct + m_nước), không phải khối lượng nước.',
  },
  {
    pattern: /nồng độ mol|c_m/i,
    formula: 'C_M = n / V_dd  (n: mol, V_dd: lít)',
    tip: 'Đổi thể tích dung dịch từ mL sang lít (chia 1000) trước khi tính C_M.',
  },
  // --- SINH HỌC ---
  {
    pattern: /nguyên phân|phân chia.*tế bào|2\^k/i,
    formula: 'N = a · 2ᵏ  (a: số tế bào ban đầu, k: số lần nguyên phân)',
    tip: 'Tăng theo lũy thừa cơ số 2 (2ᵏ), không phải nhân tuyến tính (2 · k).',
  },
  {
    pattern: /liên kết hydrogen|adenine.*guanine|h\s*=\s*2a\s*\+\s*3g/i,
    formula: 'Nguyên tắc bổ sung: A = T, G = C  |  H = 2A + 3G',
    tip: 'Cặp A–T có 2 liên kết Hydrogen, cặp G–C có 3 liên kết Hydrogen.',
  },
  // --- CÔNG NGHỆ ---
  {
    pattern: /truyền động ăn khớp|bánh dẫn.*bánh bị dẫn|n1\s*\.\s*z1/i,
    formula: 'n₁ · Z₁ = n₂ · Z₂  ⇒  n₂ = (n₁ · Z₁) / Z₂',
    tip: 'Tốc độ quay tỉ lệ NGHỊCH với số răng: bánh có ít răng hơn sẽ quay nhanh hơn.',
  },
  {
    pattern: /điện năng tiêu thụ|số điện kwh|công suất định mức.*giờ mỗi ngày/i,
    formula: 'A = P · t  (P đổi sang kW: 1 kW = 1000 W; t tính theo giờ)',
    tip: 'Luôn đổi công suất từ W sang kW (chia 1000) rồi nhân tổng số giờ sử dụng.',
  },
  // --- TIN HỌC ---
  {
    pattern: /tìm kiếm nhị phân|log2/i,
    formula: 'Số bước tối đa = ⌊log₂(N)⌋ + 1  (với N = 2ᵏ ⇒ k + 1 bước)',
    tip: 'Mỗi bước chia đôi danh sách nên độ phức tạp là log₂(N), chỉ áp dụng khi danh sách đã sắp xếp.',
  },
  {
    pattern: /hệ thập phân.*nhị phân|chuyển đổi.*nhị phân/i,
    formula:
      'Chia liên tiếp cho 2 → ghép các số dư theo chiều TỪ DƯỚI LÊN TRÊN',
    tip: 'Viết ngược các số dư từ phép chia cuối lên phép chia đầu tiên.',
  },
  {
    pattern: /byte.*bit|1 byte/i,
    formula: '1 Byte = 8 bit  |  1 KB = 1024 Byte  |  1 MB = 1024 KB',
    tip: 'Ghi nhớ mốc 1 Byte = 8 bit và các bội số nhị phân gấp nhau 1024 lần.',
  },
  // --- ĐỊA LÍ ---
  {
    pattern: /lên cao 100 m.*giảm 0,6|nhiệt độ.*độ cao/i,
    formula: 'Δt = (h / 100) × 0,6°C  ⇒  t_cao = t_chân_núi − Δt',
    tip: 'Càng lên cao nhiệt độ càng GIẢM (lấy nhiệt độ chân núi TRỪ đi Δt).',
  },
  {
    pattern: /múi giờ|gmt\+7|luân đôn/i,
    formula: 'T_Đông = T_GMT + số múi giờ  |  Hà Nội (GMT+7) = T_Luân_Đôn + 7h',
    tip: 'Nơi nằm ở phía Đông có giờ sớm/nhanh hơn (cộng thêm chênh lệch múi giờ).',
  },
  {
    pattern: /mật độ dân số/i,
    formula: 'Mật độ dân số = Số dân / Diện tích  (người/km²)',
    tip: 'Lấy Số dân chia cho Diện tích tự nhiên (không làm ngược lại).',
  },
  // --- TIẾNG ANH ---
  {
    pattern:
      /present simple|hiện tại đơn|usually|every morning|every evening|every night/i,
    formula: 'Hiện tại đơn: S + V(s/es)  |  Phủ định: S + do/does + not + V₀',
    tip: 'Chủ ngữ số ít (He/She/It/Tên riêng) thêm -s/-es; I/You/We/They giữ nguyên động từ.',
  },
  {
    pattern: /present continuous|hiện tại tiếp diễn|right now|at the moment/i,
    formula: 'Hiện tại tiếp diễn: S + am / is / are + V-ing',
    tip: 'Xác định đúng chủ ngữ số ít/nhiều để chọn am/is/are, rồi thêm đuôi -ing.',
  },
  {
    pattern: /past simple|quá khứ đơn|yesterday|last summer|ago/i,
    formula: "Quá khứ đơn: S + V₂/ed  |  Phủ định: S + didn't + V₀",
    tip: 'Gạch chân dấu hiệu quá khứ (yesterday, last..., ... ago) và kiểm tra động từ bất quy tắc.',
  },
  {
    pattern: /first conditional|điều kiện loại 1/i,
    formula: 'Điều kiện loại 1: If + S + V(Hiện tại đơn), S + will / can + V₀',
    tip: 'Mệnh đề If chia Hiện tại đơn, mệnh đề chính dùng will/can + V₀ (không dùng would).',
  },
  {
    pattern: /second conditional|điều kiện loại 2/i,
    formula: 'Điều kiện loại 2: If + S + V₂/ed (were), S + would / could + V₀',
    tip: 'Diễn tả giả định không có thật ở hiện tại; động từ to be luôn dùng "were" cho mọi ngôi.',
  },
  {
    pattern: /comparative|so sánh hơn/i,
    formula: 'So sánh hơn: Ngắn: adj-er + than  |  Dài: more + adj + than',
    tip: 'Không kết hợp cả "more" và đuôi "-er" trong cùng một tính từ.',
  },
  {
    pattern: /superlative|so sánh nhất/i,
    formula: 'So sánh nhất: Ngắn: the + adj-est  |  Dài: the most + adj',
    tip: 'Luôn có mạo từ "the" đứng trước tính từ so sánh nhất.',
  },
  {
    pattern: /passive voice|bị động/i,
    formula: 'Câu bị động: S(mới) + be (theo thì) + V₃/ed (+ by O)',
    tip: 'Chia đúng thì cho động từ "be" theo chủ ngữ mới, rồi đổi động từ chính về V₃/ed.',
  },
  {
    pattern: /reported speech|câu tường thuật/i,
    formula: 'Câu tường thuật: S + said/told + (that) + S + V(lùi 1 thì)',
    tip: 'Nhớ thực hiện đủ 3 bước: đổi đại từ, lùi thì động từ và đổi trạng từ thời gian/nơi chốn.',
  },
  {
    pattern: /present perfect|hiện tại hoàn thành/i,
    formula:
      'Hiện tại hoàn thành: S + have / has + V₃/ed  (since / for / already / yet)',
    tip: 'Dùng "since" + mốc thời gian, "for" + khoảng thời gian.',
  },
];

function beautifyFormulaText(raw: string): string {
  return (raw || '')
    .replace(/<=>/g, '⇔')
    .replace(/=>/g, '⇒')
    .replace(/->/g, '→')
    .replace(/>=/g, '≥')
    .replace(/<=/g, '≤')
    .replace(/!=/g, '≠')
    .replace(/\b([nZxRdF])1\b/g, '$1₁')
    .replace(/\b([nZxRdF])2\b/g, '$1₂')
    .replace(/\b([nZxRdF])0\b/g, '$1₀')
    .replace(/\bV0\b/g, 'V₀')
    .replace(/\bV2\b/g, 'V₂')
    .replace(/\bV3\b/g, 'V₃')
    .replace(/\bH2O\b/g, 'H₂O')
    .replace(/\bCO2\b/g, 'CO₂')
    .replace(/\bO2\b/g, 'O₂')
    .replace(/\bS1\b/g, 'S₁')
    .replace(/\bS2\b/g, 'S₂')
    .replace(/\^2\b/g, '²')
    .replace(/\^3\b/g, '³')
    .replace(/\^0\b/g, '⁰')
    .replace(/\^k\b/g, 'ᵏ')
    .replace(/\^m\b/g, 'ᵐ')
    .replace(/\^n\b/g, 'ⁿ')
    .replace(/\^\(m\+n\)/g, 'ᵐ⁺ⁿ')
    .replace(/\^\(m-n\)/g, 'ᵐ⁻ⁿ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractFormulasAndRules(params: {
  questionContent: string;
  explanation?: string | null;
  correctOption?: string | null;
}): { formulas: string[]; catalogTip: string | null } {
  const combined = `${params.questionContent || ''}\n${params.explanation || ''}\n${params.correctOption || ''}`;
  const formulas: string[] = [];
  let catalogTip: string | null = null;

  const pushUnique = (f: string) => {
    const clean = beautifyFormulaText(
      f.replace(/^[•\-*\s]+/, '').replace(/[.;,\s]+$/, ''),
    );
    if (clean.length < 4 || clean.length > 160) return;
    const normKey = normalizeVietnameseText(clean).replace(/\s+/g, '');
    const exists = formulas.some(
      (x) => normalizeVietnameseText(x).replace(/\s+/g, '') === normKey,
    );
    if (!exists) formulas.push(clean);
  };

  // 1. Trích xuất công thức / cấu trúc được ghi rõ trong explanation
  const exp = (params.explanation || '').trim();
  if (exp) {
    const explicitRegex =
      /(?:Công thức(?:\s+áp dụng)?|Cấu trúc(?:\s+áp dụng|\s+ngữ pháp)?|Quy tắc(?:\s+áp dụng)?)\s*:\s*([^\n]+?)(?=(?:\.\s+(?:Bước|Ta có|Thay|Áp dụng|Khi|Vì|Do|Vậy|Lưu ý|Mẹo)|\n|$))/gi;
    let match: RegExpExecArray | null;
    while ((match = explicitRegex.exec(exp)) !== null) {
      if (match[1]) pushUnique(match[1]);
    }
  }

  // 2. Tra cứu trong danh mục công thức đa môn (chỉ thêm công thức nếu explanation chưa ghi rõ; luôn lấy catalogTip dự phòng)
  const hadExplicitFormula = formulas.length > 0;
  for (const entry of FORMULA_CATALOG) {
    if (entry.pattern.test(combined)) {
      if (!hadExplicitFormula) {
        pushUnique(entry.formula);
      }
      if (!catalogTip && entry.tip) catalogTip = entry.tip;
    }
  }

  // 3. Nếu chưa khớp danh mục nhưng explanation chứa biểu thức đẳng thức (ví dụ "X = A · B / C")
  if (formulas.length === 0 && exp) {
    const eqMatches = exp.match(
      /\b[A-Za-zÀ-ỹ][A-Za-z0-9_₀₁₂₃]*\s*=\s*[^.;,\n]{3,60}/g,
    );
    if (eqMatches) {
      for (const candidate of eqMatches.slice(0, 2)) {
        if (/[+\-×*/÷·^²³√()]/.test(candidate)) {
          pushUnique(candidate);
        }
      }
    }
  }

  return { formulas: formulas.slice(0, 3), catalogTip };
}

export function extractCorrectionSteps(params: {
  explanation?: string | null;
  correctOption: string;
  isEssay: boolean;
}): { steps: string[]; explicitTip: string | null } {
  let raw = (params.explanation || '').trim();
  let explicitTip: string | null = null;

  // Tách riêng phần "Lưu ý: ..." / "Mẹo nhớ: ..." nếu có
  const tipMatch = raw.match(
    /(?:^|\n|\.\s+)(?:Lưu ý|Mẹo ghi nhớ|Mẹo nhớ|Chú ý)\s*:\s*([^\n]+)$/i,
  );
  if (tipMatch && tipMatch[1]) {
    explicitTip = tipMatch[1].trim();
    raw = raw.slice(0, tipMatch.index).trim();
  }

  // Loại bỏ tiền tố bị lặp như "Đáp án / Lời giải chuẩn: ..." hoặc "Sửa lại cho đúng: ..."
  raw = raw
    .replace(
      /^(?:Đáp án\s*\/\s*Lời giải chuẩn|Đáp án chuẩn|Sửa lại cho đúng|Hướng dẫn sửa(?: lại bài giải)?)\s*:\s*[^.\n]+\.\s*/i,
      '',
    )
    .replace(
      /^(?:Công thức(?:\s+áp dụng)?|Cấu trúc(?:\s+áp dụng|\s+ngữ pháp)?)\s*:\s*[^\n]+?(?:\.\s+(?=Bước\s*\d)|\n)/i,
      '',
    )
    .trim();

  const steps: string[] = [];

  if (raw) {
    // Ưu tiên tách theo các mốc "Bước 1", "Bước 2", "Bước 3"
    const stepSplit = raw.split(/(?=Bước\s*\d+\s*[:.(])/i).map((s) => s.trim());
    if (stepSplit.length >= 2) {
      for (const part of stepSplit) {
        const cleaned = part
          .replace(/^Bước\s*\d+\s*(?:\([^)]+\))?\s*[:.-]?\s*/i, (m) => {
            const labelMatch = m.match(/\(([^)]+)\)/);
            return labelMatch ? `${labelMatch[1]}: ` : '';
          })
          .trim();
        if (cleaned.length >= 4) steps.push(beautifyFormulaText(cleaned));
      }
    } else if (raw.includes('\n')) {
      for (const line of raw.split('\n')) {
        const cleaned = line
          .replace(/^[-•*\d.)]+\s*/, '')
          .replace(/^Bước\s*\d+\s*[:.-]?\s*/i, '')
          .trim();
        if (cleaned.length >= 4) steps.push(beautifyFormulaText(cleaned));
      }
    } else {
      // Chuyển dấu nhân viết bằng " . " thành " · " trước khi tách câu để không cắt nhầm công thức như "n1 . Z1 = n2 . Z2"
      const safeRaw = raw.replace(
        /([a-zA-Z0-9₀₁₂₃²³)])\s+\.\s+([a-zA-Z0-9₀₁₂₃²³(])/g,
        '$1 · $2',
      );
      // Tách câu rõ ràng theo dấu chấm kết thúc câu (không cắt nhầm số thập phân 0.6 hay phép nhân ·)
      const sentences = safeRaw
        .split(/(?<=[.!?])\s+(?=[A-ZÀ-Ỹ0-9Δ√(|])/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 4);
      for (const s of sentences) {
        steps.push(beautifyFormulaText(s));
      }
    }
  }

  const cleanCorrect = beautifyFormulaText(params.correctOption);
  if (steps.length === 0) {
    steps.push(
      params.isEssay
        ? `Trình bày lại theo đáp án chuẩn: ${cleanCorrect}`
        : `Đối chiếu dữ kiện đề bài và áp dụng đúng quy tắc kiến thức đã học để chọn "${cleanCorrect}".`,
    );
  } else {
    const lastNorm = normalizeVietnameseText(steps[steps.length - 1]);
    const ansNorm = normalizeVietnameseText(cleanCorrect);
    if (
      ansNorm.length > 0 &&
      ansNorm.length <= 60 &&
      !lastNorm.includes(ansNorm)
    ) {
      steps.push(
        params.isEssay
          ? `Kết luận đáp án chuẩn: ${cleanCorrect}.`
          : `Kết luận: Chọn phương án "${cleanCorrect}".`,
      );
    }
  }

  return { steps, explicitTip };
}

function parseLeadingNumber(text: string): number | null {
  const cleaned = (text || '').trim().replace(/,/g, '.');
  const m = cleaned.match(/^([+-]?\d+(?:\.\d+)?)(?:\s*[a-zA-ZÀ-ỹ%°²³/]+)?$/);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
}

function diagnoseSpecificMistake(params: {
  trimmedUser: string;
  trimmedCorrect: string;
  questionContent: string;
  isEssay: boolean;
}): string {
  const { trimmedUser, trimmedCorrect, questionContent, isEssay } = params;
  const uNum = parseLeadingNumber(trimmedUser);
  const cNum = parseLeadingNumber(trimmedCorrect);

  if (uNum !== null && cNum !== null && cNum !== 0) {
    if (uNum === -cNum) {
      return `Em đã ra đúng giá trị nhưng nhầm dấu (+/−): bài làm của em là "${trimmedUser}" trong khi đáp án đúng phải là "${trimmedCorrect}".`;
    }
    if (Math.abs(uNum - cNum * 2) < 1e-6) {
      return `Em chọn/tính ra "${trimmedUser}" — gấp đôi đáp án đúng "${trimmedCorrect}". Rất có thể em đã quên chia cho 2 khi áp dụng công thức.`;
    }
    if (Math.abs(uNum * 2 - cNum) < 1e-6) {
      return `Em chọn/tính ra "${trimmedUser}" — chỉ bằng một nửa đáp án đúng "${trimmedCorrect}". Hãy kiểm tra lại bước nhân hoặc chia hệ số 2 trong công thức.`;
    }
    const ratio = Math.abs(uNum / cNum);
    if (
      Math.abs(ratio - 10) < 1e-6 ||
      Math.abs(ratio - 0.1) < 1e-6 ||
      Math.abs(ratio - 1000) < 1e-6 ||
      Math.abs(ratio - 0.001) < 1e-6
    ) {
      return `Em chọn/tính ra "${trimmedUser}" — lệch bậc 10 hoặc 1000 so với đáp án đúng "${trimmedCorrect}". Lỗi này thường do quên đổi đơn vị (như W → kW, cm → m) hoặc nhầm hệ số 10.`;
    }
  }

  if (/ưcln.*bcnn/i.test(trimmedUser) && /ưcln.*bcnn/i.test(trimmedCorrect)) {
    return `Em chọn "${trimmedUser}" — có thể em đang bị đảo ngược giữa ƯCLN và BCNN (hoặc nhầm công thức tính BCNN).`;
  }

  if (
    /tiếng anh|choose the correct|present|past|conditional|comparative|passive/i.test(
      questionContent,
    )
  ) {
    return `Em đã chọn/điền "${trimmedUser}" — chưa đúng thì, dạng động từ hoặc cấu trúc ngữ pháp phù hợp với chủ ngữ và dấu hiệu nhận biết trong câu.`;
  }

  if (isEssay) {
    return `Bài làm tự luận của em ("${trimmedUser}") chưa khớp với kết quả chuẩn (${trimmedCorrect}). Hãy rà soát lại công thức áp dụng, dấu phép tính và đơn vị ở các bước bên dưới.`;
  }

  return `Em đã chọn phương án "${trimmedUser}", chưa khớp với đáp án đúng "${trimmedCorrect}". Em có thể đang nhầm công thức, điều kiện áp dụng hoặc dữ kiện tính toán của đề bài.`;
}

/**
 * Chấm điểm câu hỏi (Trắc nghiệm & Tự luận) và:
 * - Nếu ĐÚNG: Chỉ xác nhận đúng (errorAnalysis = null, correction = null).
 * - Nếu SAI: Trả về phân tích lỗi cụ thể + danh sách công thức/cấu trúc + các bước sửa bài rõ ràng + mẹo ghi nhớ.
 */
export function evaluateAndCorrectQuestion(params: {
  questionContent: string;
  options: string[];
  correctOption: string;
  explanation: string | null;
  userAnswer: string | null | undefined;
}): StructuredCorrectionFeedback {
  const { questionContent, options, correctOption, explanation, userAnswer } =
    params;
  const isEssay =
    !Array.isArray(options) ||
    options.length === 0 ||
    questionContent.includes('[Tự luận');

  const trimmedUser = (userAnswer || '').trim();
  const trimmedCorrect = (correctOption || '').trim();

  const buildWrongResult = (
    errorAnalysis: string,
  ): StructuredCorrectionFeedback => {
    const { formulas, catalogTip } = extractFormulasAndRules({
      questionContent,
      explanation,
      correctOption: trimmedCorrect,
    });
    const { steps, explicitTip } = extractCorrectionSteps({
      explanation,
      correctOption: trimmedCorrect,
      isEssay,
    });
    const rememberTip = explicitTip || catalogTip || null;
    const formattedCorrection = steps
      .map((s, idx) => `Bước ${idx + 1}: ${s}`)
      .join('\n');

    return {
      isCorrect: false,
      questionType: isEssay ? 'ESSAY' : 'MULTIPLE_CHOICE',
      errorAnalysis,
      correction: formattedCorrection,
      formulas,
      correctionSteps: steps,
      rememberTip,
    };
  };

  if (!trimmedUser) {
    return buildWrongResult(
      isEssay
        ? 'Em đã bỏ trống chưa nhập lời giải hoặc đáp số cho câu hỏi tự luận này.'
        : 'Em đã bỏ trống chưa chọn phương án trả lời cho câu hỏi trắc nghiệm này.',
    );
  }

  if (!isEssay) {
    // Chấm câu Trắc nghiệm
    const isCorrect = trimmedUser === trimmedCorrect;
    if (isCorrect) {
      return {
        isCorrect: true,
        questionType: 'MULTIPLE_CHOICE',
        errorAnalysis: null,
        correction: null,
        formulas: [],
        correctionSteps: [],
        rememberTip: null,
      };
    }

    return buildWrongResult(
      diagnoseSpecificMistake({
        trimmedUser,
        trimmedCorrect,
        questionContent,
        isEssay: false,
      }),
    );
  }

  // Chấm câu Tự luận (Essay / Short Answer)
  const normUser = trimmedUser.toLowerCase().replace(/\s+/g, ' ');
  const normCorrect = trimmedCorrect.toLowerCase().replace(/\s+/g, ' ');

  // 1. Nếu là bài toán tự luận có đáp số cụ thể (ví dụ "14", "3120", "1101")
  const isNumericTarget = /^[+-]?\d+([.,/]\d+)?$/.test(normCorrect);
  if (isNumericTarget) {
    const escapedNum = normCorrect.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^0-9])${escapedNum}([^0-9]|$)`);
    const matched = normUser === normCorrect || regex.test(normUser);

    if (matched) {
      return {
        isCorrect: true,
        questionType: 'ESSAY',
        errorAnalysis: null,
        correction: null,
        formulas: [],
        correctionSteps: [],
        rememberTip: null,
      };
    }

    return buildWrongResult(
      diagnoseSpecificMistake({
        trimmedUser,
        trimmedCorrect,
        questionContent,
        isEssay: true,
      }),
    );
  }

  // 2. Nếu là câu tự luận lý thuyết / giải thích (kiểm tra độ phủ từ khóa trọng tâm)
  const keywords = normCorrect
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4);

  const matchedKeywords = keywords.filter((kw) => normUser.includes(kw));
  const matchRatio =
    keywords.length > 0 ? matchedKeywords.length / keywords.length : 0;

  if (
    normUser === normCorrect ||
    (normUser.length >= 15 && matchRatio >= 0.45)
  ) {
    return {
      isCorrect: true,
      questionType: 'ESSAY',
      errorAnalysis: null,
      correction: null,
      formulas: [],
      correctionSteps: [],
      rememberTip: null,
    };
  }

  const missingKeywords = keywords
    .filter((kw) => !normUser.includes(kw))
    .slice(0, 5)
    .join(', ');

  return buildWrongResult(
    `Câu trả lời tự luận của em ("${trimmedUser}") chưa đầy đủ hoặc lệch trọng tâm (còn thiếu các ý/từ khóa cốt lõi như: ${missingKeywords || 'khái niệm và bản chất trọng tâm'}).`,
  );
}
