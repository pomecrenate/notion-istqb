# export_istqb_qa_json.py
from __future__ import annotations

from pathlib import Path
import json
from typing import Dict, List

from istqb_pdf_parser import (
    QuestionProblem,
    QuestionAnswer,
    parse_problem_pdf,
    parse_answer_pdf,
)

DATA_DIR = Path("data")  # PDF와 JSON이 있는 디렉터리

FILE_NAME_MAP: dict[str, dict[str, str]] = {
    "A": {
        "problem": "ISTQB_FL_v4.0_샘플문제_A_v1.7_한글_v1.0.pdf",
        "answer":  "ISTQB_FL_v4.0_샘플문제_A_v1.7_정답과_해설_한글_v1.0.pdf",
    },
    "B": {
        "problem": "ISTQB_FL_v4.0_샘플문제_B_v1.7_한글_v1.0.pdf",
        "answer":  "ISTQB_FL_v4.0_샘플문제_B_v1.7_정답과_해설_한글_v1.0.pdf",
    },
    "C": {
        "problem": "ISTQB_FL_v4.0_샘플문제_C_v1.6_한글_v1.0.pdf",
        "answer":  "ISTQB_FL_v4.0_샘플문제_C_v1.6_정답과_해설_한글_v1.0.pdf",
    },
    "D": {
        "problem": "ISTQB_FL_v4.0_샘플문제_D_v1.5_한글_v1.0.1.pdf",
        "answer":  "ISTQB_FL_v4.0_샘플문제_D_v1.5_정답과_해설_한글_v1.0.pdf",
    },
}


def sort_qids_for_set(set_letter: str, qids: List[str]) -> List[str]:
    """
    세트별 qid 정렬 규칙:
    - A: 1~40, A1~A26
    - B/C/D: 1~40
    """
    if set_letter.upper() == "A":
        nums = [q for q in qids if q.isdigit()]
        extra = [q for q in qids if q.startswith("A") and q[1:].isdigit()]
        nums_sorted = sorted(nums, key=lambda x: int(x))
        extra_sorted = sorted(extra, key=lambda x: int(x[1:]))
        return nums_sorted + extra_sorted
    else:
        nums = [q for q in qids if q.isdigit()]
        return sorted(nums, key=lambda x: int(x))


def merge_problems_answers(
    set_letter: str,
    problems: List[QuestionProblem],
    answers: List[QuestionAnswer],
) -> List[dict]:
    """
    같은 set_letter에 대한 문제/정답 리스트를 qid 기준으로 합쳐서
    JSON 직렬화 가능한 dict 리스트로 반환.
    """
    # 안전장치
    s = set_letter.upper()
    problems = [p for p in problems if p.set_letter.upper() == s]
    answers = [a for a in answers if a.set_letter.upper() == s]

    by_qid_problem: Dict[str, QuestionProblem] = {}
    for p in problems:
        by_qid_problem[p.qid] = p

    by_qid_answer: Dict[str, QuestionAnswer] = {}
    for a in answers:
        by_qid_answer[a.qid] = a

    all_qids = set(by_qid_problem.keys()) | set(by_qid_answer.keys())
    ordered_qids = sort_qids_for_set(s, list(all_qids))

    merged: List[dict] = []
    for qid in ordered_qids:
        p = by_qid_problem.get(qid)
        a = by_qid_answer.get(qid)

        if p is None:
            # 문제 없음 → 로그만 찍고 스킵
            print(f"[경고] {s} 세트 qid={qid} 에 해당하는 문제(Problem)가 없습니다.")
            continue

        if a is None:
            print(f"[경고] {s} 세트 qid={qid} 에 해당하는 정답(Answer)가 없습니다. answer/explanation은 빈 값으로 넣습니다.")

        # 표를 JSON-friendly 구조로 변환
        tables_payload = []
        for t in p.tables:
            tables_payload.append(
                {
                    "page": t.page,
                    "bbox": list(t.bbox),
                    "rows": t.rows,
                }
            )

        item = {
            "set_letter": s,
            "qid": qid,
            "stem": p.stem,
            "choices": p.choices,
            "answer": a.answer if a is not None else "",
            "explanation": a.explanation if a is not None else "",
            "tables": tables_payload,
        }
        merged.append(item)

    return merged


def export_set_to_json(set_letter: str) -> None:
    """
    한 세트(A/B/C/D)에 대해:
        1. 문제 PDF + 정답 PDF 파싱
        2. 병합
        3. data/istqb_{set_letter}.json 으로 저장
    """
    s = set_letter.upper()
    if s not in ("A", "B", "C", "D"):
        raise ValueError(f"지원하지 않는 세트: {set_letter}")

    # 세트별 파일명 매핑 사용
    if s not in FILE_NAME_MAP:
        raise ValueError(f"{s} 세트에 대한 파일명 매핑이 정의되어 있지 않습니다.")

    names = FILE_NAME_MAP[s]
    problem_pdf = DATA_DIR / names["problem"]
    answer_pdf = DATA_DIR / names["answer"]

    if not problem_pdf.exists():
        raise FileNotFoundError(problem_pdf)
    if not answer_pdf.exists():
        raise FileNotFoundError(answer_pdf)

    print(f"== {s} 세트 문제 파싱: {problem_pdf.name}")
    problems = parse_problem_pdf(problem_pdf, s)
    print(f"== {s} 세트 정답 파싱: {answer_pdf.name}")
    answers = parse_answer_pdf(answer_pdf, s)

    print(f"{s} 세트 문제 개수: {len(problems)}")
    print(f"{s} 세트 정답 개수: {len(answers)}")

    merged = merge_problems_answers(s, problems, answers)
    print(f"{s} 세트 병합 결과 개수: {len(merged)}")

    out_path = DATA_DIR / f"istqb_{s}.json"
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, indent=2)

    print(f"{s} 세트 JSON 저장 완료: {out_path}")


def main():
    import sys

    if len(sys.argv) < 2:
        # 인자가 없으면 ALL
        targets = ["A", "B", "C", "D"]
    else:
        arg = sys.argv[1].upper()
        if arg == "ALL":
            targets = ["A", "B", "C", "D"]
        else:
            targets = [arg]

    for s in targets:
        export_set_to_json(s)


if __name__ == "__main__":
    main()
