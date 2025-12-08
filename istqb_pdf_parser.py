# istqb_pdf_parser.py
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import List, TypeAlias, Tuple, Dict, Optional, DefaultDict
from collections import defaultdict
import re

from pypdf import PdfReader
import pdfplumber

PathLike: TypeAlias = str | Path


# ---------------------------
# 데이터 모델
# ---------------------------

@dataclass
class QuestionTable:
    """PDF에서 추출한 표 하나"""
    page: int                            # 1-based page index
    bbox: Tuple[float, float, float, float]  # (x0, top, x1, bottom)
    rows: List[List[str]]                # 셀 텍스트 2차원 배열


@dataclass
class QuestionProblem:
    """문제 PDF에서 추출한 한 문항 (지문 + 선택지)."""
    set_letter: str        # 'A' / 'B' / 'C' / 'D'
    qid: str               # '1' ~ '40', 'A1' ~ 'A26' 등
    stem: str              # 문제 본문 전체 (줄바꿈 포함)
    choices: List[str]     # ['a. ...', 'b. ...', 'c. ...', 'd. ...']
    tables: List[QuestionTable] = field(default_factory=list)   # 표


@dataclass
class QuestionAnswer:
    """정답/해설 PDF에서 추출한 한 문항."""
    set_letter: str        # 'A' / 'B' / 'C' / 'D'
    qid: str               # '1' ~ '40', 'A1' ~ 'A26' 등
    answer: str            # 'c', 'a, e' 같은 정답 문자열 (그대로 유지)
    explanation: str       # 해설 텍스트 (LO/K-레벨/배점은 제거한 상태)


# ---------------------------
# 공통 유틸
# ---------------------------

def allowed_qids_for_set(set_letter: str) -> set[str]:
    """세트별로 '문제 번호'로 인정할 ID 집합을 리턴."""
    s = set_letter.upper()
    if s == "A":
        # A 세트: 1~40 + A1~A26
        return {str(i) for i in range(1, 41)} | {f"A{i}" for i in range(1, 27)}
    # B/C/D: 1~40
    return {str(i) for i in range(1, 41)}


_HEADER_FOOTER_RE = (
    r'^(Korean Software Testing Qualifications Board|'
    r'www\.kstqb\.org|ISTQB|Sample Exam|[0-9]+ of [0-9]+)'
)


def is_header_or_footer_line(line: str) -> bool:
    """각 페이지 상단/하단 공통 문구(헤더/푸터)인지 판별."""
    s = line.strip()
    if not s:
        return False
    return re.match(_HEADER_FOOTER_RE, s) is not None


def strip_lo_suffix(text: str) -> str:
    """
    해설 마지막에 붙는 LO / K-레벨 / 배점 부분 제거.
    예: '... FL-1.1.1  K1 1' -> '...'
    """
    return re.sub(
        r'\s*FL-\d+(?:\.\d+){2}\s+K\d+\s+\d+\s*$',
        '',
        text,
    )


def _clean_explanation_lines(lines: list[str]) -> str:
    """
    expl_lines 안에서 LO 코드 줄, 요약표 헤더 줄 등을 제거하고
    최종 해설 문자열을 리턴.
    """
    cleaned: list[str] = []

    # LO / 요약표 헤더 정리용 헬퍼
    _LO_LINE_RE = re.compile(
        r'^FL-\d+(?:\.\d+){2}\s+K\d+\s+\d+\s*$'
    )

    for ln in lines:
        s = ln.strip()
        # 완전히 빈 줄은 일단 그대로 두고 나중에 정리
        if not s:
            cleaned.append("")
            continue

        # 1) LO / K-레벨 / 배점만 있는 줄 (예: "FL-4.2.4  K3 1") 제거
        if _LO_LINE_RE.match(s):
            continue

        # 2) 요약표 헤더 계열 제거
        #    - "문제 번호", "문제 번호(#) 정답 ..." 등
        if s.startswith("문제 번호"):
            continue

        #    - "(LO) K-레벨 배점" 줄
        if "(LO) K-레벨 배점" in s:
            continue

        #    - "(#) 정답 해설/근거 학습목표" 같은 줄
        if "정답" in s and "해설/근거" in s and "학습목표" in s:
            continue

        # 맨 마지막에 혼자 있는 "정답" 줄 제거 (설명 본문에 "정답입니다."는 문장 안에 들어 있으니 여기 조건에 안 걸림)
        if  s in "정답":
            continue

        cleaned.append(ln)

    # 줄 합치기
    text = "\n".join(cleaned).strip()

    # 그래도 끝에 FL-.. K.. 1 이 붙어 있으면 한 번 더 제거
    text = strip_lo_suffix(text)

    # 3줄 이상 연속 빈 줄은 2줄로 줄이기
    text = re.sub(r'\n{3,}', '\n\n', text)

    return text


