// sync_istqb.js
// JSON(istqb_A/B/C/D.json)을 읽어 노션 ISTQB 퀴즈 DB 페이지 내용으로 채우는 스크립트

import 'dotenv/config';
import { Client } from '@notionhq/client';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// -------------------- 기본 설정 --------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, 'data');

const notion = new Client({
  auth: process.env.NOTION_API_KEY,
});

const ISTQB_DATABASE_ID = process.env.NOTION_ISTQB_QUIZ_DB_ID;
if (!ISTQB_DATABASE_ID) {
  throw new Error('NOTION_ISTQB_QUIZ_DB_ID가 .env에 설정되어 있지 않습니다.');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// -------------------- JSON 로드 --------------------

/**
 * data/istqb_X.json 한 세트를 읽어온다.
 * @param {"A"|"B"|"C"|"D"} setLetter
 */
function loadSetJson(setLetter) {
  const filePath = path.join(DATA_DIR, `istqb_${setLetter}.json`);
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

// -------------------- qid -> 페이지 제목 매핑 --------------------

function mapAQidToTitle(qid) {
  if (/^\d+$/.test(qid)) {
    const num = Number(qid);
    if (num < 1 || num > 40) {
      throw new Error(`A 세트 숫자 qid 범위 초과: ${qid}`);
    }
    return `A${num}`;
  }

  const m = qid.match(/^A(\d+)$/);
  if (!m) {
    throw new Error(`A 세트에서 예상하지 못한 qid: ${qid}`);
  }

  const aNum = Number(m[1]); // 1~26
  const idx = 40 + aNum; // 41~66
  return `A${idx}`;
}

function mapBCDQidToTitle(setLetter, qid) {
  if (!/^\d+$/.test(qid)) {
    throw new Error(`${setLetter} 세트에서 숫자가 아닌 qid: ${qid}`);
  }
  const num = Number(qid);
  if (num < 1 || num > 40) {
    throw new Error(`${setLetter} 세트 qid 범위 초과: ${qid}`);
  }
  return `${setLetter}${num}`;
}

function qidToPageTitle(setLetter, qid) {
  switch (setLetter) {
    case 'A':
      return mapAQidToTitle(qid);
    case 'B':
    case 'C':
    case 'D':
      return mapBCDQidToTitle(setLetter, qid);
    default:
      throw new Error(`알 수 없는 세트: ${setLetter}`);
  }
}

// -------------------- Notion 조회 유틸 --------------------

async function getDataSourceIdForDatabase(databaseId) {
  const db = await notion.databases.retrieve({ database_id: databaseId });
  const dataSources = db.data_sources;
  if (!dataSources || dataSources.length === 0) {
    throw new Error('해당 데이터베이스에 연결된 data source가 없습니다.');
  }
  return dataSources[0].id;
}

/**
 * 해당 DB의 전체 페이지 중에서, 제목이 세트 문자(A/B/C/D)로 시작하는 페이지만 가져온다.
 */
async function fetchAllPagesForSet(dataSourceId, setLetter) {
  const pages = [];
  let cursor = undefined;

  while (true) {
    const resp = await notion.dataSources.query({
      data_source_id: dataSourceId,
      page_size: 100,
      start_cursor: cursor,
    });

    pages.push(...resp.results);
    if (!resp.has_more || !resp.next_cursor) break;
    cursor = resp.next_cursor;
  }

  return pages.filter((page) => {
    const title = getTitleFromPage(page);
    return title && title.startsWith(setLetter);
  });
}

/**
 * '문제' 속성이 title 타입인 페이지의 제목 텍스트를 가져온다.
 */
function getTitleFromPage(page) {
  const props = page.properties || {};
  const titleProp = props['문제'];

  if (!titleProp || titleProp.type !== 'title') {
    return '';
  }

  return (titleProp.title || [])
    .map((t) => t.plain_text || '')
    .join('')
    .trim();
}

/**
 * 페이지 배열에서 "제목 텍스트 -> page_id" 인덱스를 만든다.
 */
function buildTitleIndex(pages) {
  const index = {};
  for (const page of pages) {
    const title = getTitleFromPage(page);
    if (!title) continue;
    index[title] = page.id;
  }
  return index;
}

// -------------------- 페이지 컨텐츠 유틸 --------------------

async function listAllChildren(blockId) {
  const all = [];
  let cursor = undefined;

  while (true) {
    const resp = await notion.blocks.children.list({
      block_id: blockId,
      page_size: 100,
      start_cursor: cursor,
    });
    all.push(...resp.results);
    if (!resp.has_more || !resp.next_cursor) break;
    cursor = resp.next_cursor;
  }

  return all;
}

async function clearPageContent(pageId) {
  const children = await listAllChildren(pageId);
  for (const child of children) {
    await notion.blocks.delete({ block_id: child.id });
    await sleep(80);
  }
}

// -------------------- 블록 구성 유틸 --------------------

const normalizeChoiceText = (choice) => (choice || '').trim();
const normalizeText = (s) => (s || '').replace(/\s+/g, ' ').trim();

/**
 * QuestionTable JSON을 Notion table 블록으로 변환
 * tbl: { page, bbox, rows }
 */
function buildTableBlock(tbl) {
  const rows = tbl.rows || [];
  const tableWidth = rows.length ? rows[0].length : 0;

  const tableRowBlocks = rows.map((row) => ({
    object: 'block',
    type: 'table_row',
    table_row: {
      cells: row.map((cell) => [
        {
          type: 'text',
          text: { content: cell || '' },
        },
      ]),
    },
  }));

  return {
    object: 'block',
    type: 'table',
    table: {
      table_width: tableWidth,
      has_column_header: false,
      has_row_header: false,
      children: tableRowBlocks,
    },
  };
}

/**
 * stem + tables를 섞어서 [문단, 표, 문단, 표, ...] 블록 배열로 만든다.
 * - stem 안에서 표 행 텍스트가 나오는 줄을 만나면 그 위치에 표를 넣고 그 줄은 제거
 * - 한 표당 한 번만 삽입, 나머지 row 줄은 스킵
 */
function buildProblemSectionBlocks(q) {
  const blocks = [];

  const stem = q.stem || '';
  const lines = stem.split(/\r?\n/);
  const tables = q.tables || [];

  const tableInfos = tables.map((tbl) => {
    const rowTexts = [];
    (tbl.rows || []).forEach((row) => {
      const joined = (row || [])
        .map((c) => (c || '').trim())
        .filter(Boolean)
        .join(' ');
      const norm = normalizeText(joined);
      if (norm) rowTexts.push(norm);
    });
    return {
      tbl,
      rowTexts,
      emitted: false,
    };
  });

  let paragraphBuffer = [];

  const flushParagraph = () => {
    const text = paragraphBuffer.join('\n').trim();
    paragraphBuffer = [];
    if (!text) return;

    blocks.push({
      object: 'block',
      type: 'paragraph',
      paragraph: {
        rich_text: [
          {
            type: 'text',
            text: { content: text },
          },
        ],
        color: 'default',
      },
    });
  };

  for (const rawLine of lines) {
    const line = rawLine;
    const normLine = normalizeText(line);

    if (!normLine) {
      // 빈 줄은 문단 구분용
      paragraphBuffer.push('');
      continue;
    }

    // 아직 삽입되지 않은 표의 row 텍스트와 매칭되는 줄인지 검사
    let matchedInfo = null;
    for (const info of tableInfos) {
      if (
        info.rowTexts.some(
          (rowText) =>
            rowText &&
            (normLine.includes(rowText) || rowText.includes(normLine)) // 라인이 더 짧은 경우도 커버
        )
      ) {
        matchedInfo = info;
        break;
      }
    }

    if (matchedInfo) {
      // 이 줄은 항상 지문에 남기지 않는다.
      // 단, 아직 표를 삽입하지 않았다면 이 위치에서 한 번만 넣는다.
      if (!matchedInfo.emitted) {
        flushParagraph();
        blocks.push(buildTableBlock(matchedInfo.tbl));
        matchedInfo.emitted = true;
      }
      continue; // 줄 자체는 skip
    }

    // 표와 무관한 일반 텍스트 줄
    paragraphBuffer.push(line);
  }

  // 마지막 문단 flush
  flushParagraph();

  // 혹시 아직 삽입되지 않은 표가 있다면 맨 끝에 붙인다
  for (const info of tableInfos) {
    if (!info.emitted) {
      blocks.push(buildTableBlock(info.tbl));
      info.emitted = true;
    }
  }

  return blocks;
}

/**
 * 한 문제(JSON item)에 대응하는 노션 블록 트리 생성
 *
 * ### 문제
 * [지문 + 표(interleave)]
 * ---
 * ### 문항
 * a. ...
 * b. ...
 * ---
 * ### 정답과 해설 (toggle)
 *   정답: c
 *   ---
 *   [해설]
 */
function buildBlocksForQuestion(q) {
  const blocks = [];

  // ### 문제
  blocks.push({
    object: 'block',
    type: 'heading_3',
    heading_3: {
      rich_text: [
        {
          type: 'text',
          text: { content: '문제' },
        },
      ],
      color: 'default',
      is_toggleable: false,
    },
  });

  const problemBlocks = buildProblemSectionBlocks(q);
  if (problemBlocks.length > 0) {
    blocks.push(...problemBlocks);
  }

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
      rich_text: [
        {
          type: 'text',
          text: { content: '문항' },
        },
      ],
      color: 'default',
      is_toggleable: false,
    },
  });

  (q.choices || []).forEach((choice) => {
    const text = normalizeChoiceText(choice);
    if (!text) return;
    blocks.push({
      object: 'block',
      type: 'paragraph',
      paragraph: {
        rich_text: [
          {
            type: 'text',
            text: { content: text },
          },
        ],
        color: 'default',
      },
    });
  });

  // ---
  blocks.push({
    object: 'block',
    type: 'divider',
    divider: {},
  });

  // ### 정답과 해설 (toggle)
  const answerChildren = [];

  const answerLabel = (q.answer || '').trim();
  if (answerLabel) {
    answerChildren.push({
      object: 'block',
      type: 'paragraph',
      paragraph: {
        rich_text: [
          {
            type: 'text',
            text: { content: `정답: ${answerLabel}` },
          },
        ],
        color: 'default',
      },
    });
  }

  // ---
  answerChildren.push({
    object: 'block',
    type: 'divider',
    divider: {},
  });

  const expl = (q.explanation || '').trim();
  if (expl) {
    answerChildren.push({
      object: 'block',
      type: 'paragraph',
      paragraph: {
        rich_text: [
          {
            type: 'text',
            text: { content: expl },
          },
        ],
        color: 'default',
      },
    });
  }

  blocks.push({
    object: 'block',
    type: 'heading_3',
    heading_3: {
      rich_text: [
        {
          type: 'text',
          text: { content: '정답과 해설' },
        },
      ],
      color: 'default',
      is_toggleable: true,
      children: answerChildren,
    },
  });

  return blocks;
}

