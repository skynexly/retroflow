/**
 * 一次性校验：js/store.js 里的出厂锚点默认是否与导出的锚点包一致。
 * 也可用来核对坐标精度有没有在誊抄时被改动。
 *
 * 用法：node scripts/verify-anchor-defaults.js <导出包.json>
 * 导出包缺省时只做「三间屋子的条数与合计」自检。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STORE = path.join(ROOT, 'js', 'store.js');
const src = fs.readFileSync(STORE, 'utf8');

// 从源码里捞出默认块，避免 require（会执行整个 Store 初始化）
const start = src.indexOf('const SPACE_ANCHOR_DEFAULTS = {');
if (start < 0) {
  console.error('✗ 源码里找不到 SPACE_ANCHOR_DEFAULTS');
  process.exit(1);
}
// 找到与之配对的收尾大括号
let depth = 0;
let end = -1;
for (let i = start; i < src.length; i += 1) {
  const ch = src[i];
  if (ch === '{') depth += 1;
  else if (ch === '}') {
    depth -= 1;
    if (depth === 0) { end = i + 1; break; }
  }
}
if (end < 0) {
  console.error('✗ 默认块大括号不配对');
  process.exit(1);
}

// eval 这段纯字面量对象（无外部引用，安全）
const block = src.slice(src.indexOf('{', start), end);
const SPACE_ANCHOR_DEFAULTS = eval('(' + block + ')');

const FIELDS = ['anchors', 'entryAnchors', 'bathroomAnchors'];
const ZH = { anchors: '卧室', entryAnchors: '入户厅', bathroomAnchors: '盥洗室' };

let totalAnchors = 0;
FIELDS.forEach((f) => {
  const list = SPACE_ANCHOR_DEFAULTS[f];
  if (!Array.isArray(list)) {
    console.error('✗ 字段缺失或不是数组：' + f);
    process.exit(1);
  }
  list.forEach((a, i) => {
    const okShape = a && typeof a === 'object'
      && typeof a.id === 'string' && a.id
      && typeof a.name === 'string' && a.name
      && Number.isFinite(a.x) && a.x >= 0 && a.x <= 1
      && Number.isFinite(a.y) && a.y >= 0 && a.y <= 1;
    if (!okShape) {
      console.error('✗ ' + ZH[f] + ' 第 ' + (i + 1) + ' 条形状不对：' + JSON.stringify(a));
      process.exit(1);
    }
  });
  // id 唯一性
  const ids = new Set(list.map((a) => a.id));
  if (ids.size !== list.length) {
    console.error('✗ ' + ZH[f] + ' 里有重复 id');
    process.exit(1);
  }
  totalAnchors += list.length;
  console.log('  ' + ZH[f] + '：' + list.length + ' 个');
});
console.log('  合计：' + totalAnchors + ' 个');

const pkgPath = process.argv[2];
if (!pkgPath) {
  console.log('✓ 形状与坐标范围自检通过（未提供导出包，跳过逐条比对）');
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
if (pkg.kind !== 'retro-space-anchors') {
  console.error('✗ 不是锚点导出包');
  process.exit(1);
}

// 导出包按房间 id 分组，源码按 storeField 分组
const PAIRS = [
  ['bedroom', 'anchors', '卧室'],
  ['entry', 'entryAnchors', '入户厅'],
  ['bathroom', 'bathroomAnchors', '盥洗室']
];

let diff = 0;
PAIRS.forEach(([roomId, field, zh]) => {
  const a = (pkg.rooms && pkg.rooms[roomId]) || [];
  const b = SPACE_ANCHOR_DEFAULTS[field];
  if (a.length !== b.length) {
    console.error('✗ ' + zh + ' 条数不符：包 ' + a.length + ' / 源码 ' + b.length);
    diff += 1;
    return;
  }
  a.forEach((item, i) => {
    const mine = b[i];
    const same = item.id === mine.id
      && item.name === mine.name
      && Math.abs(item.x - mine.x) < 1e-6
      && Math.abs(item.y - mine.y) < 1e-6;
    if (!same) {
      diff += 1;
      console.error('✗ ' + zh + ' 第 ' + (i + 1) + ' 条不一致');
      console.error('   包：  ' + JSON.stringify(item));
      console.error('   源码：' + JSON.stringify(mine));
    }
  });
});

if (diff) {
  console.error('✗ 有 ' + diff + ' 处与导出包不一致');
  process.exit(1);
}
console.log('✓ 三间屋子逐条与导出包完全一致（id / name / x / y）');