def _read_pdf_lines(path: PathLike) -> List[str]:
    """PDF 전체를 읽어서 줄 단위 텍스트 리스트로 변환."""
    path = Path(path)
    reader = PdfReader(str(path))
    lines: List[str] = []
    for page in reader.pages:
        t = page.extract_text()
        if not t:
            continue
        # 페이지별 텍스트를 줄 단위로 자르고 오른쪽 공백 제거
        lines.extend(ln.rstrip() for ln in t.splitlines())
    return lines


def _extract_tables_by_page(path: PathLike) -> Dict[int, List[QuestionTable]]:
    """
    pdfplumber로 각 페이지의 표 목록을 추출한다.
    key: 페이지 번호(1-based), value: QuestionTable 리스트
    """
    path = Path(path)
    tables_by_page: Dict[int, List[QuestionTable]] = {}

    with pdfplumber.open(str(path)) as pdf:
        for page_index, page in enumerate(pdf.pages, start=1):
            page_tables: List[QuestionTable] = []

            # pdfplumber의 테이블 감지 (layout 분석)
            for tbl in page.find_tables():
                raw_rows = tbl.extract()
                if not raw_rows:
                    continue

                # 셀 공백 정리
                norm_rows = [
                    [ (cell or "").strip() for cell in row ]
                    for row in raw_rows
                ]

                qt = QuestionTable(
                    page=page_index,
                    bbox=tbl.bbox,  # (x0, top, x1, bottom)
                    rows=norm_rows,
                )
                page_tables.append(qt)

            if page_tables:
                tables_by_page[page_index] = page_tables

    return tables_by_page


def _extract_question_starts_by_page(path: PathLike) -> Dict[int, List[Tuple[float, str]]]:
    """
    각 페이지에서 '1.', '2.' 같은 문제 번호가 시작되는 y좌표를 추출한다.
    return: {page_num: [(top_y, '1'), (top_y, '2'), ...]}
    """
    path = Path(path)
    result: Dict[int, List[Tuple[float, str]]] = {}

    with pdfplumber.open(str(path)) as pdf:
        for page_index, page in enumerate(pdf.pages, start=1):
            words = page.extract_words(
                x_tolerance=1,
                y_tolerance=2,
                keep_blank_chars=False,
            )

            q_starts: List[Tuple[float, str]] = []
            for w in words:
                m = re.fullmatch(r"(\d+)\.", w["text"])
                if m:
                    qid = m.group(1)
                    top = float(w["top"])
                    q_starts.append((top, qid))

            if q_starts:
                # y좌표 기준 위→아래 정렬
                q_starts.sort(key=lambda t: t[0])
                result[page_index] = q_starts

    return result


def _map_tables_to_questions(path: PathLike) -> Dict[str, List[QuestionTable]]:
    """
    qid -> tables 매핑을 만든다.
    """
    path = Path(path)
    tables_by_page = _extract_tables_by_page(path)
    qstarts_by_page = _extract_question_starts_by_page(path)

    mapping: DefaultDict[str, List[QuestionTable]] = defaultdict(list)

    for page_num, tables in tables_by_page.items():
        q_starts = qstarts_by_page.get(page_num)
        if not q_starts:
            # 이 페이지에 문제 번호 인식이 안되면 일단 skip
            continue

        # 안전을 위해 위→아래 정렬
        q_starts = sorted(q_starts, key=lambda t: t[0])

        for tbl in tables:
            _, tbl_top, _, _ = tbl.bbox  # (x0, top, x1, bottom)

            owner_qid: Optional[str] = None
            for top, qid in q_starts:
                if top <= tbl_top + 1e-3:
                    owner_qid = qid
                else:
                    break

            # 만약 표가 페이지 맨 위라서 owner_qid가 없으면,
            # 임시로 첫 문제에 붙인다.
            if owner_qid is None and q_starts:
                owner_qid = q_starts[0][1]

            if owner_qid:
                mapping[owner_qid].append(tbl)

    return dict(mapping)   


def _strip_table_rows_from_stems(questions: list[QuestionProblem]) -> None:
    """
    각 QuestionProblem의 stem에서, tables.rows에 들어 있는 행(row) 텍스트가 포함된 줄을 제거한다.
    - 표 내용은 q.tables로만 유지
    - stem에서는 중복 텍스트 제거
    """
    def normalize_text(s: str) -> str:
        # 공백/줄바꿈을 모두 "한 칸"으로 통일해서 비교를 안정화
        return " ".join(s.split())

    for q in questions:
        if not q.tables or not q.stem:
            continue

        # 표 행 텍스트들을 미리 normalization 해둔다.
        table_row_texts: list[str] = []
        for t in q.tables:
            for row in t.rows:
                row_text = " ".join((cell or "").strip() for cell in row if cell)
                if not row_text:
                    continue
                table_row_texts.append(normalize_text(row_text))

        if not table_row_texts:
            continue

        new_lines: list[str] = []
        for line in q.stem.splitlines():
            norm_line = normalize_text(line)
            # 이 줄이 어떤 표 행(row)와도 충분히 비슷하면(포함하면) 버린다.
            if any(tr and tr in norm_line for tr in table_row_texts):
                # 표에 해당하는 줄로 보고 삭제
                continue
            new_lines.append(line)

        # 빈 줄도 어느 정도 정리
        q.stem = "\n".join(l for l in new_lines if l.strip())


