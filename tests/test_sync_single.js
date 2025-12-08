// tests/test_sync_istqb.js
// 사용법 예:
//   node tests/test_sync_istqb.js A 1    -> A 세트 qid="1" (실제 페이지 A1)만 업데이트
//   node tests/test_sync_istqb.js B 23   -> B 세트 qid="23" (페이지 B23)만 업데이트

import 'dotenv/config';

import {
  loadSetJson,
  qidToPageTitle,
  getDataSourceIdForDatabase,
  fetchAllPagesForSet,
  buildTitleIndex,
  buildBlocksForQuestion,
  clearPageContent,
  notion,
  ISTQB_DATABASE_ID,
} from '../sync_istqb.js';

async function testSingleQuestion() {
  const setLetter = (process.argv[2] || 'A').toUpperCase();
  const rawQid = process.argv[3] || '14';

  if (!['A', 'B', 'C', 'D'].includes(setLetter)) {
    throw new Error(`세트는 A/B/C/D 중 하나여야 합니다. (입력: ${setLetter})`);
  }

  // 1) JSON에서 해당 qid 문제 찾기
  const items = loadSetJson(setLetter);
  const q = items.find((item) => item.qid === rawQid);

  if (!q) {
    throw new Error(
      `${setLetter} 세트 JSON에서 qid="${rawQid}" 문제를 찾지 못했습니다.`,
    );
  }

  console.log(
    `[정보] 세트=${setLetter}, qid=${q.qid}, stem 앞부분="${(q.stem || '').slice(
      0,
      30,
    )}..."`,
  );

  // 2) 이 qid가 매핑되는 노션 페이지 제목 계산 (A1, A41, B23 같은 것)
  const expectedTitle = qidToPageTitle(setLetter, q.qid);
  console.log(`[정보] 예상 페이지 제목: ${expectedTitle}`);

  // 3) DB에 연결된 data source에서 해당 세트(A/B/C/D) 페이지들 가져오기
  const dataSourceId = await getDataSourceIdForDatabase(ISTQB_DATABASE_ID);
  const pages = await fetchAllPagesForSet(dataSourceId, setLetter);
  const titleIndex = buildTitleIndex(pages);

  const pageId = titleIndex[expectedTitle];
  if (!pageId) {
    throw new Error(
      `${setLetter} 세트에서 제목 "${expectedTitle}" 인 페이지를 찾지 못했습니다.`,
    );
  }

  console.log(`[정보] 대상 페이지 ID: ${pageId}`);

  // 4) 기존 페이지 내용 삭제
  console.log('[정보] 기존 페이지 콘텐츠 삭제 중...');
  await clearPageContent(pageId);

  // 5) 이 문제 하나에 대한 블록 트리 생성
  const blocks = buildBlocksForQuestion(q);

  // 6) 노션에 children.append로 반영
  console.log('[정보] 노션에 블록 추가 중...');
  await notion.blocks.children.append({
    block_id: pageId,
    children: blocks,
  });

  console.log(
    `[완료] ${setLetter} 세트 qid=${q.qid} -> 페이지 "${expectedTitle}" 업데이트 완료`,
  );
}

testSingleQuestion().catch((err) => {
  console.error('[에러]', err);
  process.exit(1);
});