// -------------------- 세트 동기화 --------------------

async function syncSet(setLetter) {
  const s = setLetter.toUpperCase();
  if (!['A', 'B', 'C', 'D'].includes(s)) {
    throw new Error(`지원하지 않는 세트: ${setLetter}`);
  }

  console.log(`=== ${s} 세트 동기화 시작 ===`);

  const dataSourceId = await getDataSourceIdForDatabase(ISTQB_DATABASE_ID);
  const pages = await fetchAllPagesForSet(dataSourceId, s);
  const titleIndex = buildTitleIndex(pages);

  const items = loadSetJson(s);
  console.log(`${s} 세트 JSON 문제 수: ${items.length}`);
  console.log(`${s} 세트 Notion 페이지 수: ${Object.keys(titleIndex).length}`);

  for (const q of items) {
    const expectedTitle = qidToPageTitle(s, q.qid);
    const pageId = titleIndex[expectedTitle];

    if (!pageId) {
      console.warn(
        `[경고] ${s} 세트 qid=${q.qid} 에 대응하는 페이지 제목 '${expectedTitle}' 를 찾지 못했습니다.`
      );
      continue;
    }

    console.log(
      `- ${s} 세트 qid=${q.qid} -> 페이지 '${expectedTitle}' 업데이트`
    );

    await clearPageContent(pageId);
    const blocks = buildBlocksForQuestion(q);

    await notion.blocks.children.append({
      block_id: pageId,
      children: blocks,
    });

    await sleep(150);
  }

  console.log(`=== ${s} 세트 동기화 완료 ===`);
}

// -------------------- 엔트리 포인트 --------------------

async function main() {
  const arg = (process.argv[2] || 'ALL').toUpperCase();

  if (arg === 'ALL') {
    await syncSet('A');
    await syncSet('B');
    await syncSet('C');
    await syncSet('D');
  } else {
    await syncSet(arg);
  }
}

// 이 파일을 직접 실행할 때만 main() 호출
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export {
  loadSetJson,
  qidToPageTitle,
  getDataSourceIdForDatabase,
  fetchAllPagesForSet,
  buildTitleIndex,
  buildBlocksForQuestion,
  clearPageContent,
  notion,
  ISTQB_DATABASE_ID,
};