# ---------------------------
# 문제 PDF 파싱
# ---------------------------

def _parse_problem_pdf_text_only(path: PathLike, set_letter: str) -> List[QuestionProblem]:
    """
    ISTQB 샘플 '문제' PDF에서 문항(지문 + 선택지)을 파싱.

    - set_letter:
        'A' : 1~40 + A1~A26
        'B','C','D' : 1~40
    """
    raw_lines = _read_pdf_lines(path)

    # '문제 Questions' 이후부터가 실제 문제 시작 구간
    start_idx = 0
    for i, line in enumerate(raw_lines):
        if "문제 Questions" in line:
            start_idx = i + 1
            break
    lines = raw_lines[start_idx:]

    # 헤더/푸터 제거
    lines = [ln for ln in lines if not is_header_or_footer_line(ln)]

    allowed_ids = allowed_qids_for_set(set_letter)

    questions: List[QuestionProblem] = []
    current_qid: str | None = None
    stem_lines: List[str] = []
    choices: List[str] = []
    current_choice_idx = -1
    mode: str | None = None       # None / 'stem' / 'choices'
    seen_qids: set[str] = set()   # 중복 문제번호(지문 내 1.,2. 같은 것) 필터링용

    q_pattern = re.compile(r'^\s*((?:A\d+)|\d+)\.\s*(.*)$')
    # a~e 까지 허용 (4지선다, 5지선다 모두 처리)
    choice_pattern = re.compile(r'^\s*([a-e])\.\s*(.*)$')

    # 지금까지 모아놓은 현재 문항 하나를 리스트에 확정(push)하고, 상태를 초기화하는 헬퍼 함수
    def flush_current():
        nonlocal current_qid, stem_lines, choices, current_choice_idx, mode
        if current_qid is None:
            return
        questions.append(
            QuestionProblem(
                set_letter=set_letter,
                qid=current_qid,
                stem="\n".join(stem_lines).strip(),
                choices=[c.strip() for c in choices if c.strip()],
            )
        )
        current_qid = None
        stem_lines = []
        choices = []
        current_choice_idx = -1
        mode = None

    for line in lines:
        s = line.strip()

        # 새 문제 번호 후보
        m_q = q_pattern.match(s)
        if m_q:
            qid = m_q.group(1)

            # 이 세트에서 허용된 문제번호가 아니거나,
            # 이미 한 번 등장한 번호면 (지문 안의 1.,2. 같은 것) -> 지문/선택지 안의 텍스트로 취급
            if qid not in allowed_ids or qid in seen_qids:
                if current_qid is not None:
                    if mode == 'choices' and current_choice_idx >= 0:
                        sep = "" if choices[current_choice_idx].endswith((" ", "\n")) else " "
                        choices[current_choice_idx] += sep + s
                    else:
                        stem_lines.append(s)
                continue

            # 진짜 새 문제 시작
            flush_current()
            current_qid = qid
            seen_qids.add(qid)
            rest = m_q.group(2)
            stem_lines = []
            choices = []
            current_choice_idx = -1
            mode = 'stem'
            if rest:
                stem_lines.append(rest)
            continue

        # 선택지 (a. ~ e.)
        m_c = choice_pattern.match(s)
        if m_c and current_qid is not None:
            mode = 'choices'
            label = m_c.group(1)
            text = m_c.group(2)
            choices.append(f"{label}. {text}")
            current_choice_idx = len(choices) - 1
            continue

        # 빈 줄은 문단 구분용으로만 사용
        if s == "":
            if current_qid is not None:
                if mode == 'stem' and stem_lines:
                    stem_lines.append("")
                elif mode == 'choices' and current_choice_idx >= 0:
                    choices[current_choice_idx] += "\n"
            continue

        # 그 외 라인은 현재 모드에 따라 지문/선택지에 붙이기
        if current_qid is not None:
            if mode == 'choices' and current_choice_idx >= 0:
                sep = "" if choices[current_choice_idx].endswith((" ", "\n")) else " "
                choices[current_choice_idx] += sep + s
            else:
                stem_lines.append(s)

    flush_current()
    return questions


