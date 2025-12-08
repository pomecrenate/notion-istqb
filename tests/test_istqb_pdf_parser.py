# tests/test_istqb_pdf_parser.py
import sys

import re

from pathlib import Path

# 현재 파일 기준으로 프로젝트 루트 경로 계산
CURRENT_DIR = Path(__file__).resolve().parent
ROOT_DIR = CURRENT_DIR.parent

# 루트 경로를 sys.path에 추가해서 istqb_pdf_parser.py를 찾을 수 있게 함
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import pytest

from istqb_pdf_parser import parse_problem_pdf, parse_answer_pdf


DATA_DIR = ROOT_DIR / "data"


def _require(path: Path) -> Path:
    """테스트용 PDF가 없으면 테스트를 스킵."""
    if not path.exists():
        pytest.skip(f"테스트 PDF가 없습니다: {path}")
    return path


def test_parse_a_problems_basic():
    pdf = _require(DATA_DIR / "ISTQB_FL_v4.0_샘플문제_A_v1.7_한글_v1.0.pdf")

    questions = parse_problem_pdf(pdf, "A")

    # 1~40 + A1~A26 = 66문제
    assert len(questions) == 66

    q1 = questions[0]
    assert q1.qid == "1"
    # 지문 일부가 제대로 들어왔는지 스팟 체크
    assert "유효한 테스트 목적인" in q1.stem

    # 선택지는 4개 또는 5개
    assert 4 <= len(q1.choices) <= 5

    # 각 선택지가 a.~e. 로 시작하는지 확인
    for ch in q1.choices:
        assert re.match(r'^[a-e]\.\s', ch)

    # c 보기 내용 스팟 체크 (인덱스는 0~4 중 어디든 될 수 있어, label로 찾는 게 안전)
    c_choices = [c for c in q1.choices if c.startswith("c.")]
    assert any("테스트 대상의" in c for c in c_choices)


def test_parse_a_answers_basic():
    pdf = _require(DATA_DIR / "ISTQB_FL_v4.0_샘플문제_A_v1.7_정답과_해설_한글_v1.0.pdf")

    answers = parse_answer_pdf(pdf, "A")

    # 1~40 + A1~A26 = 66문제
    assert len(answers) == 66

    a1 = next(a for a in answers if a.qid == "1")
    assert a1.answer == "c"
    # 해설 텍스트도 어느 정도 정상적으로 파싱됐는지 스팟 체크
    assert "테스팅은 결함과 장애를 찾아서 리스크 수준을 줄이고" in a1.explanation

    # 마지막 추가 문제 하나도 확인 (A26)
    a26 = next(a for a in answers if a.qid == "A26")
    assert a26.answer == "b"
    assert "비즈니스 담당자는 이 정보에 아무런 관심이 없습니다" in a26.explanation
