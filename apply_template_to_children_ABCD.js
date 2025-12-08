// apply_template_to_children_ABCD.js
// 페이지 내용 수정 프로토타입 버전

import 'dotenv/config';
import { Client } from '@notionhq/client';

const notion = new Client({ auth: process.env.NOTION_API_KEY });

const DATABASE_ID = process.env.NOTION_ISTQB_QUIZ_DB_ID; // ISTQB-FL 문제 DB
const TARGET_PARENT_TITLES = ['A', 'B', 'C', 'D']; // 상위 "문제" 값

if (!process.env.NOTION_API_KEY) {
  throw new Error('NOTION_API_KEY 가 .env 에 설정되어 있지 않습니다.');
}
if (!DATABASE_ID) {
  throw new Error('NOTION_ISTQB_DB_ID 가 .env 에 설정되어 있지 않습니다.');
}

// 1) Database → data_source_id (v5 / 2025-09-03에서 필요)
async function getDataSourceId() {
  const db = await notion.databases.retrieve({
    database_id: DATABASE_ID,
  });

  const dataSources = db.data_sources;

  if (!Array.isArray(dataSources) || dataSources.length === 0) {
    throw new Error('해당 Database에 data source가 없습니다.');
  }

  // 지금은 싱글 data source라고 가정
  return dataSources[0].id;
}

// 2) 템플릿 블록 구성
function buildTemplateBlocks() {
  const blocks = [];

  // ### 문제
  blocks.push({
    object: 'block',
    type: 'heading_3',
    heading_3: {
      rich_text: [{ type: 'text', text: { content: '문제' } }],
    },
  });

  // - (bulleted list)
  blocks.push({
    object: 'block',
    type: 'bulleted_list_item',
    bulleted_list_item: {
      rich_text: [{ type: 'text', text: { content: '' } }],
    },
  });

  // ---
  blocks.push({
    object: 'block',
    type: 'divider',
    divider: {},
  });

  // ### 문항
  blocks.push({
    object: 'block',
    type: 'heading_3',
    heading_3: {
      rich_text: [{ type: 'text', text: { content: '문항' } }],
    },
  });

  // 1~4 (numbered list)
  for (let i = 0; i < 4; i++) {
    blocks.push({
      object: 'block',
      type: 'numbered_list_item',
      numbered_list_item: {
        rich_text: [{ type: 'text', text: { content: '' } }],
      },
    });
  }

  // ---
  blocks.push({
    object: 'block',
    type: 'divider',
    divider: {},
  });

  // ### 정답 (토글 + 내부에 numbered list)
  blocks.push({
    object: 'block',
    type: 'heading_3',
    heading_3: {
      rich_text: [{ type: 'text', text: { content: '정답' } }],
      is_toggleable: true,
      children: [
        // 정답 1~4
        ...Array.from({ length: 4 }).map(() => ({
          object: 'block',
          type: 'numbered_list_item',
          numbered_list_item: {
            rich_text: [{ type: 'text', text: { content: '' } }],
          },
        })),
      ],
    },
  });

  // ---
  blocks.push({
    object: 'block',
    type: 'divider',
    divider: {},
  });

  // ### 참조 (토글 + 내부에 quote)
  blocks.push({
    object: 'block',
    type: 'heading_3',
    heading_3: {
      rich_text: [{ type: 'text', text: { content: '참조' } }],
      is_toggleable: true,
      children: [
        {
          object: 'block',
          type: 'quote',
          quote: {
            rich_text: [{ type: 'text', text: { content: '' } }],
          },
        },
      ],
    },
  });

  return blocks;
}

// 3) "문제"가 A/B/C/D인 상위 페이지들 가져오기
async function getParentPages() {
  const dataSourceId = await getDataSourceId();
  const parents = [];
  let cursor;

  const titleFilters = TARGET_PARENT_TITLES.map((value) => ({
    property: '문제',
    title: {
      equals: value,
    },
  }));

  while (true) {
    const res = await notion.dataSources.query({
      data_source_id: dataSourceId,
      filter: {
        or: titleFilters,
      },
      start_cursor: cursor,
    });

    parents.push(...res.results);

    if (!res.has_more) break;
    cursor = res.next_cursor ?? undefined;
  }

  return parents;
}

// 4) 상위 페이지에서 "하위 항목" relation으로 child page ID 추출
function getChildPageIdsFromParent(page) {
  const relProp = page.properties['하위 항목'];

  if (!relProp || !Array.isArray(relProp.relation)) {
    return [];
  }

  return relProp.relation.map((r) => r.id);
}

// 5) 특정 child page의 기존 블록을 비우고 템플릿으로 교체
async function resetChildPageContent(pageId, templateBlocks) {
  // (1) 기존 블록들 조회 (여러 페이지일 수 있으니 cursor 루프)
  let cursor;
  const existingBlockIds = [];

  while (true) {
    const res = await notion.blocks.children.list({
      block_id: pageId,
      start_cursor: cursor,
    });

    for (const block of res.results) {
      if (!block.archived) {
        existingBlockIds.push(block.id);
      }
    }

    if (!res.has_more) break;
    cursor = res.next_cursor ?? undefined;
  }

  // (2) 기존 블록들 archive 처리 (사실상 삭제)
  for (const blockId of existingBlockIds) {
    await notion.blocks.update({
      block_id: blockId,
      archived: true,
    });
  }

  // (3) 템플릿 블록 추가
  await notion.blocks.children.append({
    block_id: pageId,
    children: templateBlocks,
  });
}

// 6) 메인: A/B/C/D 상위 페이지 → 각 하위 항목에 템플릿 적용
async function main() {
  console.log('상위 페이지(A/B/C/D) 조회 중...');

  const parents = await getParentPages();
  console.log(`찾은 상위 페이지 개수: ${parents.length}개`);

  const templateBlocks = buildTemplateBlocks();

  for (const parent of parents) {
    const titleProp = parent.properties['문제'];
    const titleText = Array.isArray(titleProp?.title)
      ? titleProp.title.map((t) => t.plain_text).join('')
      : '(제목 없음)';

    console.log(`\n상위 페이지 "${titleText}" 처리 중...`);

    const childIds = getChildPageIdsFromParent(parent);

    if (childIds.length === 0) {
      console.log(' - 하위 항목 없음, 스킵');
      continue;
    }

    console.log(` - 하위 항목 ${childIds.length}개`);

    for (const childId of childIds) {
      console.log(`   · child page ${childId} 템플릿 적용`);
      await resetChildPageContent(childId, templateBlocks);
    }
  }

  console.log('\n모든 하위 항목에 템플릿 적용 완료.');
}

main().catch((err) => {
  console.error('스크립트 실행 중 오류:');
  console.error(err.body ?? err);
  process.exit(1);
});