def parse_problem_pdf(path: PathLike, set_letter: str) -> List[QuestionProblem]:
    """
    최종 공개 API: 텍스트 + 표까지 붙여서 반환
    """
    path = Path(path)
    questions = _parse_problem_pdf_text_only(path, set_letter)

    table_map = _map_tables_to_questions(path)  # qid -> [QuestionTable]

    for q in questions:
        if q.qid in table_map:
            q.tables = table_map[q.qid]

    # ★ 표로 옮긴 줄은 stem에서 제거
    # _strip_table_rows_from_stems(questions)

    return questions


# ---------------------------
# 정답/해설 PDF 파싱
# ---------------------------

def parse_answer_pdf(path: PathLike, set_letter: str) -> List[QuestionAnswer]:
    """
    ISTQB 샘플 '정답과 해설' PDF에서 정답 + 해설을 파싱.

    - 1 to 40 문제 + (A 세트라면) A1 to A26 추가 문제까지 추출.
    - 정답표(요약 테이블)는 무시하고, '정답 해설/근거' 섹션만 사용.
    """
    raw_lines = _read_pdf_lines(path)
    # 헤더/푸터 제거
    lines = [ln for ln in raw_lines if not is_header_or_footer_line(ln)]

    answers: List[QuestionAnswer] = []
    current_qid: str | None = None
    current_answer: str | None = None
    expl_lines: List[str] = []
    in_expl = False
    seen_qids: set[str] = set()
    allowed_ids = allowed_qids_for_set(set_letter)

    # 설명 섹션 헤더
    header_pattern = re.compile(r'정답 해설/근거')
    # A 세트 부록 문제 요약 테이블 헤더: "문제 번호(#) 정답 LO K-레벨 배점"
    summary_additional_pattern = re.compile(r'문제 번호\(#\)\s*정답 LO')
    # "문제 번호 + 정답 + 첫 해설 한 줄" 패턴
    qa_pattern = re.compile(r'^((?:A\d+)|\d+)\s+([a-e](?:,\s*[a-e])*)(?:\s+(.*))?$')

    def flush_current():
        nonlocal current_qid, current_answer, expl_lines
        if current_qid is None:
            return
        full_expl = _clean_explanation_lines(expl_lines)
        answers.append(
            QuestionAnswer(
                set_letter=set_letter,
                qid=current_qid,
                answer=current_answer or "",
                explanation=full_expl,
            )
        )
        current_qid = None
        current_answer = None
        expl_lines = []

    for line in lines:
        s = line.strip()
        if not s:
            if in_expl and current_qid is not None:
                expl_lines.append("")
            continue

        # A 세트 부록 요약 표 시작 지점 -> 직전 문제 flush 후, 설명 구간 종료
        if summary_additional_pattern.search(s):
            flush_current()
            in_expl = False
            continue

        # "정답 해설/근거" 헤더 등장 -> 설명 섹션 시작
        if header_pattern.search(s):
            in_expl = True
            continue

        if not in_expl:
            continue

        # 새 문제의 (번호 + 정답) 행
        m = qa_pattern.match(s)
        if m:
            qid = m.group(1)
            ans_val = m.group(2)
            # 해설이 같은 줄에 없으면 group(3)이 None 이라서 방어
            rest = (m.group(3) or "").strip()

            # 허용된 문제 번호가 아니거나, 이미 처리한 문제라면(중복/요약행) 무시
            if qid not in allowed_ids or qid in seen_qids:
                continue

            flush_current()
            current_qid = qid
            current_answer = ans_val
            expl_lines = [rest] if rest else []   # 해설이 같은 줄에 없으면 빈 리스트로 시작
            seen_qids.add(qid)
            continue

        # 현재 문제의 추가 해설 라인
        if current_qid is not None:
            expl_lines.append(s)

    flush_current()
    return answers


# ---------------------------
# 간단 사용 예 (직접 실행용)
# ---------------------------

if __name__ == "__main__":
    # 예시: A 세트 문제/정답 개수만 확인
    base = Path("data")
    problem_pdf = base / "ISTQB_FL_v4.0_샘플문제_A_v1.7_한글_v1.0.pdf"
    answer_pdf = base / "ISTQB_FL_v4.0_샘플문제_A_v1.7_정답과_해설_한글_v1.0.pdf"

    problems = parse_problem_pdf(problem_pdf, "A")
    answers = parse_answer_pdf(answer_pdf, "A")

    print(f"A 세트 문제 개수: {len(problems)}")   # 기대: 66 (1~40 + A1~A26)
    print(f"A 세트 정답 개수: {len(answers)}")   # 기대: 66

    # 샘플 출력
    q1 = problems[65]
    a1 = next(a for a in answers if a.qid == "A26")
    print("Q1 지문:", q1.stem)
    print("Q1 표:", q1.tables)
    print("Q1 선택지:", q1.choices)
    print("Q1 정답:", a1.answer)
    print("Q1 해설 (앞부분):", a1.explanation[:200], "...")
