// notion-smoke.js
// 예상 결과: databases keys: [ 'list', 'retrieve', 'query' ]
// 실제 결과: databases keys: [ 'retrieve', 'create', 'update' ]
import 'dotenv/config';
import { Client } from '@notionhq/client';

const notion = new Client({ auth: process.env.NOTION_API_KEY });

console.log('typeof notion:', typeof notion);
console.log('databases keys:', Object.keys(notion.databases || {}));

(async () => {
  try {
    const res = await notion.databases.list();
    console.log('databases.list OK, count:', res.results.length);
  } catch (e) {
    console.error('databases.list error:', e.body ?? e);
  }
})();
