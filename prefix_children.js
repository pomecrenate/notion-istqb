// prefix_children.js

// 1. .env 로드
import 'dotenv/config';

// 2. Notion 클라이언트 불러오기
import { Client } from '@notionhq/client';

// 3. 클라이언트 생성
const notion = new Client({ auth: process.env.NOTION_API_KEY });

// 페이지 ID (URL에서 따온 값)
const PARENT_PAGE_ID = '2c16b782d11d80f6b6d6c7e0f0061b63'; // 페이지 ID
const DATABASE_ID = process.env.NOTION_ISTQB_QUIZ_DB_ID; // DB ID

// 기본 검증
if (!process.env.NOTION_API_KEY) {
  throw new Error(
    'NOTION_API_KEY 가 설정되어 있지 않습니다. .env 파일을 확인하세요.'
  );
}

if (!DATABASE_ID) {
  throw new Error(
    'NOTION_ISTQB_DB_ID 가 설정되어 있지 않습니다. .env 파일을 확인하세요.'
  );
}

// 데이터소스 아이디 추출
async function getDataSourceId() {
  const database = await notion.databases.retrieve({
    database_id: DATABASE_ID,
  });

  const dataSources = database.data_sources;

  if (!Array.isArray(dataSources) || dataSources.length === 0) {
    throw new Error('해당 Database에 data source가 없습니다.');
  }

  // 지금 ISTQB DB는 싱글 소스일 거라 0번만 쓰면 됨.
  // 나중에 여러 data source 쓰게 되면 name으로 골라 쓰는 로직 추가.
  return dataSources[0].id;
}

// 페이지에 속한 하위 항목 페이지 목록 생성
async function getAllChildrenPages() {
  const allResults = [];
  const dataSourceId = await getDataSourceId();
  let cursor = undefined;

  while (true) {
    const res = await notion.dataSources.query({
      data_source_id: dataSourceId,
      filter: {
        property: '상위 항목', // DB 속성 이름
        relation: {
          contains: PARENT_PAGE_ID, // 페이지를 가리키는 row만
        },
      },
      start_cursor: cursor,
    });

    allResults.push(...res.results);

    if (!res.has_more) break;
    cursor = res.next_cursor;
  }

  return allResults;
}

// 메인 로직
async function main() {
  console.log('페이지 정보 가져오는 중...');
  /*
  // 페이지에 속한 하위 항목 아이디 목록 생성
  // 1) 페이지 정보 조회
  const parent = await notion.pages.retrieve({
    page_id: PARENT_PAGE_ID,
  });

  // 2) 하위 항목 relation 읽기
  const childrenRelation = parent.properties['하위 항목'];

  if (!childrenRelation) {
    throw new Error('페이지에 "하위 항목" 속성이 없습니다.');
  }

  // Notion 공식 API에선 relation 값이 { relation: [{ id: ... }, ...] } 형태
  // 문제점:
  // Notion 공식 REST API에서 relation/rollup 같은 복수 값 속성은
  // relation: [...] 배열을 최대 25개까지만 주고,
  // 추가로 더 있으면 has_more: true + next_cursor 같은 식으로 페이징을 탄다.
  // 그런데 pages.retrieve만 쓰고 has_more 처리를 안 하면
  // 앞 25개만 보이고
  // 뒤 15개는 완전히 무시된다.
  const relationArray = childrenRelation.relation;

  if (!Array.isArray(relationArray) || relationArray.length === 0) {
    console.log('하위 항목이 없습니다. 종료합니다.');
    return;
  }

  console.log(`하위 항목 개수: ${relationArray.length}개`);
  */
  const childrenPages = await getAllChildrenPages();
  console.log(`쿼리된 하위 항목 개수: ${childrenPages.length}개`);

  // 3) 각 하위 페이지에 대해 접두사 붙이기
  /*
  for (const rel of relationArray) {
  */
  for (const page of childrenPages) {
    // 3-1) 하위 페이지 정보 조회
    /*
    const childId = rel.id;

    const childPage = await notion.pages.retrieve({
      page_id: childId,
    });
    */
    const pageId = page.id;

    // "문제" 속성이 title이라고 가정
    /*
    const problemProp = childPage.properties['문제'];

    if (!problemProp || !Array.isArray(problemProp.title)) {
      console.warn(
        `페이지 ${childId} 에 "문제" title 속성이 없습니다. 건너뜁니다.`
      );
      continue;
    }
    */
    const problemProp = page.properties['문제'];

    if (!problemProp || problemProp.type !== 'title') {
      console.warn(
        `페이지 ${pageId} 에 "문제" title 속성이 없습니다. 건너뜁니다.`
      );
      continue;
    }

    const oldTitle = problemProp.title.map((t) => t.plain_text).join('');

    // 이미 붙이려는 접두사로 시작하면 두 번 붙이지 않음
    if (oldTitle.startsWith('D')) {
      console.log(`이미 접두사가 있음: "${oldTitle}" → 변경 없음`);
      continue;
    }

    // 여기서 원하는 형식 결정: C1 / C-1 등
    const newTitle = `D${oldTitle}`; // C1, C2, ...
    // const newTitle = `C-${oldTitle}`;   // C-1, C-2, ... 로 바꾸고 싶으면 이 줄로 교체

    console.log(`"${oldTitle}" → "${newTitle}" 로 업데이트 중...`);

    // 3-2) 페이지 업데이트
    await notion.pages.update({
      /*
      page_id: childId,
      */
      page_id: pageId,
      properties: {
        문제: {
          title: [
            {
              text: {
                content: newTitle,
              },
            },
          ],
        },
      },
    });
  }

  console.log('모든 하위 항목에 대한 접두사 처리 완료.');
}

// 실행
main().catch((err) => {
  console.error('스크립트 실행 중 오류 발생:');
  console.error(err.body ?? err);
  process.exit(1);
});
