/**
 * ============================================================
 * 溯流空间 · 房间舞台 (Retro Space - Room Stage)
 * ------------------------------------------------------------
 * 第一步只做三层：房间背景图、左右整页平移、上下纯黑帘。
 * 家具热点、助手掌舱等后续步骤都挂在这一层舞台之上，本模块不预埋空壳。
 *
 * 几何约定（与 css/style.css 的「溯流空间 · 房间舞台」段严格对应）：
 *   图片按高度铺满 stage，宽度 = 100vw / --rs-visible。
 *   --rs-visible = 0.6 时，一页露出图片宽度的 60%，可平移量 = 图片宽的 40%。
 *   因此只有两态：左端 0、右端 -(图片宽 - 视口宽)。位移只写 CSS 变量
 *   --rs-x（像素），动画全部交给 CSS transition，JS 不逐帧驱动。
 *
 * 与项目惯例保持一致：
 *   开合沿用 .app-fullscreen-page 的 .active + body.page-active，并压入
 *   history 条目，让系统手势返回 / 物理返回键能逐级退出（参照 gallery-app.js）。
 * ============================================================
 */
(function () {
  'use strict';

  const PAGE_HASH = '#retro-space';
  const PAGE_ID = 'retroSpace';

  /** 长按判定：按住这么久才进拖动，短按算点击（改名与描述） */
  const ANCHOR_LONG_PRESS_MS = 350;
  /** 按下的手抖阈值：位移超过这个值就不当点击 */
  const ANCHOR_PRESS_SLOP = 8;
  /** 名字长度上限：锚点标签只放一行，太长会盖住家具 */
  const ANCHOR_NAME_MAX = 12;
  /** 描述长度上限：给用户看、也给 AI 当上下文，写得下颜色材质触感就够 */
  const ANCHOR_DESC_MAX = 100;

  /**
   * 换房暗场的单程时长，必须与 CSS 的 --rs-fade-duration 对齐。
   * 换房不做平移：淡出 → 换图 → 淡入，两程各 0.18s，
   * 全程不到 0.4s，手指点完几乎立刻看见新房间。
   * JS 只负责「什么时候换图」，渐变本身全交给 CSS 过渡。
   */
  const ROOM_FADE_MS = 180;
  /**
   * 新房间图片的就绪等待上限。
   * 换图之后要等新图真能画出来才淡入，否则第一次进盥洗室会先闪一下白底；
   * 但图片要是坏了、或者载入卡住，也不能让人永远停在黑里，所以给这条上限兜底。
   */
  const ROOM_PHOTO_WAIT_MS = 1200;

  /**
   * 锚点导出包的格式标识与结构版本。
   * kind 用来在导入时把「家具锚点包」和溯流其它备份包区分开 —— 
   * 项目里所有导入包都靠这个字段自识别，不靠文件名。
   * version 记的是 anchors 字段的结构版本（与包结构版本 ANCHOR_PKG_VERSION 不是一回事）：
   * 锚点字段现在是 id/name/desc/x/y，desc 缺省补空串，老包照旧能读。
   * 将来给锚点加字段（缩放、朝向等）时递增，老包靠它就能走兼容补齐。
   */
  const ANCHOR_PKG_KIND = 'retro-space-anchors';
  /**
   * 包结构版本：2 = 多房间（rooms 按房间分组）。
   * v1 是单房间扁平 anchors 数组，导入时按「整包都属于卧室」兼容读入，
   * 老包因此不会失效；导出永远写 v2。
   */
  const ANCHOR_PKG_VERSION = 2;

  const STAIR_DIRS = ['up', 'down'];
  const STAIR_LABEL = { up: '往上', down: '往下' };
  const STAIR_PREFIX = 'retro-stair-';
  let FLOOR_DEFS = [];
  function roomsData() { return window.Store?.space?.rooms || {}; }
  function floorLevel(id) {
    if (typeof id !== 'string' || !/^[fb][1-9][0-9]*$/.test(id)) return NaN;
    const n = Number(id.slice(1));
    return Number.isSafeInteger(n) ? (id[0] === 'f' ? n - 1 : -n) : NaN;
  }
  function floorId(level) { return level < 0 ? 'b' + -level : 'f' + (level + 1); }
  function floorDef(id) {
    return { id, rows: 3, cols: 3, zh: id === 'f1' ? '一层' : (id[0] === 'b' ? '负' : '') + id.slice(1) + '层',
      en: (id[0] === 'b' ? 'BASEMENT ' : 'FLOOR ') + id.slice(1).padStart(2, '0') };
  }
  /* 楼层抬头的切层箭头：Material chevron 左右各一条，图标一律 SVG，不用字符半角 '<' */
  const FLOOR_ARROW_PREV_PATH = 'M15.41 16.59L10.83 12 15.41 7.41 14 6l-6 6 6 6 1.41-1.41z';
  const FLOOR_ARROW_NEXT_PATH = 'M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z';

  /**
   * 房间定义表 —— 多房间的唯一真源。
   * 一个房间 = 一张图 + 一份锚点存储键 + 一个楼层格位。
   * 加房间（比如未来的盥洗室）只做三件事：
   *   1. 这里加一项（id / 界面名 / 图片 / Store 路径 / 楼层与格位）
   *   2. js/store.js 的 PATH_MAP + data.space + 装载 + 路径表 + 备份枚举加同一个键
   *   3. js/data-vault.js 的 docKeys 加上同一个键
   * 其余逻辑（切图、切锚点、导入导出、房间名标注、空间布局页）全部自动跟随，不用改。
   */
  const BUILTIN_ROOM_DEFS = [
    {
      id: 'bedroom',
      zh: '卧室',
      en: 'BEDROOM',
      desc: '古典风情的卧室，拥有油画般的奢侈质感。木质地板、灰绿漆面墙，灯光为暖色调。',
      photo: 'assets/retro-space/room.webp',
      /* Store 路径：写盘用；右侧是 Store.space 里的字段名，读回用 */
      storePath: 'space.anchors',
      storeField: 'anchors',
      /* 空间布局：一层九宫格的 r2c2 —— 第二排正中 */
      floor: 'f1',
      grid: { r: 2, c: 2 }
    },
    {
      id: 'entry',
      zh: '入户厅',
      en: 'ENTRY HALL',
      desc: '连接多个房间，木质地板、灰绿漆面墙。',
      photo: 'assets/retro-space/entry.webp',
      storePath: 'space.entryAnchors',
      storeField: 'entryAnchors',
      /* 空间布局：一层九宫格的 r3c2 —— 第三排中间 */
      floor: 'f1',
      grid: { r: 3, c: 2 },
      /* 通道只在一端声明，另一端按实际相邻方向反查。 */
      links: [
        { to: 'bathroom', side: 'left' },
        { to: 'bedroom', side: 'up' }
      ]
    },
    {
      id: 'bathroom',
      zh: '盥洗室',
      en: 'BATHROOM',
      desc: '奢华的古典盥洗室，上白下红的瓷质墙砖，深灰色大理石地板。',
      photo: 'assets/retro-space/bathroom.webp',
      storePath: 'space.bathroomAnchors',
      storeField: 'bathroomAnchors',
      /* 空间布局：一层九宫格的 r3c1 —— 第三排左边 */
      floor: 'f1',
      grid: { r: 3, c: 1 }
    }
  ];
  const ROOM_FALLBACK_ID = 'bedroom';
  const CUSTOM_ROOM_PHOTO = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="black"/></svg>'
  );
  const OPPOSITE_SIDE = { up: 'down', down: 'up', left: 'right', right: 'left' };
  let ROOM_DEFS = BUILTIN_ROOM_DEFS.slice();

  function refreshRoomDefs() {
    const custom = [];
    const all = window.Store && window.Store.space && window.Store.space.rooms;
    const definitions = all && Array.isArray(all.custom) ? all.custom : [];
    // 兼容漏记楼层的旧快照：房间留在原格，不移到一层。
    const ids = new Set(['f1', ...(Array.isArray(all?.floors) ? all.floors : [])]);
    definitions.forEach((item) => {
      if (/^custom-[a-z0-9-]+$/.test(item?.id) && [item.grid?.r, item.grid?.c]
        .every((n) => Number.isInteger(n) && n >= 1 && n <= 3)) ids.add(item.floor);
    });
    FLOOR_DEFS = [...ids].filter((id) => Number.isFinite(floorLevel(id)))
      .sort((a, b) => floorLevel(b) - floorLevel(a)).map(floorDef);
    definitions.forEach((item) => {
      if (!item || !item.id || !item.grid || !Number.isInteger(item.grid.r) || !Number.isInteger(item.grid.c)) return;
      const floor = FLOOR_DEFS.find((f) => f.id === item.floor);
      const { r, c } = item.grid;
      if (!/^custom-[a-z0-9-]+$/.test(item.id) || !floor || r < 1 || c < 1 || r > floor.rows || c > floor.cols) return;
      if (BUILTIN_ROOM_DEFS.concat(custom).some((d) => d.id === item.id || (d.floor === floor.id && d.grid.r === r && d.grid.c === c))) return;
      custom.push({ id: item.id, grid: { r, c }, floor: floor.id, photo: CUSTOM_ROOM_PHOTO,
        zh: item.zh || '新房间', en: item.en || 'NEW ROOM', desc: item.desc || '', custom: true,
        links: Array.isArray(item.links) ? item.links.filter((link) => link && typeof link.to === 'string') : [] });
    });
    ROOM_DEFS = BUILTIN_ROOM_DEFS.map((def) => {
      const links = all?.builtinLinks?.[def.id];
      return Array.isArray(links) ? { ...def, links } : def;
    }).concat(custom);
  }
  refreshRoomDefs();

  let pageEl = null;
  let trackEl = null;
  let stageEl = null;
  let prevBtn = null;
  let nextBtn = null;
  let backBtn = null;
  let roomUpBtn = null;
  let roomArrowBtn = null;
  /* 房间名标注：与返回钮同一条安全区线，居中压在黑帘实黑段内 */
  let roomLabelZhEl = null;
  let roomLabelEnEl = null;

  /* 房间控制台（右侧磨砂抽屉） */
  let consoleEl = null;
  let consoleDrawerEl = null;
  let consoleCloseBtn = null;
  let consoleBodyEl = null;
  let menuBtn = null;
  let consoleTimer = 0;
  /** 侧栏开合态，与 .is-active 同步；popstate 靠它判断栈顶是不是侧栏 */
  let consoleOpen = false;

  /* 装修模式（抽屉内部的第二层视图，不是独立全屏页） */
  let decorBodyEl = null;
  let decorBackBtn = null;
  let decorAnchorRowBtn = null;
  /** 装修视图是否处于打开态 */
  let decorOpen = false;

  /* 空间布局（抽屉内部的第三层视图；点已解锁格看房间信息） */
  let layoutBodyEl = null;
  let layoutBackBtn = null;
  let layoutOpen = false;
  /* 布局页里被点选的房间 id；null = 未选。每次进布局页都重置为 null */
  let layoutFloorId = 'f1';
  let layoutSelectedId = null;
  /* 当前挂在九宫格下方的房间信息面板；null = 没有面板。
     选中态靠改 class 就地切换，不重建格子 —— 重建会让被点的格子
     在事件冒泡到抽屉遮罩时已脱离 DOM，遮罩的 contains 判定落空，
     整条侧栏会被误收起来。 */
  let layoutPanelEl = null;

  /* 装修预设（抽屉内第三层视图，与空间布局并列、互斥）：
     presetExpandedId 是当前展开那张卡的 id，null = 全部收起；
     presetDraft 是「新增」点开后的草稿，未点「存为预设」前不落盘、也绝不写进 Store。 */
  let presetBodyEl = null;
  let presetBackBtn = null;
  let presetAddBtn = null;
  let presetOpen = false;
  let presetExpandedId = null;
  let presetDraft = null;

  /* 锚点编辑态（真正的编辑发生在房间主页上，工具条随 stage 走） */
  let anchorBarEl = null;
  let anchorCountEl = null;
  let anchorTimer = 0;
  /** 锚点层：挂在 track 内、罩住图片的那一层，锚点都往它里面塞 */
  let anchorLayerEl = null;
  /**
   * 家具交互浮层（普通模式点锚点升起）。
   * 成员挂在 stage 内、锚点工具条之后，同为 z:3 但 DOM 更靠后。
   * anchorPanelOpen 只认状态位、不读 DOM，避免 0.28s 收场动画期间判错。
   */
  let anchorPanelEl = null;
  let anchorPanelNameEl = null;
  let anchorPanelStateEl = null;
  let anchorPanelCloseBtn = null;
  /** 交互记录滚动区：正文在这里滚，状态卡固定在它上方，不跟着走 */
  let anchorPanelStoryEl = null;
  let anchorPanelInput = null;
  let anchorPanelSend = null;
  let activeAnchorTurn = '';
  let activeAnchorRewrite = false;
  let anchorActionBusy = false;
  let anchorActionMenu = null;
  let anchorTurnNotice = '';
  let anchorSceneRevision = 0;
  let switchingPreset = false;
  let anchorPanelTimer = 0;
  let anchorPanelOpen = false;
  /** 浮层当前展示的锚点 id（切家具时只换内容，不重播升起动效） */
  let anchorPanelAnchorId = '';
  let consoleAnchorId = '';
  /**
   * 锚点数据（内存常驻），按房间分桶：{ bedroom: [...], entry: [...] }。
   * 每个房间一条独立数组、独立存储键（键名见 ROOM_DEFS.storePath），
   * 换房间只是把 anchorList 换成另一个桶的引用，不搬数据、不丢改动。
   *
   * 单条锚点是 [{ id, x, y, name }]：
   * x / y 都是 0-1 的百分比（相对图宽、图高），不存 px —— 换机型与转屏时
   * 靠这一层归一化，锚点永远贴在同一件家具上。
   * 落盘走 Store.save(当前房间的 storePath)，Boot 装载完成后读回。
   */
  const anchorsByRoom = {};
  /**
   * 当前房间的锚点数组 —— 恒等于 anchorsByRoom[currentRoom] 那个对象本身，
   * 不复制。全模块的增删改都直接作用在这个桶上，切房间自然各自独立。
   * 约定：永远只用 push / splice / 原地清空来改它，不做整体重新赋值，
   * 否则会和桶断开引用。
   */
  let anchorList = [];
  /** 当前房间 id，取值来自 ROOM_DEFS；进场一律重置回 ROOM_FALLBACK_ID */
  let currentRoom = ROOM_FALLBACK_ID;
  /**
   * 各房间「已经读过盘」的标记。
   * 只在该房间第一次进入时读盘，之后一律以内存桶为准 ——
   * 每次切房都重读会把没保存的改动冲掉（编辑态虽然不让切房，
   * 但退出编辑态不写盘，改动是留在内存里的）。
   * store-ready 时这个标记要整片清空：进程早期 Store 还没 load 完，
   * 那时读到的空数组若被记成「已读」，Store 里的真数据就再也进不来了。
   */
  const roomLoaded = {};
  /**
   * 新增锁：问名弹窗开着时置位。
   * 编辑态本身就允许点画面新增，不再需要「先点按钮进落点模式」的开关，
   * 这把锁只负责一件事：弹窗没关之前，再点画面不会叠出第二个弹窗。
   */
  let anchorAdding = false;
  /**
   * 空白处按下的起点：编辑态整层放开触摸之后，手指落下多半带几像素位移，
   * 松手时若超过抖动阈值就当作「滑了一下」，不落点。
   * { pointerId, x, y, moved }
   */
  let anchorBlankPress = null;
  /**
   * 拖动 / 长按上下文：一次按下的全过程都挂在这里。
   * { el, id, pointerId, startX, startY, timer, dragging, moved, offsetX, offsetY }
   * 每次 pointerup / pointercancel 都清成 null，避免上一次的半截状态漏到下一次。
   */
  let anchorDrag = null;
  /** 编辑态开合 */
  let anchorEditing = false;

  /** 当前停靠位：'left' | 'right'，只在真正落位后更新 */
  let dockedSide = 'left';
  /** 防止一次动画没走完就重复触发 */
  let isMoving = false;
  /**
   * 换房暗场进行中。与 isMoving 分开：isMoving 只管房间内的平移，
   * 暗场是另一码事，需要自己一把锁（淡出途中允许再点箭头，
   * 但不该让第二单换房挤进来把画面换到第三个房间去）。
   */
  let roomSwitching = false;
  /**
   * 暗场用到的定时器句柄。关闭页面、或者中途被打断时统一清空，
   * 免得回调在下一个房间已经换好之后才醒过来，把类名又摘一次。
   */
  let roomSwitchTimers = [];
  /**
   * 换房的世代号：每开一次暗场 +1，每作废一次也 +1。
   * 在途的 setTimeout 醒来先比这个号，对不上就直接退出 —— 
   * 这是「淡出途中关页面 / 连点两次」不会把状态搞乱的关键。
   */
  let roomSwitchEpoch = 0;
  /**
   * 等新图可画时挂上去的 load/error 监听怎么摘。
   * 存成句柄是为了「超时放行」和「中途被打断」两条路径都能收拾干净 ——
   * 只挂 { once: true } 的话，超时那条路径上监听会一直留在元素上。
   */
  let roomSwitchDetach = null;
  /** 主动关闭时已自己消化了 popstate，避免重复处理 */
  let pendingOwnBack = false;

  function $(id) {
    return document.getElementById(id);
  }

  function isActive() {
    return !!pageEl && pageEl.classList.contains('active');
  }

  /**
   * 图片宽度 − 视口宽度 = 需要平移的像素量。
   * 图片宽度由 CSS 变量 --rs-visible 决定，所以这里必须读真实布局，
   * 不能写死比例：用户在 systemSettings 或后续样式调整改了 --rs-visible，
   * 平移量要跟着变。
   */
  function getTravel() {
    if (!stageEl || !trackEl) return 0;
    const stageWidth = stageEl.clientWidth;
    const trackWidth = trackEl.scrollWidth || trackEl.getBoundingClientRect().width;
    const travel = trackWidth - stageWidth;
    return travel > 0 ? travel : 0;
  }

  /** 把停靠位翻译成 px 偏移并写进 CSS 变量，动画由 CSS 过渡负责 */
  function applySide(side) {
    if (!pageEl) return;
    const travel = getTravel();
    const x = side === 'right' ? -travel : 0;
    pageEl.style.setProperty('--rs-x', x + 'px');
    measureGap();
    dockedSide = side;
    syncButtons();
  }
  /**
   * 量出图片与 stage 顶边的真实留白，覆盖 CSS 的方图推算值。
   * 黑帘高度 = 留白 + 40px，靠这个值才能在任何机型上把图片硬边埋进渐变里。
   * 用实测而不是推算，是为了将来换成非方图、或 --rs-visible 调过之后仍然准确。
   *
   * 顺带把锚点层的几何一起量准：--rs-photo-top 是图片顶边相对 stage 的偏移，
   * --rs-photo-h 是图片实测高度。锚点层靠这两个值精确罩住图片，
   * 于是锚点存的百分比坐标在任何机型、任何转屏下都落在同一处家具上。
   */
  function measureGap() {
    if (!pageEl || !stageEl) return;
    const photo = $('retroSpacePhoto');
    if (!photo || !photo.naturalWidth) return;
    const stageTop = stageEl.getBoundingClientRect().top;
    const photoRect = photo.getBoundingClientRect();
    const gap = Math.max(0, Math.round(photoRect.top - stageTop));
    pageEl.style.setProperty('--rs-gap', gap + 'px');
    // 锚点层纵向罩住图片：顶边同留白，高度取实测（非方图也不会错位）
    pageEl.style.setProperty('--rs-photo-top', gap + 'px');
    pageEl.style.setProperty('--rs-photo-h', Math.round(photoRect.height) + 'px');
  }


  /** 起手先落左端；图片还没加载完时宽度可能是 0，等 load 再补一次 */
  function resetToLeft() {
    if (!pageEl) return;
    applySide('left');
  }

  /** 地图方向与舞台视角的转换是对称的，最后一排固定转身。 */
  function stageSide(room, side) {
    const floor = FLOOR_DEFS.find((item) => item.id === room.floor);
    return floor && room.grid?.r === floor.rows ? OPPOSITE_SIDE[side] : side;
  }
  function doorTarget(room, direction, doors) {
    return doors[stageSide(room, direction)] || null;
  }
  function syncButtons() {
    if (!pageEl) return;
    const room = getRoomDef(currentRoom);
    const doors = roomDoorSides(room, ROOM_DEFS);
    const canPan = getTravel() > 0;
    [[prevBtn, 'left', '左'], [nextBtn, 'right', '右']].forEach(([button, side, text]) => {
      if (!button) return;
      const target = doorTarget(room, side, doors);
      const canMove = canPan && dockedSide !== side;
      const disabled = !target && !canMove;
      const label = canMove ? '向' + text + '平移' : target ? '去' + roomZh(getRoomDef(target)) : text + '侧无通道';
      button.classList.toggle('is-dim', disabled);
      button.disabled = disabled;
      button.setAttribute('aria-label', label);
      button.title = label;
    });
    [[roomUpBtn, 'up'], [roomArrowBtn, 'down']].forEach(([button, side]) => {
      if (!button) return;
      const target = doorTarget(room, side, doors);
      const visible = !!target && !anchorEditing;
      button.classList.toggle('is-hidden', !target);
      button.disabled = !visible;
      button.setAttribute('aria-hidden', String(!visible));
      const label = target ? '去' + roomZh(getRoomDef(target)) : '';
      button.setAttribute('aria-label', label);
      button.title = label;
    });
  }
  /** 点一下就整页挪到另一头：不等连点，也不再分小步 */
  function moveTo(side) {
    if (!isActive() || isMoving) return;
    // 暗场进行中不接受平移：这一刻画面正在沉进黑帘，换图与归位还没走完，
    // 此时若挪了 --rs-x，等摘类时新房间会落在错误的一端。
    if (roomSwitching) return;
    if (side === dockedSide) return;
    if (getTravel() <= 0) return;

    isMoving = true;
    applySide(side);

    // 过渡时长与 css 的 --rs-shift-duration 一致，只用于解锁按钮
    const unlock = () => {
      isMoving = false;
      trackEl && trackEl.removeEventListener('transitionend', onEnd);
    };
    const onEnd = (ev) => {
      if (ev.propertyName !== 'transform') return;
      unlock();
    };
    if (trackEl) trackEl.addEventListener('transitionend', onEnd);
    // 兜底：transition 被打断（切后台 / 系统省电）时不能把按钮永久锁死
    window.setTimeout(unlock, 700);
  }

  function onDirection(direction) {
    if (!isActive() || roomSwitching || isMoving) return;
    const horizontal = direction === 'left' || direction === 'right';
    if (horizontal && dockedSide !== direction && getTravel() > 0) {
      moveTo(direction);
      return;
    }
    if (anchorEditing) return;
    const room = getRoomDef(currentRoom);
    const target = doorTarget(room, direction, roomDoorSides(room, ROOM_DEFS));
    if (target) switchRoom(target);
  }
  /* ---------------- 开合 ---------------- */

  function open() {
    if (!pageEl) return;
    if (isActive()) return;

    // 上一轮若是淡出途中被关掉的，类名可能还挂着：进场前先兜一层
    abortRoomSwitch();

    pageEl.setAttribute('aria-hidden', 'false');
    pageEl.classList.add('active');
    document.body.classList.add('page-active');

    // 压入历史栈，系统手势返回 / 物理返回键可以退出本页
    try {
      history.pushState({ rfPage: PAGE_ID }, '', PAGE_HASH);
    } catch (e) {
      /* ignore */
    }

    /*
     * 每次进来都落在卧室（用户拍板：系统返回键直接退出房间页，
     * 但下一次进入还是默认在卧室）。applyRoom 是幂等的：
     * 若本来就停在卧室，它只是把桶重新指一遍 + 重绘，不写盘、不换图。
     */
    applyRoom(ROOM_FALLBACK_ID);

    // 每次都从房间左端（床那侧）进场，不从上次停的位置续着看
    resetToLeft();
    isMoving = false;
  }

  /** 仅收起 UI，不触碰 history（供 popstate 复用） */
  function dismissUI() {
    if (!pageEl) return;
    /*
     * 先收暗场，再做别的。
     * 淡出途中被关掉（返回键 / 手势返回 / 连点关闭）是最容易留下残影的路径：
     * 类名还挂在 pageEl 上、定时器还在飞，下一次进来会看到一张半透明的房间。
     * abortRoomSwitch 是幂等的，没有暗场在跑时它只做一次无意义自增。
     */
    abortRoomSwitch();
    // 退场时四层 UI 必须一起撤干净，否则下次进来会看到抽屉摊开、工具条还挂着
    closeAnchorPanel();
    if (anchorEditing) exitAnchorEdit('pop');
    if (layoutOpen) closeLayout('pop');
    if (presetOpen) closePreset('pop');
    if (decorOpen) closeDecor('pop');
    if (consoleOpen) closeConsole('pop');
    pageEl.setAttribute('aria-hidden', 'true');
    pageEl.classList.remove('active');
    document.body.classList.remove('page-active');
    isMoving = false;
  }

  function close() {
    if (!isActive()) return;

    // 侧栏开着时先收侧栏、房间页保留。
    // 返回钮被遮罩盖在下面（菜单钮 z:3、遮罩 z:4），正常点不到，
    // 这里是给后续把返回钮提到遮罩之上的改动留的兜底。
    if (consoleOpen) {
      closeConsole('back');
      return;
    }

    dismissUI();

    // 主动关闭时消掉自己压入的历史条目，避免返回栈里堆一个空壳
    if ((window.location.hash || '') === PAGE_HASH) {
      pendingOwnBack = true;
      try {
        history.back();
      } catch (e) {
        pendingOwnBack = false;
      }
    }
  }

  /* ---------------- 房间控制台（右侧磨砂抽屉） ---------------- */

  const CONSOLE_HASH = '#retro-space-menu';

  /** 侧栏是否处于打开态：只认自己的状态位，不读 DOM，避免过渡期间判错 */
  function isConsoleOpen() {
    return consoleOpen;
  }

  function openConsole() {
    if (!consoleEl || consoleOpen) return;
    if (!isActive()) return;
    // 抽屉遮罩是 z:4，会整片盖住浮层；开抽屉前先把它收掉，别留一张卡片压底下
    consoleAnchorId = anchorPanelAnchorId;
    closeAnchorPanel();
    window.clearTimeout(consoleTimer);
    consoleOpen = true;
    syncSpaceAssistantCard();

    // 先撤 hidden 再加 .is-active：必须给浏览器一次布局，
    // 否则 translateX(100%) 与 translateX(0) 在同一帧内拼完，抽屉会「瞬移」而不是滑入。
    consoleEl.hidden = false;
    void consoleEl.offsetWidth;

    consoleEl.classList.add('is-active');
    consoleEl.setAttribute('aria-hidden', 'false');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'true');

    // 侧栏自己压一层历史：手势返回先收抽屉，再退房间页
    try {
      history.pushState({ rfPage: 'retro-space-menu' }, '', CONSOLE_HASH);
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 收起侧栏。
   * mode 决定这条历史桩怎么处理：
   *   'pop'  —— popstate 已经把它消化掉了，不能再动 history，
   *             否则会把房间页一起退掉。
   *   其它   —— 主动收起（点遮罩 / X 钮 / 点菜单项）：自己吃掉压入的条目，
   *             保证返回栈里不留空壳，退房间只需按一次返回。
   */
  function closeConsole(mode) {
    if (!consoleEl || !consoleOpen) return;

    window.clearTimeout(consoleTimer);
    consoleOpen = false;

    // 抽屉收掉时装修层、布局层必然一起撤：它们是抽屉内部的第二、第三层，
    // 抽屉都没了不能独自留着（这里只清 UI 状态，历史桩由下面的层数计算负责）
    if (layoutOpen) {
      commitLayoutEdits();
      dropDraftPhoto(roomDraft);
      roomDraft = null;
      layoutOpen = false;
      if (layoutBodyEl) {
        layoutBodyEl.classList.remove('is-active');
        layoutBodyEl.setAttribute('aria-hidden', 'true');
      }
    }
    if (presetOpen) {
      presetDraft = null;
      presetExpandedId = null;
      presetOpen = false;
      if (presetBodyEl) {
        presetBodyEl.classList.remove('is-active');
        presetBodyEl.classList.remove('is-out');
        presetBodyEl.setAttribute('aria-hidden', 'true');
      }
      if (decorBodyEl) decorBodyEl.classList.remove('is-out');
    }
    if (decorOpen) {
      decorOpen = false;
      if (decorBodyEl) {
        decorBodyEl.classList.remove('is-active');
        decorBodyEl.classList.remove('is-out');
        decorBodyEl.setAttribute('aria-hidden', 'true');
      }
      if (consoleBodyEl) consoleBodyEl.classList.remove('is-out');
    }
    consoleEl.classList.remove('is-active');
    consoleEl.setAttribute('aria-hidden', 'true');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');

    // 动画 0.24s，留 40ms 余量再挂 hidden，避免位移走到一半被 display:none 硬切
    consoleTimer = window.setTimeout(() => {
      if (!consoleOpen) consoleEl.hidden = true;
    }, 280);

    if (mode === 'pop') return;

    // 栈顶可能是抽屉自己的桩，也可能是压在它上面的装修桩或布局桩。
    // 必须把上面的层数一起退掉：只退一层会留个空壳，下一次手势返回就会走空。
    const hash = window.location.hash || '';
    if (hash === CONSOLE_HASH) backSteps(1);
    else if (hash === DECOR_HASH) backSteps(2);
    else if (hash === LAYOUT_HASH) backSteps(3);
    else if (hash === PRESET_HASH) backSteps(3);
  }

  /**
   * 连退 n 层历史桩。
   * 栈里可能一次压着两层（抽屉 + 装修层，或抽屉 + 编辑态），
   * 而同步连发两次 history.back() 在部分 WebView 会被合并成一次，
   * 所以逐条串行；每条都先打 pendingOwnBack，让 popstate 只吞不判。
   */
  function backSteps(n) {
    let left = n;
    const step = () => {
      if (left <= 0) return;
      left -= 1;
      pendingOwnBack = true;
      try {
        history.back();
      } catch (e) {
        pendingOwnBack = false;
        return;
      }
      if (left > 0) window.setTimeout(step, 110);
    };
    step();
  }

  /**
   * 七项菜单本轮全部只做占位：统一弹一条系统提示，不接任何真页。
   * 将来接线时只要在下面的 switch 里补分支即可，HTML 侧 data-rs-module 已经留好口。
   */
  function showModulePlaceholder(zh, en) {
    if (!window.RetroToast) return;
    window.RetroToast.show({
      tag: 'SYSTEM 模块连接',
      message: zh + ' 正在构筑中',
      detail: (en ? en + ' · ' : '') + '核心时空通道校准中，后续更新开放。',
      type: 'info'
    });
  }

  function onConsoleGridClick(ev) {
    const card = ev.target.closest('[data-rs-module]');
    if (!card) return;
    if (!consoleDrawerEl || !consoleDrawerEl.contains(card)) return;

    const moduleId = card.getAttribute('data-rs-module') || '';
    const zh = card.getAttribute('data-rs-zh') || '';
    const en = card.getAttribute('data-rs-en') || '';

    // 装修模式使用独立入口：它不弹占位，而是把抽屉切到第二层视图。
    // 必须在这里 return —— 下面的 closeConsole 会把刚开好的装修视图一并撤掉。
    if (moduleId === 'decor') {
      openDecor();
      return;
    }

    if (moduleId === 'assistant') {
      void toggleSpaceAssistant();
      return;
    }

    // 其余模块本轮占位：不接 LifeServiceUI / GalleryApp / MemoryBankUI / ForkPickUI
    switch (moduleId) {
      case 'supply':
      case 'lifeService':
      case 'gallery':
      case 'memory':
      case 'dive':
      default:
        showModulePlaceholder(zh, en);
        break;
    }

    // 点完立刻收栏：吃掉自己压入的历史桩，退房间仍然只需按一次返回
    closeConsole('back');
  }

  function onConsoleBackdropClick(ev) {
    // 只有点在抽屉之外的磨砂面上才算「点外面收起来」，点抽屉内部不关
    if (consoleDrawerEl && (consoleDrawerEl.contains(ev.target) || ev.composedPath?.().includes(consoleDrawerEl))) return;
    closeConsole('back');
  }

  /* ---------------- 装修模式（抽屉内第二层视图） ---------------- */

  const DECOR_HASH = '#retro-space-decor';
  const ANCHOR_HASH = '#retro-space-anchor';
  const LAYOUT_HASH = '#retro-space-layout';
  const PRESET_HASH = '#retro-space-preset';

  function isDecorOpen() {
    return decorOpen;
  }

  /**
   * 切到装修视图。
   * 不做整屏推拉：抽屉本身不重开，只在同一张抽屉里换一层 —— 
   * 菜单视图向左淡出、装修视图自右滑入。
   */
  function openDecor() {
    if (!decorBodyEl || decorOpen) return;
    if (!isConsoleOpen()) return;

    decorOpen = true;
    decorBodyEl.classList.add('is-active');
    decorBodyEl.setAttribute('aria-hidden', 'false');
    if (consoleBodyEl) consoleBodyEl.classList.add('is-out');

    // 装修视图自己压一层历史：手势返回先退回菜单视图，再收抽屉
    try {
      history.pushState({ rfPage: 'retro-space-decor' }, '', DECOR_HASH);
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 退回菜单视图。
   * 与 closeConsole 同一套 mode 口径：'pop' 表示历史桩已被 popstate 消化。
   */
  function closeDecor(mode) {
    if (!decorBodyEl || !decorOpen) return;

    decorOpen = false;
    decorBodyEl.classList.remove('is-active');
    decorBodyEl.setAttribute('aria-hidden', 'true');
    if (consoleBodyEl) consoleBodyEl.classList.remove('is-out');

    if (mode === 'pop') return;
    if ((window.location.hash || '') !== DECOR_HASH) return;

    pendingOwnBack = true;
    try {
      history.back();
    } catch (e) {
      pendingOwnBack = false;
    }
  }

  /* ---------------- 空间布局（抽屉内第三层视图；点已解锁格看房间信息） ---------------- */

  function isLayoutOpen() {
    return layoutOpen;
  }

  /** 取某间房在楼层九宫格里的格位；没配就交给调用方当「未占用」处理 */
  function roomAtCell(rooms, r, c) {
    for (let i = 0; i < rooms.length; i++) {
      const g = rooms[i].grid;
      if (g && g.r === r && g.c === c) return rooms[i];
    }
    return null;
  }

  /**
   * 算出一间屋子在本层有哪些门：返回 { side: 对面屋子的 id }。
   * 九宫格的凹口和信息面板的「可通往」都从这里取，两边永远一致。
   */
  /* 邻格在本格的哪条边；不紧邻（含隔格、斜对角）返回 null */
  function stairCandidate(room, direction) {
    if (!room?.grid || !STAIR_DIRS.includes(direction)) return null;
    const target = floorId(floorLevel(room.floor) + (direction === 'up' ? 1 : -1));
    return roomAtCell(ROOM_DEFS.filter((def) => def.floor === target), room.grid.r, room.grid.c);
  }
  function stairPeer(room, direction, table = roomsData().stairs) {
    const peer = stairCandidate(room, direction);
    const has = (id, side) => Array.isArray(table?.[id]) && table[id].includes(side);
    return peer && has(room.id, direction) && has(peer.id, OPPOSITE_SIDE[direction]) ? peer : null;
  }
  function stairTable(removed = new Set()) {
    const table = {};
    ROOM_DEFS.forEach((room) => {
      if (removed.has(room.id)) return;
      const directions = STAIR_DIRS.filter((direction) => {
        const peer = stairPeer(room, direction);
        return peer && !removed.has(peer.id);
      });
      if (directions.length) table[room.id] = directions;
    });
    return table;
  }
  function refreshCellStairs(cell, room) {
    cell.querySelector('.retro-space-layout-stair-badge')?.remove();
    cell.removeAttribute('aria-label');
    const stairs = STAIR_DIRS.filter((direction) => stairPeer(room, direction));
    if (stairs.length) {
      const badge = document.createElement('span');
      badge.className = 'retro-space-layout-stair-badge';
      badge.innerHTML = stairs.map(stairIcon).join('');
      cell.setAttribute('aria-label', roomZh(room) + '，楼梯：' + stairs.map((d) => STAIR_LABEL[d]).join('、'));
      cell.appendChild(badge);
    }
  }
  function stairIcon(direction) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'
      + (direction === 'up' ? 'M5 15l7-7 7 7' : 'M5 9l7 7 7-7')
      + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  }
  function adjacentSide(room, other) {
    if (!room?.grid || !other?.grid || room.floor !== other.floor) return null;
    const dr = other.grid.r - room.grid.r;
    const dc = other.grid.c - room.grid.c;
    if (Math.abs(dr) + Math.abs(dc) !== 1) return null;
    if (dr === -1) return 'up';
    if (dr === 1) return 'down';
    if (dc === -1) return 'left';
    return 'right';
  }

  function roomDoorSides(room, rooms) {
    const sides = {};
    if (!room || !room.grid) return sides;

    for (let j = 0; j < rooms.length; j++) {
      const other = rooms[j];
      if (!other || other.id === room.id) continue;

      /* 本格声明的门：side 必须与邻格实际方位一致 */
      const own = room.links || [];
      for (let i = 0; i < own.length; i++) {
        const link = own[i];
        if (!link || link.to !== other.id || !OPPOSITE_SIDE[link.side]) continue;
        if (adjacentSide(room, other) === link.side) sides[link.side] = other.id;
      }

      /* 对侧声明、指向本格的门：取反后同样校验方位 */
      const theirs = other.links || [];
      for (let i = 0; i < theirs.length; i++) {
        const link = theirs[i];
        if (!link || link.to !== room.id || !OPPOSITE_SIDE[link.side]) continue;
        const mine = OPPOSITE_SIDE[link.side];
        if (adjacentSide(room, other) === mine) sides[mine] = other.id;
      }
    }

    return sides;
  }

  /**
   * 把格子的轮廓画出来，门所在的那条边中段向内折进。
   *
   * 门只声明一次：写在某一格的 links 上，side 表示门开在声明方的哪条边
   * （up / down / left / right），to 是通向哪间屋子。数据里对侧不重复写，
   * 同一扇门不该有两个真源；但渲染时两边都画凹口：本格读自己的 links，
   * 再反查别的屋子里 to 指向本格的 link，把 side 取反作为本格的门。
   *
   * 画之前校验：目标屋子必须也在这一层、格位紧邻（曼哈顿距离 1），
   * 且 side 与两格的实际相对位置一致。配置写错（id 拼错、隔了两格、
   * 方向写反）就静默跳过，不给虚空开一扇门，也不把门画到错的墙上。
   *
   * 为什么不直接用 border：border 只能整条边有或没有，折不出凹口。
   * 所以带门的格子把 border 置透明、改由这条闭合路径描边，规格与其它格子
   * 的边框一致，并且四角画成真圆弧 —— 圆角能完整保住。
   * 凹口只影响形状本身，内壁不补线：裁出来的三层就是门洞。
   * 纯展示：不挂点击，也不进无障碍树（屏读只读房间名就够）。
   */
  function appendRoomDoors(cell, room, rooms) {
    const sides = roomDoorSides(room, rooms);
    if (!sides.up && !sides.down && !sides.left && !sides.right) return;

    cell.classList.add('is-doored');

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'retro-space-layout-door-outline');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', doorOutlinePath(sides));
    svg.appendChild(path);
    cell.appendChild(svg);
  }

  /**
   * 一条闭合路径走完格子四边，把有门的那条边挖出凹口。
   *
   * 坐标用 0–100 的百分比视框：格子是正方形，preserveAspectRatio=none
   * 拉到实际尺寸，所以这里只写比例，不关心真机像素。
   * 凹口占该边的中段 2/3，向内折 5% —— 深度必须远小于宽度，
   * 否则槽会深到压住房间名。
   *
   * 没门的那条边是直线；有门的是「进 → 平移 → 出」三段折线。
   * 四角一律 3 个单位半径的圆弧，与原来 border-radius: 3px 对齐。
   * 路径顺时针走一圈，门与角各自的凸凹都不冲突，多扇门也能一次画完。
   */
  function doorOutlinePath(sides) {
    const R = 3;
    const NEAR = 100 * 1 / 6;
    const FAR = 100 * 5 / 6;
    const DEPTH = 5;

    /* 每条边的端点按顺时针排列：上→右上，右→右下，下→左下，左→左上 */
    const parts = [];

    /* 上边：从左上角落到右上角 */
    if (sides.up) {
      parts.push('L ' + NEAR + ' 0');
      parts.push('L ' + NEAR + ' ' + DEPTH);
      parts.push('L ' + FAR + ' ' + DEPTH);
      parts.push('L ' + FAR + ' 0');
    }
    parts.push('L ' + (100 - R) + ' 0');
    parts.push('A ' + R + ' ' + R + ' 0 0 1 100 ' + R);

    /* 右边：从右上角落到右下角 */
    if (sides.right) {
      parts.push('L 100 ' + NEAR);
      parts.push('L ' + (100 - DEPTH) + ' ' + NEAR);
      parts.push('L ' + (100 - DEPTH) + ' ' + FAR);
      parts.push('L 100 ' + FAR);
    }
    parts.push('L 100 ' + (100 - R));
    parts.push('A ' + R + ' ' + R + ' 0 0 1 ' + (100 - R) + ' 100');

    /* 下边：从右下角落到左下角 */
    if (sides.down) {
      parts.push('L ' + FAR + ' 100');
      parts.push('L ' + FAR + ' ' + (100 - DEPTH));
      parts.push('L ' + NEAR + ' ' + (100 - DEPTH));
      parts.push('L ' + NEAR + ' 100');
    }
    parts.push('L ' + R + ' 100');
    parts.push('A ' + R + ' ' + R + ' 0 0 1 0 ' + (100 - R));

    /* 左边：从左下角落到左上角 */
    if (sides.left) {
      parts.push('L 0 ' + FAR);
      parts.push('L ' + DEPTH + ' ' + FAR);
      parts.push('L ' + DEPTH + ' ' + NEAR);
      parts.push('L 0 ' + NEAR);
    }
    parts.push('L 0 ' + R);
    parts.push('A ' + R + ' ' + R + ' 0 0 1 ' + R + ' 0');

    return 'M ' + R + ' 0 ' + parts.join(' ') + ' Z';
  }

  /**
   * 把一层的九宫格铺出来。
   *
   * 只按 FLOOR_DEFS 的 rows × cols 画格子，不看房间里有没有家具：
   * 某格被 ROOM_DEFS 里哪条占住就是「已解锁」，画实线并写房间名；
   * 没被占住就是「未解锁」，只留一个虚线框，里面纯空 —— 不加锁图标、
   * 不加问号、不加任何提示。加屋子时这里什么都不用改。
   *
   * 全部节点一次性重建：格子数量固定在个位数，重建比 diff 便宜得多，
   * 也省得为「哪天多一层」留一套增量更新逻辑。
   */
  function renderFloorLayout(floor, rooms) {
    const body = document.createElement('div');
    body.className = 'retro-space-layout-floor-body';
    body.style.gridTemplateColumns = 'repeat(' + floor.cols + ', 1fr)';

    for (let r = 1; r <= floor.rows; r++) {
      for (let c = 1; c <= floor.cols; c++) {
        const room = roomAtCell(rooms, r, c);
        const cell = document.createElement(room ? 'div' : 'button');
        cell.className = 'retro-space-layout-cell';

        if (room) {
          cell.classList.add('is-unlocked');
          const zh = document.createElement('span');
          zh.className = 'retro-space-layout-cell-zh';
          zh.textContent = roomZh(room);
          const en = document.createElement('span');
          en.className = 'retro-space-layout-cell-en';
          en.textContent = roomEn(room);
          cell.appendChild(zh);
          cell.appendChild(en);
          cell.setAttribute('title', roomZh(room));
          cell.setAttribute('data-room-id', room.id);
          cell.setAttribute('role', 'button');
          cell.tabIndex = 0;
          const selected = room.id === layoutSelectedId;
          cell.classList.toggle('is-selected', selected);
          cell.setAttribute('aria-pressed', selected ? 'true' : 'false');
          cell.addEventListener('click', () => toggleLayoutRoom(room.id));
          cell.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleLayoutRoom(room.id);
            }
          });
          appendRoomDoors(cell, room, rooms);
          refreshCellStairs(cell, room);
        } else {
          cell.classList.add('is-empty');
          cell.type = 'button';
          cell.dataset.emptyKey = [floor.id, r, c].join(':');
          cell.setAttribute('aria-label', '空格，第' + r + '行第' + c + '列');
          cell.setAttribute('aria-pressed', 'false');
          cell.addEventListener('click', () => {
            const same = roomDraft && roomDraft.key === cell.dataset.emptyKey;
            dropDraftPhoto(roomDraft);
            roomDraft = same ? null : { mode: 'select', key: cell.dataset.emptyKey, floor: floor.id, grid: { r, c } };
            layoutSelectedId = null;
            syncLayoutSelection();
          });
        }

        body.appendChild(cell);
      }
    }

    return body;
  }

  function showLayoutFloor(id) {
    commitLayoutEdits();
    layoutFloorId = id;
    resetLayoutSelection();
  }
  /**
   * 切层箭头：一枚按钮，里面只有一条 SVG 路径。
   * 首层没有上一层、末层没有下一层 —— 那种情况下不挂 handler，直接置灰：
   * 保留按钮在场，是为了让「这里以后能切层」一眼可见，而不是等到加层才长出来。
   */
  function createFloorArrow(step, label, onTap) {
    const btn = document.createElement('button');
    btn.className = 'retro-space-layout-floor-arrow';
    btn.type = 'button';
    /* 未来按楼层接线的钩子：-1 上一层、+1 下一层 */
    btn.setAttribute('data-rs-floor-step', String(step));
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'
      + (step < 0 ? FLOOR_ARROW_PREV_PATH : FLOOR_ARROW_NEXT_PATH) + '"/></svg>';
    if (!onTap) {
      btn.disabled = true;
    } else {
      btn.addEventListener('click', (event) => { event.stopPropagation(); onTap(); });
    }
    return btn;
  }

  /**
   * 楼层抬头：‹ FLOOR 01 一层 › —— 单行居中，中英同字阶，两侧各一枚切层按钮。
   * 两侧按钮按楼层索引自动启停。
   */
  function createFloorHead(index, floor) {
    const head = document.createElement('div');
    head.className = 'retro-space-layout-floor-head';

    const prevBtn = createFloorArrow(-1, '上一层',
      index > 0 ? () => showLayoutFloor(FLOOR_DEFS[index - 1].id) : null);
    const nextBtn = createFloorArrow(1, '下一层',
      index < FLOOR_DEFS.length - 1 ? () => showLayoutFloor(FLOOR_DEFS[index + 1].id) : null);

    const text = document.createElement('div');
    text.className = 'retro-space-layout-floor-text';
    const en = document.createElement('span');
    en.className = 'retro-space-layout-floor-en';
    en.textContent = floor.en;
    const zh = document.createElement('span');
    zh.className = 'retro-space-layout-floor-zh';
    zh.textContent = floor.zh;
    text.appendChild(en);
    text.appendChild(zh);

    head.appendChild(prevBtn);
    head.appendChild(text);
    head.appendChild(nextBtn);
    head.appendChild(createFloorMenu(floor));
    return head;
  }

  function layoutAction(label, action, reason = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'retro-space-layout-action';
    button.textContent = label + (reason ? ' · ' + reason : '');
    button.disabled = Boolean(reason);
    if (!reason) button.addEventListener('click', (event) => { event.stopPropagation(); action(); });
    return button;
  }
  function layoutMenu(label, className) {
    const details = document.createElement('details');
    details.className = className;
    const summary = document.createElement('summary');
    summary.textContent = label;
    const options = document.createElement('div');
    options.className = 'retro-space-layout-options';
    details.append(summary, options);
    return { details, summary, options };
  }
  function floorDeleteReason(id) {
    if (id === 'f1') return '默认一层不可删除';
    const outer = floorLevel(id) > 0 ? FLOOR_DEFS[0] : FLOOR_DEFS[FLOOR_DEFS.length - 1];
    return id === outer?.id ? '' : '只能删除最外层';
  }
  function createFloorMenu(floor) {
    const { details, summary, options } = layoutMenu('', 'retro-space-floor-menu');
    summary.setAttribute('aria-label', floor.zh + '楼层操作');
    summary.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    summary.addEventListener('click', () => {
      layoutBodyEl?.querySelectorAll('.retro-space-floor-menu[open]').forEach((menu) => { if (menu !== details) menu.open = false; });
    });
    options.append(layoutAction('新增一层', () => addFloor(1)), layoutAction('新增负一层', () => addFloor(-1)),
      layoutAction('删除本层', () => deleteFloor(floor.id), floorDeleteReason(floor.id)));
    return details;
  }
  function addFloor(step) {
    commitLayoutEdits();
    const edge = FLOOR_DEFS[step > 0 ? 0 : FLOOR_DEFS.length - 1];
    const id = floorId(floorLevel(edge.id) + step);
    const floors = FLOOR_DEFS.map((def) => def.id).filter((key) => key !== 'f1').concat(id);
    persistRoomDefinitions({ ...roomsData(), floors });
    refreshRoomDefs();
    showLayoutFloor(id);
  }
  async function deleteFloor(id) {
    if (floorDeleteReason(id)) return;
    commitLayoutEdits();
    const ids = () => ROOM_DEFS.filter((room) => room.floor === id).map((room) => room.id);
    const message = '删除' + floorDef(id).zh + '？该层 ' + ids().length + ' 个房间及其锚点、照片和通道会一并删除。';
    const ok = window.RetroModal?.confirm
      ? await window.RetroModal.confirm({ tag: '删除楼层', message, confirmText: '删除本层', danger: true })
      : window.confirm(message);
    if (ok && !floorDeleteReason(id)) deleteRooms(ids(), id);
  }
  function renderLayout() {
    if (!layoutBodyEl) return;

    const listEl = $('retroSpaceLayoutList');
    if (!listEl) return;

    layoutPanelEl = null;
    listEl.textContent = '';

    const floor = FLOOR_DEFS.find((item) => item.id === layoutFloorId) || FLOOR_DEFS.find((item) => item.id === 'f1');
    layoutFloorId = floor.id;
    const rooms = ROOM_DEFS.filter((d) => d.floor === floor.id);

    const section = document.createElement('div');
    section.className = 'retro-space-layout-floor';

    section.appendChild(createFloorHead(FLOOR_DEFS.indexOf(floor), floor));
    section.appendChild(renderFloorLayout(floor, rooms));
    const picked = rooms.find((d) => d.id === layoutSelectedId);
    if (picked) {
      const panel = createRoomPanel(picked);
      section.appendChild(panel);
      layoutPanelEl = panel;
    }
    listEl.appendChild(section);
  }

  /** 打开空间布局：从装修列表再进一层，抽屉与装修层都保留 */
  function openLayout() {
    if (!layoutBodyEl || layoutOpen) return;
    if (!isDecorOpen()) return;

    refreshRoomDefs();
    syncButtons();
    roomDraft = null;
    layoutSelectedId = null;
    layoutPanelEl = null;
    layoutFloorId = getRoomDef(currentRoom).floor;
    renderLayout();

    layoutOpen = true;
    layoutBodyEl.classList.add('is-active');
    layoutBodyEl.setAttribute('aria-hidden', 'false');
    /* 装修列表整体让位：两层同为 opacity:1 时它会从格子空隙里透出来 */
    if (decorBodyEl) decorBodyEl.classList.add('is-out');
    // 布局层自己压一层历史：手势返回先退回装修列表，再逐级往上退
    try {
      history.pushState({ rfPage: 'retro-space-layout' }, '', LAYOUT_HASH);
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 退回装修列表。
   * 与 closeDecor 同一套 mode 口径：'pop' 表示历史桩已被 popstate 消化。
   */
  function closeLayout(mode) {
    if (!layoutBodyEl || !layoutOpen) return;

    commitLayoutEdits();
    dropDraftPhoto(roomDraft);
    roomDraft = null;
    layoutOpen = false;
    layoutBodyEl.classList.remove('is-active');
    layoutBodyEl.setAttribute('aria-hidden', 'true');
    /* 撤掉让位态，装修列表重新显形（装修层本身仍然 is-active，不重开） */
    if (decorBodyEl) decorBodyEl.classList.remove('is-out');

    if (mode === 'pop') return;
    if ((window.location.hash || '') !== LAYOUT_HASH) return;

    pendingOwnBack = true;
    try {
      history.back();
    } catch (e) {
      pendingOwnBack = false;
    }
  }

  /* ---------------- 装修预设（抽屉内第三层视图，与空间布局并列） ----------------

     一套预设 = 某一次把空间摆成什么样的一张快照：
     三个内置房间的锚点、自定义房间定义（家具就挂在定义里）、
     以及每个房间的覆盖图。

     刻意不含空间名称与描述 —— 那是这个空间的身份，不是陈设，
     改一次名字不该让所有方案跟着变形。

     图片不进 Store（一张几 MB，塞进 JSON 会拖垮整库的读写），
     走 assets 表，键为 space/preset.<预设 id>.photo.<房间 id>。
     不复制图片的话，切换方案时「布局换了图没换」根本看不出区别。 */

  const PRESET_PHOTO_PREFIX = 'space/preset.';
  const PRESET_PHOTO_MARK = '.photo.';
  /** 套数上限（不含出厂默认那套）：够用，也不至于让这一页变成一本翻不完的相册 */
  const PRESET_MAX = 12;
  const PRESET_NAME_MAX = 12;
  const PRESET_DESC_MAX = 70;
  const PRESET_ICON_CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true">'
    + '<path d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z"/></svg>';

  function isPresetOpen() {
    return presetOpen;
  }

  /** 当前存着的预设数组；Store 未就绪时给空数组，界面照样跑 */
  function presetList() {
    const space = (window.Store && window.Store.space) ? window.Store.space : null;
    const raw = space && space.presets;
    return Array.isArray(raw) ? raw : [];
  }

  /** 计配额用：出厂的「红丝绒」（isDefault）不占 12 套名额 */
  function userPresetCount() {
    return presetList().filter(p => !(p && p.isDefault)).length;
  }

  function presetById(id) {
    const list = presetList();
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] && String(list[i].id) === id) return list[i];
    }
    return null;
  }

  /** 预设 id：时间戳 + 随机尾巴，连着存两套也不会撞 */
  function newPresetId() {
    return 'sp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function presetName(preset) {
    const v = preset && typeof preset.name === 'string' ? preset.name.trim() : '';
    return v ? clipChars(v, PRESET_NAME_MAX) : '未命名方案';
  }

  /* ---------------- 装修预设：快照的拍与放 ---------------- */

  /**
   * 把当前空间的陈设拍成一张快照（不含图片，图片另走 copyPhotosIntoPreset）。
   *
   * 锚点分两路取：本次打开后进过的房间读内存桶（编辑中的最新样子），
   * 没进过的房间读 Store。桶是懒加载的，没进过的房间桶是空数组，
   * 全读桶会把「没去看过」当成「没有家具」存进方案。
   */
  function capturePresetSnapshot() {
    const space = (window.Store && window.Store.space) ? window.Store.space : null;
    const rooms = space && space.rooms && typeof space.rooms === 'object' ? space.rooms : {};

    const anchors = {};
    BUILTIN_ROOM_DEFS.forEach((def) => {
      if (roomLoaded[def.id]) {
        anchors[def.storeField] = getRoomBucket(def.id).map(compactAnchor);
        return;
      }
      const raw = space ? space[def.storeField] : null;
      anchors[def.storeField] = Array.isArray(raw)
        ? raw.map(normalizeAnchor).filter(Boolean).map(compactAnchor)
        : [];
    });

    return {
      anchors: anchors.anchors,
      entryAnchors: anchors.entryAnchors,
      bathroomAnchors: anchors.bathroomAnchors,
      /* 房间定义整块带走：自定义房间的家具就挂在这份定义里，
         拆开来存会让「布局回来了、家具没回来」 */
      rooms: JSON.parse(JSON.stringify(rooms))
    };
  }

  /** 这套预设的图片前缀；带 id 是必需的，否则删一套会把别人的图也带走 */
  function presetPhotoPrefix(presetId) {
    return PRESET_PHOTO_PREFIX + presetId + PRESET_PHOTO_MARK;
  }

  /** 清掉某套预设的全部图片（重拍快照前、删除预设时都走这里） */
  async function clearPresetAssets(presetId) {
    const S = window.Storage;
    if (!presetId || !S || typeof S.listAssetKeys !== 'function' || typeof S.removeAsset !== 'function') return;
    try {
      const keys = await S.listAssetKeys(presetPhotoPrefix(presetId));
      for (const k of keys) await S.removeAsset(k);
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 把当前所有房间的覆盖图复制进这套预设。
   * 复制走 getAssetRaw 拿原始记录，不经过网络、不产生 objectURL，也就不需要 revoke。
   */
  async function copyPhotosIntoPreset(presetId) {
    const S = window.Storage;
    if (!S || typeof S.listAssetKeys !== 'function' || typeof S.getAssetRaw !== 'function' || typeof S.setAsset !== 'function') {
      return false;
    }
    try {
      const keys = await S.listAssetKeys(ROOM_PHOTO_PREFIX);
      /* 先清这套预设自己的旧图：重拍快照不该留下上一次的残图 */
      await clearPresetAssets(presetId);
      for (const k of keys) {
        const raw = await S.getAssetRaw(k);
        if (!raw || raw.data == null) continue;
        const roomId = k.slice(ROOM_PHOTO_PREFIX.length);
        await S.setAsset(presetPhotoPrefix(presetId) + roomId, raw.data);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 把预设里的图铺回房间。
   * 先清空当前所有覆盖图 —— 预设里没有图的房间必须退回出厂图，
   * 留着旧图会出现「方案切了、那张图还赖着」的错位。
   */
  async function restorePhotosFromPreset(presetId) {
    const S = window.Storage;
    if (!S || typeof S.listAssetKeys !== 'function' || typeof S.getAssetRaw !== 'function' || typeof S.setAsset !== 'function') {
      return false;
    }
    try {
      const current = await S.listAssetKeys(ROOM_PHOTO_PREFIX);
      for (const k of current) await S.removeAsset(k);

      const prefix = presetPhotoPrefix(presetId);
      const stored = await S.listAssetKeys(prefix);
      for (const k of stored) {
        const raw = await S.getAssetRaw(k);
        if (!raw || raw.data == null) continue;
        await S.setAsset(ROOM_PHOTO_PREFIX + k.slice(prefix.length), raw.data);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 把整套预设写回空间。
   * 顺序：房间定义 → 三组锚点 → 覆盖图 → 统一刷新。
   * refreshAnchorsFromStore 已经把「房间定义、覆盖图、房间名、
   * 锚点重读重绘」串成一条完整链路，不用在这里另拼刷新序列。
   *
   * 出厂的「红丝绒」走另一条路：它不存陈设快照，一切都现取 ——
   * 锚点取 Store.spaceAnchorDefaults()，房间资料写空（房间名、描述、
   * 自定义房间都回到出厂），覆盖图清空（房间显示出厂图）。
   * 这样改出厂装修改的是所有人的「默认」，而不是播种那天冻住的副本。
   */
  async function applyPreset(preset) {
    if (!preset || typeof preset !== 'object') return false;
    if (!window.Store || typeof window.Store.save !== 'function') return false;
    let source = preset;
    if (preset.isDefault) {
      const api = window.Store;
      if (typeof api.spaceAnchorDefaults !== 'function') return false;
      const defaults = api.spaceAnchorDefaults();
      source = {
        anchors: defaults.anchors,
        entryAnchors: defaults.entryAnchors,
        bathroomAnchors: defaults.bathroomAnchors,
        /* 空对象不是「没资料」，而是「全用出厂」：
           roomOverride 读不到键就落回 ROOM_DEFS 的出厂名与出厂描述 */
        rooms: {}
      };
    }
    let ok = true;
    try {
      if (source.rooms && typeof source.rooms === 'object') {
        const roomsSaved = await window.Store.save('space.rooms', JSON.parse(JSON.stringify(source.rooms)));
        if (roomsSaved === false) ok = false;
      }
      const fields = [
        { path: 'space.anchors', value: source.anchors },
        { path: 'space.entryAnchors', value: source.entryAnchors },
        { path: 'space.bathroomAnchors', value: source.bathroomAnchors }
      ];
      for (const f of fields) {
        const list = Array.isArray(f.value) ? f.value.map(normalizeAnchor).filter(Boolean) : [];
        const saved = await window.Store.save(f.path, list);
        if (saved === false) ok = false;
      }
    } catch (e) {
      ok = false;
    }
    /* 出厂方案名下没有图，这一趟就是把当前所有覆盖图清空，房间于是显示出厂图 */
    await restorePhotosFromPreset(preset.id);
    refreshAnchorsFromStore();
    /* 当前所在的房间如果在这套预设里根本不存在（自定义房间被换掉了），
       画面得先退回出厂卧室 —— 否则 anchorList 会一直指着已经消失的那个桶 */
    const stillThere = ROOM_DEFS.some((def) => def.id === currentRoom);
    if (!stillThere) {
      abortRoomSwitch();
      applyRoom(ROOM_FALLBACK_ID);
      resetToLeft();
    }
    return ok;
  }

  /* ---------------- 装修预设：渲染 ---------------- */

  function presetCardOf(id) {
    if (!presetBodyEl) return null;
    const cards = presetBodyEl.querySelectorAll('.retro-space-preset-card');
    for (let i = 0; i < cards.length; i += 1) {
      if ((cards[i].getAttribute('data-preset-id') || '') === id) return cards[i];
    }
    return null;
  }

  function presetDraftCardOf() {
    if (!presetBodyEl) return null;
    return presetBodyEl.querySelector('.retro-space-preset-card[data-preset-draft="1"]');
  }

  function presetNameInputOf(card) {
    return card ? card.querySelector('.retro-space-preset-input:not(.is-desc)') : null;
  }

  function presetDescInputOf(card) {
    return card ? card.querySelector('.retro-space-preset-input.is-desc') : null;
  }

  /** 卡片副行：家具件数与房间数，给「这套方案有多重」一个读数 */
  /** 卡片第二行的摘要：「N ITEMS · M ROOMS」。出厂方案没快照，照出厂现算 */
  function presetSummary(preset) {
    let source = preset;
    if (preset && preset.isDefault) {
      /* 条目里没有陈设，摘要必须走出厂数据 —— 否则卡片上会印出一个 0 ITEMS 的空壳 */
      const api = window.Store;
      const defaults = api && typeof api.spaceAnchorDefaults === 'function' ? api.spaceAnchorDefaults() : {};
      source = {
        anchors: defaults.anchors,
        entryAnchors: defaults.entryAnchors,
        bathroomAnchors: defaults.bathroomAnchors,
        rooms: {}
      };
    }
    let items = 0;
    ['anchors', 'entryAnchors', 'bathroomAnchors'].forEach((field) => {
      if (source && Array.isArray(source[field])) items += source[field].length;
    });
    const rooms = source && source.rooms && typeof source.rooms === 'object' ? source.rooms : {};
    const custom = Array.isArray(rooms.custom) ? rooms.custom : [];
    custom.forEach((room) => {
      if (room && Array.isArray(room.anchors)) items += room.anchors.length;
    });
    return items + ' ITEMS · ' + (BUILTIN_ROOM_DEFS.length + custom.length) + ' ROOMS';
  }
  /** 一个带标签的输入位：名称用单行，描述用多行 */
  function createPresetField(labelText, multi) {
    const wrap = document.createElement('div');
    wrap.className = 'retro-space-preset-field';

    const label = document.createElement('span');
    label.className = 'retro-space-preset-label';
    label.textContent = labelText;

    const input = multi ? document.createElement('textarea') : document.createElement('input');
    input.className = 'retro-space-preset-input' + (multi ? ' is-desc' : '');
    if (multi) {
      input.rows = 3;
      input.placeholder = '这套方案的样子，比如「深夜暖光」';
    } else {
      input.type = 'text';
      input.placeholder = '方案名';
      input.autocomplete = 'off';
      input.spellcheck = false;
    }

    wrap.append(label, input);
    return { el: wrap, input };
  }

  /**
   * 卡片展开后的编辑区：两个输入框 + 动作排。
   * 出厂方案只给「保存名字描述 / 切换」—— 它不可删、不可覆盖，
   * 这两枚按钮就不该出现在它身上（连禁用的残影也不给）。
   */
  function createPresetEditor(preset) {
    const isDefault = !!preset.isDefault;
    const body = document.createElement('div');
    body.className = 'retro-space-preset-card-body';
    const nameField = createPresetField('名称', false);
    nameField.input.value = String(preset.name || '');
    nameField.input.maxLength = PRESET_NAME_MAX;
    const descField = createPresetField('描述', true);
    descField.input.value = String(preset.desc || '');
    descField.input.maxLength = PRESET_DESC_MAX;
    const actions = document.createElement('div');
    actions.className = 'retro-space-preset-actions';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'retro-space-preset-btn is-save';
    save.textContent = '保存名字描述';
    save.setAttribute('data-preset-act', 'save');
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'retro-space-preset-btn is-switch';
    sw.textContent = '切换';
    sw.setAttribute('data-preset-act', 'switch');

    if (isDefault) {
      /* 出厂方案：只有保存与切换，两枚正好占一行（网格两列） */
      actions.append(save, sw);
    } else {
      const over = document.createElement('button');
      over.type = 'button';
      over.className = 'retro-space-preset-btn is-switch';
      over.textContent = '覆盖更新';
      over.setAttribute('data-preset-act', 'overwrite');
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'retro-space-preset-btn is-delete';
      del.textContent = '删除';
      del.setAttribute('data-preset-act', 'delete');
      actions.append(save, over, sw, del);
    }
    body.append(nameField.el, descField.el, actions);
    return body;
  }
  /** 一张已存方案的卡：卡头点了展开，展开后才长出编辑区 */
  function createPresetCard(preset) {
    const id = String(preset.id || '');
    const open = presetExpandedId === id;

    const card = document.createElement('div');
    card.className = 'retro-space-preset-card' + (open ? ' is-open' : '');
    card.setAttribute('data-preset-id', id);

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'retro-space-preset-card-head';
    head.setAttribute('data-preset-act', 'toggle');
    head.setAttribute('aria-expanded', open ? 'true' : 'false');

    const text = document.createElement('div');
    text.className = 'retro-space-preset-card-text';

    const zh = document.createElement('span');
    zh.className = 'retro-space-preset-card-zh';
    zh.textContent = presetName(preset);

    const en = document.createElement('span');
    en.className = 'retro-space-preset-card-en';
    en.textContent = presetSummary(preset);

    text.append(zh, en);

    const arrow = document.createElement('span');
    arrow.className = 'retro-space-preset-card-arrow';
    arrow.innerHTML = PRESET_ICON_CHEVRON;

    head.append(text, arrow);
    card.appendChild(head);
    if (open) card.appendChild(createPresetEditor(preset));
    return card;
  }

  /** 「新增」点开的那一张：只有输入框和一枚「存为预设」，没点它就不落盘 */
  function createPresetDraftCard() {
    const card = document.createElement('div');
    card.className = 'retro-space-preset-card is-open';
    card.setAttribute('data-preset-id', '');
    card.setAttribute('data-preset-draft', '1');

    const head = document.createElement('div');
    head.className = 'retro-space-preset-card-head';

    const text = document.createElement('div');
    text.className = 'retro-space-preset-card-text';

    const zh = document.createElement('span');
    zh.className = 'retro-space-preset-card-zh';
    zh.textContent = '新方案';

    const en = document.createElement('span');
    en.className = 'retro-space-preset-card-en';
    en.textContent = 'UNSAVED SNAPSHOT';

    text.append(zh, en);
    head.appendChild(text);

    const body = document.createElement('div');
    body.className = 'retro-space-preset-card-body';

    const nameField = createPresetField('名称', false);
    nameField.input.value = presetDraft && presetDraft.name ? presetDraft.name : '';
    nameField.input.maxLength = PRESET_NAME_MAX;

    const descField = createPresetField('描述', true);
    descField.input.value = presetDraft && presetDraft.desc ? presetDraft.desc : '';
    descField.input.maxLength = PRESET_DESC_MAX;

    const actions = document.createElement('div');
    actions.className = 'retro-space-preset-actions';

    const store = document.createElement('button');
    store.type = 'button';
    store.className = 'retro-space-preset-btn is-save';
    store.textContent = '存为预设';
    store.setAttribute('data-preset-act', 'store');

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'retro-space-preset-btn is-switch';
    cancel.textContent = '取消';
    cancel.setAttribute('data-preset-act', 'cancel');

    actions.append(store, cancel);
    body.append(nameField.el, descField.el, actions);

    card.append(head, body);
    return card;
  }

  function renderPresets() {
    if (!presetBodyEl) return;

    const listEl = $('retroSpacePresetList');
    if (!listEl) return;

    listEl.textContent = '';

    const presets = presetList();
    if (!presets.length && !presetDraft) {
      const empty = document.createElement('div');
      empty.className = 'retro-space-preset-empty';
      empty.textContent = '还没有存过方案。点右上角的新增钮，把当前装修存成预设，以后一键换回来。';
      listEl.appendChild(empty);
      return;
    }

    /* 草稿卡永远排最前：它是刚点下「新增」、还没存的那一张 */
    if (presetDraft) listEl.appendChild(createPresetDraftCard());
    presets.forEach((preset) => {
      if (preset && typeof preset === 'object') listEl.appendChild(createPresetCard(preset));
    });
  }

  /* ---------------- 装修预设：开合 ---------------- */

  /**
   * 打开装修预设：与空间布局同一层，从装修列表再进一层。
   * 两层互斥 —— 布局层开着时装修列表整个让位、点不到这里的入口，
   * 所以只做一道兜底判断，不去替对方收尾。
   */
  function openPreset() {
    if (!presetBodyEl || presetOpen) return;
    if (!isDecorOpen()) return;
    if (layoutOpen) return;

    presetExpandedId = null;
    presetDraft = null;
    renderPresets();

    presetOpen = true;
    presetBodyEl.classList.add('is-active');
    presetBodyEl.setAttribute('aria-hidden', 'false');
    /* 装修列表整体让位：两层同为 opacity:1 时它会从卡片空隙里透出来 */
    if (decorBodyEl) decorBodyEl.classList.add('is-out');
    // 预设层自己压一层历史：手势返回先退回装修列表，再逐级往上退
    try {
      history.pushState({ rfPage: 'retro-space-preset' }, '', PRESET_HASH);
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 退回装修列表。
   * 与 closeDecor / closeLayout 同一套 mode 口径：
   * 'pop' 表示历史桩已被 popstate 消化。
   */
  function closePreset(mode) {
    if (!presetBodyEl || !presetOpen) return;

    /* 退出时草稿直接丢弃：草稿的语义就是「没点存为预设就什么都不算」 */
    presetDraft = null;
    presetExpandedId = null;
    presetOpen = false;
    presetBodyEl.classList.remove('is-active');
    presetBodyEl.setAttribute('aria-hidden', 'true');
    /* 撤掉让位态，装修列表重新显形（装修层本身仍然 is-active，不重开） */
    if (decorBodyEl) decorBodyEl.classList.remove('is-out');

    if (mode === 'pop') return;
    if ((window.location.hash || '') !== PRESET_HASH) return;

    pendingOwnBack = true;
    try {
      history.back();
    } catch (e) {
      pendingOwnBack = false;
    }
  }

  /* ---------------- 装修预设：动作 ---------------- */

  function toastPreset(message, detail, type) {
    if (!window.RetroToast) return;
    window.RetroToast.show({ tag: 'SYSTEM 装修预设', message, detail, type });
  }

  /**
   * 落盘整份预设数组。
   * 注意 await 会真的等 —— 虽然 Store.save 里是同步 entry.set() 再写盘，
   * 但调用方一律要「先 await 这趟、再 renderPresets()」：
   * 重绘读的是 Store 里的数组，抢在 save 之前画出来只会画出旧内容。
   * 写盘失败时这里也要说出来，别让用户以为存住了。
   */
  async function commitPresets(next, message, detail) {
    if (!window.Store || typeof window.Store.save !== 'function') return false;
    let ok = false;
    try {
      ok = await window.Store.save('space.presets', next);
    } catch (e) {
      ok = false;
    }
    if (ok) {
      toastPreset(message, detail || '', 'success');
    } else {
      toastPreset(message + '（未写盘）', '数据没能写进存储，重启后会退回上一次保存的版本。', 'danger');
    }
    return ok;
  }

  function showPresetLimit() {
    toastPreset('最多存 ' + PRESET_MAX + ' 套方案', '已经存满了，先删掉一套不需要的，再存新的。', 'warn');
  }

  /**
   * 展开/收起一张卡。
   * 切到另一张卡时，上一张没保存的名字改动直接丢弃，不弹确认 ——
   * 「保存名字描述」这枚按钮本身承诺「不点不存」，那就不能偷偷替用户存。
   */
  function togglePreset(id) {
    if (!id) return;
    /* 草稿开着时去点已存卡片：草稿一并丢弃，口径同上 */
    if (presetDraft) presetDraft = null;
    presetExpandedId = presetExpandedId === id ? null : id;
    renderPresets();
  }

  /** 只把名字与描述写回这套预设，陈设一个字都不动 */
  async function savePresetMeta(id) {
    const target = presetById(id);
    if (!target) return;

    const card = presetCardOf(id);
    if (!card) return;
    const nameEl = presetNameInputOf(card);
    const descEl = presetDescInputOf(card);
    const name = nameEl ? clipChars(String(nameEl.value || '').trim(), PRESET_NAME_MAX) : '';
    const desc = descEl ? clipChars(String(descEl.value || '').trim(), PRESET_DESC_MAX) : '';

    if (!name) {
      toastPreset('方案名不能空着', '卡片上是靠名字认方案的，写一个再存。', 'warn');
      if (nameEl && typeof nameEl.focus === 'function') nameEl.focus();
      return;
    }

    const now = new Date().toISOString();
    const next = presetList().map((preset) => {
      if (!preset || String(preset.id) !== id) return preset;
      return Object.assign({}, preset, { name, desc, updatedAt: now });
    });

    /* 先落盘再重绘：presetList() 读的就是 Store 里的数组，
       抢在 save 之前重绘，卡片会停在旧名字上 */
    await commitPresets(next, '已保存「' + name + '」的名字与描述', '这次只改了名与描述，陈设没有变动。');
    renderPresets();
  }

  function askPresetSwitch(preset) {
    const isDefault = !!preset.isDefault;
    const message = '切换到「' + presetName(preset) + '」？';
    /* 出厂方案不存快照：它承诺的是「回到默认」，文案得说清这件事，
       而不是拿「这套预设」的旧说法糊在它身上 */
    const detail = isDefault
      ? '空间会恢复成出厂装修：锚点摆位、房间名与描述、覆盖图全部回到默认，'
        + '自定义房间与还没存成预设的改动会直接丢失。'
      : '当前房间的摆位、房间定义与覆盖图会被这一整套替换掉，'
        + '还没存成预设的改动会直接丢失。';
    if (window.RetroModal && typeof window.RetroModal.confirm === 'function') {
      return Promise.resolve(window.RetroModal.confirm({
        tag: '切换 装修预设',
        message,
        detail,
        confirmText: isDefault ? '恢复默认' : '切换',
        cancelText: '取消',
        danger: true
      }));
    }
    return Promise.resolve(window.confirm(message + '\n' + detail));
  }
  async function switchToPreset(id) {
    const preset = presetById(id);
    if (!preset) return;

    const confirmed = await askPresetSwitch(preset);
    if (!confirmed) return;

    if (switchingPreset) return;
    switchingPreset = true;
    anchorSceneRevision += 1;
    let applied = false;
    try {
      applied = await applyPreset(preset);
      if (applied) applied = await window.Store.save('space.activePreset', String(preset.id), { persistFirst: true });
    } catch (_) {
      applied = false;
    } finally {
      switchingPreset = false;
    }
    if (applied) {
      toastPreset('已切换到「' + presetName(preset) + '」', '全部房间的摆位、房间定义与覆盖图都换成了这套预设。', 'success');
    } else {
      toastPreset('切换没能完成', '数据没写进存储，画面停在切换前后的混合状态，建议再切一次或重新保存。', 'danger');
    }
    renderPresets();
  }

  function askPresetDelete(preset) {
    const message = '删除「' + presetName(preset) + '」？';
    const detail = '这套方案的快照与图片会一并清除，此操作无法撤销。';
    if (window.RetroModal && typeof window.RetroModal.confirm === 'function') {
      return Promise.resolve(window.RetroModal.confirm({
        tag: '删除 装修预设',
        message,
        detail,
        confirmText: '删除',
        cancelText: '取消',
        danger: true
      }));
    }
    return Promise.resolve(window.confirm(message + '\n' + detail));
  }

  function askPresetOverwrite(preset) {
    const message = '用当前空间覆盖「' + presetName(preset) + '」？';
    const detail = '这套方案原来的摆位、房间定义与覆盖图会被换成你此刻的样子，'
      + '名称与描述不变。覆盖之后拿不回旧的那一份。';
    if (window.RetroModal && typeof window.RetroModal.confirm === 'function') {
      return Promise.resolve(window.RetroModal.confirm({
        tag: '覆盖 装修预设',
        message,
        detail,
        confirmText: '覆盖',
        cancelText: '取消',
        danger: true
      }));
    }
    return Promise.resolve(window.confirm(message + '\n' + detail));
  }
  /**
   * 把当前空间的陈设重拍进某一套已存方案，名字与描述原样留着。
   *
   * 落盘顺序是「新 id → 新图 → 写条目 → 删旧图」，不是原地改：
   * 原地改要先清这套方案的旧图，中途失败就会留下一套「有条目、图已没了」
   * 的方案。换 id 的写法下，崩溃点落在哪都不影响旧的那一份 ——
   * 旧条目还在、旧图还在，用户下次点进来看到的就是覆盖前的原样。
   */
  async function overwritePreset(id) {
    const preset = presetById(id);
    if (!preset) return;
    /* 出厂方案不可覆盖：它不存快照，一覆盖就和出厂装修脱了钩 */
    if (preset.isDefault) return;
    if (!window.Store || typeof window.Store.save !== 'function') return;

    const confirmed = await askPresetOverwrite(preset);
    if (!confirmed) return;

    const newId = newPresetId();
    if (!newId || newId === id) return;
    const now = new Date().toISOString();

    /* 先把图拷进新 id 名下。copyPhotosIntoPreset 内部会先清新 id 的残图，
       新 id 刚生成，那一步是空跑 */
    const photosOk = await copyPhotosIntoPreset(newId);
    if (!photosOk) {
      await clearPresetAssets(newId);
      toastPreset('图片没能重拍进这套方案', '覆盖图存在资源表里，这次没读到。这次覆盖已撤回，方案还是原来的样子。', 'danger');
      return;
    }

    const next = presetList().map((item) => {
      if (!item || String(item.id) !== id) return item;
      return Object.assign({}, item, { id: newId, updatedAt: now }, capturePresetSnapshot());
    });
    /* 写盘失败时新图已经躺在资源表里，得把它清掉，否则会攒下一堆无主图片 */
    const saved = await commitPresets(next, '已覆盖「' + presetName(preset) + '」', '这套方案换成了你此刻的摆位、房间定义与覆盖图，名称与描述没动。');
    if (!saved) {
      await clearPresetAssets(newId);
      return;
    }
    if (window.Store.space.activePreset === id) {
      await window.Store.save('space.activePreset', newId, { persistFirst: true });
    }
    /* 展开态跟到新 id，卡片不会在覆盖后自己收起来 */
    if (presetExpandedId === id) presetExpandedId = newId;
    renderPresets();
    await clearPresetAssets(id);
  }

  async function deletePreset(id) {
    const preset = presetById(id);
    if (!preset) return;
    /* 出厂方案删不掉：它是「恢复默认」的唯一入口，没了就再也换不回出厂装修 */
    if (preset.isDefault) return;

    const confirmed = await askPresetDelete(preset);
    if (!confirmed) return;

    if (presetExpandedId === id) presetExpandedId = null;
    if (presetDraft) presetDraft = null;

    const next = presetList().filter((item) => !item || String(item.id) !== id);
    /* 先落盘再重绘：条目没从 Store 里消失之前重绘，那张卡会原地复活 */
    await commitPresets(next, '已删除「' + presetName(preset) + '」', '这套方案的图片也一并清掉了。');
    renderPresets();
    /* 条目先删、图后删：反过来的话中途失败会留下一套「有条目没图」的方案 */
    await clearPresetAssets(id);
  }

  /** 把「新增」草稿正式存成一套预设 */
  async function storePresetDraft() {
    if (!presetDraft) return;
    if (!window.Store || typeof window.Store.save !== 'function') return;

    if (userPresetCount() >= PRESET_MAX) {
      showPresetLimit();
      return;
    }

    const card = presetDraftCardOf();
    const nameEl = presetNameInputOf(card);
    const descEl = presetDescInputOf(card);
    const name = nameEl ? clipChars(String(nameEl.value || '').trim(), PRESET_NAME_MAX) : '';
    const desc = descEl ? clipChars(String(descEl.value || '').trim(), PRESET_DESC_MAX) : '';

    if (!name) {
      toastPreset('这套方案还没有名字', '预设名会印在卡片上，先写一个再存。', 'warn');
      if (nameEl && typeof nameEl.focus === 'function') nameEl.focus();
      return;
    }

    const id = newPresetId();
    const now = new Date().toISOString();
    const entry = Object.assign({
      id,
      name,
      desc,
      createdAt: now,
      updatedAt: now
    }, capturePresetSnapshot());

    /* 先把图快照出去、再写条目：反过来的话中途失败会留下一套「有条目没图」的方案 */
    const photosOk = await copyPhotosIntoPreset(id);
    if (!photosOk) {
      await clearPresetAssets(id);
      toastPreset('图片没能快照进这套方案', '覆盖图存在资源表里，这次没读到。为免存下半套方案，整次保存已撤回。', 'danger');
      return;
    }

    const next = presetList().concat([entry]);
    presetDraft = null;
    presetExpandedId = null;
    /* 先落盘再重绘：草稿卡要等条目真的进了 Store 才撤，
       否则重绘出来的是「草稿没了、新卡还没生出来」的空窗 */
    await commitPresets(next, '已存为预设「' + name + '」', '摆位、房间定义与覆盖图都已进这套方案。');
    renderPresets();
  }

  /** 点「新增」：拉出一张空白草稿卡，光标直接落在名字框里 */
  function openPresetDraft() {
    if (!presetOpen) return;
    if (presetDraft) {
      /* 草稿已经开着：再点一次就当收起，不叠第二张 */
      presetDraft = null;
      renderPresets();
      return;
    }
    if (userPresetCount() >= PRESET_MAX) {
      showPresetLimit();
      return;
    }
    presetDraft = {};
    presetExpandedId = null;
    renderPresets();

    const card = presetDraftCardOf();
    const nameEl = presetNameInputOf(card);
    if (presetBodyEl) presetBodyEl.scrollTop = 0;
    if (nameEl && typeof nameEl.focus === 'function') nameEl.focus();
  }

  function onPresetClick(ev) {
    const btn = ev.target.closest('[data-preset-act]');
    if (!btn) return;
    if (!presetBodyEl || !presetBodyEl.contains(btn)) return;

    const act = btn.getAttribute('data-preset-act') || '';
    const card = btn.closest('.retro-space-preset-card');
    const id = card ? (card.getAttribute('data-preset-id') || '') : '';

    if (act === 'toggle') { togglePreset(id); return; }
    if (act === 'save') { savePresetMeta(id); return; }
    if (act === 'switch') { switchToPreset(id); return; }
    if (act === 'delete') { deletePreset(id); return; }
    if (act === 'overwrite') { overwritePreset(id); return; }
    if (act === 'store') { storePresetDraft(); return; }
    if (act === 'cancel') { presetDraft = null; renderPresets(); }
  }

  /* ---------------- 家具锚点：数据与渲染 ---------------- */

  /** 位置钳制：任何来源（旧数据、手抖、拖动出界）都要落回图内 */
  function clamp01(v) {
    if (!Number.isFinite(v)) return 0.5;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /** 百分比写法统一走这里，避免各处拼字符串拼出 0.30000000000000004% */
  function pct(v) {
    return (Math.round(clamp01(v) * 10000) / 100) + '%';
  }

  /** 锚点 id：时间戳 + 随机尾巴，同一毫秒连点也不会撞 */
  function newAnchorId() {
    return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /**
   * 单条锚点归一化：把落盘数据洗成 { id, name, desc, x, y }。
   * 洗不出来的（缺坐标 / 非对象）直接丢 —— 宁可少一个锚点，
   * 也不要让一条坏数据把整层渲染带崩。
   */
  function anchorState(value) {
    return String(value ?? '').trim().slice(0, ANCHOR_DESC_MAX) || '干净整洁';
  }
  function cardSentence(value) {
    const text = value.trim().replace(/[\r\n]+/g, ' ');
    return !text || /[。！？.!?…；;：:，,、”’」』）)]$/.test(text) ? text : text + '。';
  }
  function normalizeAnchor(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const x = Number(raw.x);
    const y = Number(raw.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const name = String(raw.name == null ? '' : raw.name).trim().slice(0, ANCHOR_NAME_MAX);
    // 老存档没有 desc：补空串，读回后照旧能编辑、能导出
    const desc = String(raw.desc == null ? '' : raw.desc).trim().slice(0, ANCHOR_DESC_MAX);
    return {
      id: String(raw.id || newAnchorId()),
      ...(STAIR_DIRS.includes(raw.stair) ? { stair: raw.stair } : {}),
      name: name || '锚点',
      desc,
      state: anchorState(raw.state),
      x: clamp01(x),
      y: clamp01(y)
    };
  }

  /**
   * 按 id 取房间定义。取不到就回落到卧室 ——
   * 任何入口（含将来外部调用）都不该拿到 undefined 再一路崩下去。
   */
  function getRoomDef(roomId) {
    const id = String(roomId == null ? '' : roomId);
    for (let i = 0; i < ROOM_DEFS.length; i += 1) {
      if (ROOM_DEFS[i].id === id) return ROOM_DEFS[i];
    }
    for (let i = 0; i < ROOM_DEFS.length; i += 1) {
      if (ROOM_DEFS[i].id === ROOM_FALLBACK_ID) return ROOM_DEFS[i];
    }
    return ROOM_DEFS[0];
  }

  /* ---------------- 房间资料：名称与描述 ----------------
     出厂值写在 ROOM_DEFS；用户改过的字段存在 Store 的 space.rooms 里，
     形如 { bedroom: { zh, en, desc } }，只存改过的那几项。
     所有显示房间名的地方都走 roomZh / roomEn，改名后全链路一起变。 */

  const ROOM_ZH_MAX = 8;
  const ROOM_EN_MAX = 16;
  const ROOM_DESC_MAX = 40;

  function roomOverride(def) {
    const space = (window.Store && window.Store.space) ? window.Store.space : null;
    const all = space && space.rooms && typeof space.rooms === 'object' ? space.rooms : null;
    const one = all && def ? all[def.id] : null;
    return one && typeof one === 'object' ? one : {};
  }

  function roomText(def, field) {
    const v = roomOverride(def)[field];
    if (typeof v === 'string' && v.trim()) return v;
    return (def && def[field]) || '';
  }

  function roomZh(def) { return roomText(def, 'zh'); }
  function roomEn(def) { return roomText(def, 'en'); }

  /** 按字符截断：中文、emoji 都算一个字，不会切出半个字 */
  function clipChars(str, max) {
    return Array.from(str).slice(0, max).join('');
  }

  /**
   * 改名后原地刷新：九宫格格子、面板里的通道文案、舞台房间名与箭头文案。
   * 不整页重建布局 —— 失焦保存常发生在「点另一格」的途中，
   * 此刻把格子换掉会吞掉随后的那次点击。
   */
  function refreshRoomNames() {
    if (layoutBodyEl) {
      const cells = layoutBodyEl.querySelectorAll('.retro-space-layout-cell[data-room-id]');
      cells.forEach((cell) => {
        const def = getRoomDef(cell.getAttribute('data-room-id'));
        const zh = cell.querySelector('.retro-space-layout-cell-zh');
        const en = cell.querySelector('.retro-space-layout-cell-en');
        if (zh) zh.textContent = roomZh(def);
        if (en) en.textContent = roomEn(def);
        cell.setAttribute('title', roomZh(def));
      });
      const links = layoutBodyEl.querySelector('.retro-space-layout-panel-links');
      if (links && layoutSelectedId) renderChannels(links, layoutSelectedId);
    }
    syncRoomChrome();
  }

  /**
   * 通道变更：连接或断开一间屋子与它的紧邻房间。
   *
   * links 只声明一次，写在本格；断开时两侧都要清，重建时只写发起方。
   * 内置房的出厂 links 是常量，改动记在 space.rooms.builtinLinks 里，
   * refreshRoomDefs 会把覆盖值套回常量定义，重启后仍在。
   */
  function changeChannel(fromId, toId, connect) {
    const from = ROOM_DEFS.find((room) => room.id === fromId);
    const to = ROOM_DEFS.find((room) => room.id === toId);
    const side = adjacentSide(from, to);
    if (!side || Boolean(roomDoorSides(from, ROOM_DEFS)[side]) === connect) return;
    const all = { ...window.Store.space.rooms };
    for (const [room, peer] of [[from, to], [to, from]]) {
      const previous = room.links || [];
      const links = previous.filter((link) => link && link.to !== peer.id);
      if (room === from && connect) links.push({ to: toId, side });
      else if (links.length === previous.length) continue;
      if (room.custom) {
        all.custom = all.custom.map((item) => item.id === room.id ? { ...item, links } : item);
      } else {
        all.builtinLinks = { ...all.builtinLinks, [room.id]: links };
      }
    }
    persistRoomDefinitions(all);
    refreshRoomDefs();
    syncButtons();
    layoutBodyEl.querySelectorAll('.retro-space-layout-cell[data-room-id]').forEach((cell) => {
      const id = cell.dataset.roomId;
      if (id !== fromId && id !== toId) return;
      cell.querySelector('.retro-space-layout-door-outline')?.remove();
      cell.classList.remove('is-doored');
      appendRoomDoors(cell, getRoomDef(id), ROOM_DEFS);
    });
  }
  function renderChannels(host, id, expanded = host.dataset.channelsExpanded === '1') {
    host.replaceChildren();
    host.dataset.channelsExpanded = expanded ? '1' : '0';
    const room = getRoomDef(id);
    const doors = roomDoorSides(room, ROOM_DEFS);
    function button(label, action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.addEventListener('click', action);
      return btn;
    }
    const chips = document.createElement('div');
    chips.className = 'retro-space-channel-group';
    for (const side of ['up', 'right', 'down', 'left']) {
      const peer = doors[side];
      if (!peer) continue;
      const name = roomZh(getRoomDef(peer));
      const chip = document.createElement('span');
      chip.className = 'retro-space-channel-chip';
      chip.textContent = name;
      const remove = button('', () => {
        changeChannel(id, peer, false);
        renderChannels(host, id, expanded);
      });
      remove.setAttribute('aria-label', '删除与' + name + '的通道');
      remove.innerHTML = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
      chip.append(remove);
      chips.append(chip);
    }
    if (!chips.childElementCount) {
      const empty = document.createElement('span');
      empty.className = 'retro-space-channel-empty';
      empty.textContent = '暂无通道';
      chips.append(empty);
    }
    const toggle = button('创建通道', () => renderChannels(host, id, !expanded));
    toggle.className = 'retro-space-channel-toggle';
    toggle.setAttribute('aria-expanded', String(expanded));
    chips.append(toggle);
    host.append(chips);
    if (!expanded) return;
    const choices = document.createElement('div');
    choices.className = 'retro-space-channel-group';
    for (const peer of ROOM_DEFS) {
      const side = adjacentSide(room, peer);
      if (!side || doors[side]) continue;
      choices.append(button(roomZh(peer), () => {
        changeChannel(id, peer.id, true);
        renderChannels(host, id, true);
      }));
    }
    if (!choices.childElementCount) {
      const empty = document.createElement('span');
      empty.className = 'retro-space-channel-empty';
      empty.textContent = '暂无可连接的相邻房间';
      choices.append(empty);
    }
    host.append(choices);
  }
  /**
   * 只换选中态与面板，不重建九宫格。
   *
   * 重建过一次的教训：格子会在点击事件还在冒泡时就被替换掉，
   * 冒泡到抽屉遮罩上的那个 target 已经脱离 DOM，
   * 遮罩的 contains 判定落空、当成点了外面，整条侧栏直接收起来。
   * 顺带还解决了「点另一格时面板里没保存的字被一起扔掉」的问题。
   */
  function syncLayoutSelection() {
    if (!layoutBodyEl) return;

    const cells = layoutBodyEl.querySelectorAll('.retro-space-layout-cell[data-room-id]');
    let hostSection = null;

    cells.forEach((cell) => {
      const on = cell.getAttribute('data-room-id') === layoutSelectedId;
      cell.classList.toggle('is-selected', on);
      cell.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on) hostSection = cell.closest('.retro-space-layout-floor');
    });

    layoutBodyEl.querySelectorAll('[data-empty-key]').forEach((cell) => {
      const on = !!roomDraft && cell.dataset.emptyKey === roomDraft.key;
      cell.classList.toggle('is-selected', on);
      cell.setAttribute('aria-pressed', String(on));
      if (on) hostSection = cell.closest('.retro-space-layout-floor');
    });
    if (layoutPanelEl) layoutPanelEl.remove();
    layoutPanelEl = null;
    if (!hostSection) return;
    let panel;
    if (roomDraft && roomDraft.mode === 'select') {
      panel = document.createElement('button');
      panel.type = 'button';
      panel.className = 'retro-space-layout-create';
      panel.textContent = '新建房间';
      panel.addEventListener('click', () => {
        roomDraft.mode = 'create';
        syncLayoutSelection();
        layoutPanelEl.querySelector('.is-zh').focus();
      });
    } else {
      panel = createRoomPanel(layoutSelectedId ? getRoomDef(layoutSelectedId) : null);
    }
    hostSection.appendChild(panel);
    layoutPanelEl = panel;
  }

  /** 点同一格取消，点另一格切换 */
  function toggleLayoutRoom(roomId) {
    /* 先把正在编辑的输入框失焦存好，再换人：
       下面会把旧面板连同输入框一起撤掉 */
    commitLayoutEdits();
    dropDraftPhoto(roomDraft);
    roomDraft = null;
    layoutSelectedId = layoutSelectedId === roomId ? null : roomId;
    syncLayoutSelection();
  }

  /** 布局页收起前，把正在编辑的输入框失焦，触发保存 */
  function commitLayoutEdits() {
    const active = document.activeElement;
    if (active && layoutBodyEl && layoutBodyEl.contains(active) && typeof active.blur === 'function') {
      active.blur();
    }
  }

  /* ---------------- 房间图片：用户上传的覆盖图 ----------------
     本体存 IndexedDB assets，键为 space/roomPhoto.<房间id>；
     data-vault 的 space 块按 space/ 前缀导出、导入与清理，这里不用另外登记。
     内存里只缓存可直接上屏的 src（objectURL 或远端 URL），没有覆盖图就用 def.photo。
     换图不动锚点：锚点仍按 0~1 比例停在原处，由用户自己拖回去。 */
  const ROOM_PHOTO_PREFIX = 'space/roomPhoto.';
  const ROOM_PHOTO_MAX_EDGE = 1600;
  const ROOM_PHOTO_QUALITY = 0.86;
  const ROOM_PHOTO_ICON_PICK = '<svg viewBox="0 0 24 24" aria-hidden="true">'
    + '<rect x="3.5" y="5" width="17" height="14" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/>'
    + '<path d="m4 17 5-5 4 4 2.5-2.5L20 17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>'
    + '<circle cx="15.5" cy="9.5" r="1.4" fill="currentColor"/></svg>';
  const ROOM_PHOTO_ICON_RESET = '<svg viewBox="0 0 24 24" aria-hidden="true">'
    + '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'
    + '<path d="M4.5 4.5v4h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const roomPhotoSrc = Object.create(null);
  const roomPhotoBusy = new Set();
  const roomPhotoPanelSync = new WeakMap();
  function syncRoomPhotoPanel() {
    if (layoutOpen && layoutPanelEl) roomPhotoPanelSync.get(layoutPanelEl)?.();
  }
  /* 每次单间写入或整批重读都 +1；整批重读回来时代数已变，就丢掉这批旧结果 */
  let roomPhotoGen = 0;
  function roomPhotoKey(id) { return ROOM_PHOTO_PREFIX + id; }
  function roomPhotoOf(def) {
    if (!def) return CUSTOM_ROOM_PHOTO;
    return roomPhotoSrc[def.id] || def.photo || CUSTOM_ROOM_PHOTO;
  }
  function setStagePhoto(def) {
    const photo = $('retroSpacePhoto');
    const src = roomPhotoOf(def);
    if (photo && photo.getAttribute('src') !== src) photo.setAttribute('src', src);
  }
  function revokePhotoSrc(src) {
    if (src && window.Storage && typeof window.Storage.revokeAssetSrc === 'function') window.Storage.revokeAssetSrc(src);
  }
  /** 换掉某间房的缓存 src：先让舞台换上新图，再释放旧 objectURL */
  function replaceRoomPhotoSrc(id, src) {
    roomPhotoGen++;
    const old = roomPhotoSrc[id];
    if (src) roomPhotoSrc[id] = src; else delete roomPhotoSrc[id];
    if (currentRoom === id) setStagePhoto(getRoomDef(id));
    syncRoomPhotoPanel();
    if (old && old !== src) revokePhotoSrc(old);
  }
  /** 启动链路上整批读一次；多次调用幂等，晚到的旧批次会被代数闸丢弃 */
  async function loadRoomPhotos() {
    const S = window.Storage;
    if (!S || typeof S.listAssetKeys !== 'function' || typeof S.getAssetSrc !== 'function') return;
    const gen = ++roomPhotoGen;
    const keys = await S.listAssetKeys(ROOM_PHOTO_PREFIX);
    const next = Object.create(null);
    for (const k of keys) {
      const src = await S.getAssetSrc(k);
      if (src) next[k.slice(ROOM_PHOTO_PREFIX.length)] = src;
    }
    if (gen !== roomPhotoGen) { Object.values(next).forEach(revokePhotoSrc); return; }
    const old = Object.values(roomPhotoSrc);
    Object.keys(roomPhotoSrc).forEach((k) => { delete roomPhotoSrc[k]; });
    Object.assign(roomPhotoSrc, next);
    setStagePhoto(getRoomDef(currentRoom));
    syncRoomPhotoPanel();
    old.forEach(revokePhotoSrc);
  }
  async function saveRoomPhoto(id, value) {
    const S = window.Storage;
    await S.setAsset(roomPhotoKey(id), value);
    replaceRoomPhotoSrc(id, await S.getAssetSrc(roomPhotoKey(id)));
  }
  async function clearRoomPhoto(id) {
    await window.Storage.removeAsset(roomPhotoKey(id));
    replaceRoomPhotoSrc(id, null);
  }
  function toastRoomPhoto(message, detail, type) {
    if (window.RetroToast) window.RetroToast.show({ tag: 'SYSTEM 房间图片', message, detail, type });
  }
  /** 新建草稿里暂存的图：没有房间 id 之前不落盘，保存或取消时释放预览 */
  function dropDraftPhoto(draft) {
    if (!draft) return;
    if (draft.photoPreview && draft.photoPreview.startsWith('blob:')) URL.revokeObjectURL(draft.photoPreview);
    draft.photoPreview = null;
    draft.photoAsset = null;
  }
  /**
   * 面板顶部的图片块：横向预览 + 下方两枚并排按钮。
   * 编辑已有房间时选完图立即落盘；新建草稿先暂存，点「保存」建好房间后再写入。
   */
  function createPhotoBlock(panel, def, draft, save) {
    const creating = draft.mode === 'create';
    const busyKey = creating ? draft : def.id;
    const wrap = document.createElement('div'); wrap.className = 'retro-space-layout-photo';
    const frame = document.createElement('div'); frame.className = 'retro-space-layout-photo-frame';
    const img = document.createElement('img'); img.alt = ''; img.draggable = false; img.decoding = 'async';
    frame.appendChild(img);
    const actions = document.createElement('div'); actions.className = 'retro-space-layout-photo-actions';
    const pick = document.createElement('button'); pick.type = 'button'; pick.className = 'retro-space-layout-panel-btn is-photo-pick';
    pick.innerHTML = ROOM_PHOTO_ICON_PICK + '<span>更换图片</span>';
    const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'retro-space-layout-panel-btn is-photo-reset';
    reset.innerHTML = ROOM_PHOTO_ICON_RESET + '<span>恢复默认</span>';
    actions.append(pick, reset);
    wrap.append(frame, actions);
    const sync = () => {
      const busy = roomPhotoBusy.has(busyKey);
      const src = creating ? (draft.photoPreview || CUSTOM_ROOM_PHOTO) : roomPhotoOf(def);
      if (img.getAttribute('src') !== src) img.src = src;
      pick.disabled = busy;
      reset.disabled = busy || (creating ? !draft.photoAsset : !roomPhotoSrc[def.id]);
      if (creating) save.disabled = busy;
      const remove = panel.querySelector('.is-delete');
      if (remove && !creating) remove.disabled = busy;
    };
    const canChange = () => creating ? draft === roomDraft : getRoomDef(def.id)?.id === def.id;
    const setBusy = (busy) => {
      if (busy) roomPhotoBusy.add(busyKey); else roomPhotoBusy.delete(busyKey);
      syncRoomPhotoPanel();
    };
    roomPhotoPanelSync.set(panel, sync);
    sync();
    pick.addEventListener('click', () => {
      if (!window.ImagePicker || typeof window.ImagePicker.open !== 'function') return;
      window.ImagePicker.open({
        title: '更换房间图片',
        onSelect: async (res) => {
          if (!res || roomPhotoBusy.has(busyKey) || !canChange()) return;
          setBusy(true);
          try {
            let asset;
            if (res.type === 'file' && res.file) {
              asset = await window.Storage.compressImage(res.file, ROOM_PHOTO_MAX_EDGE, ROOM_PHOTO_QUALITY);
            } else if (res.type === 'url' && res.url) {
              asset = res.url;
            } else {
              return;
            }
            if (!canChange()) return;
            if (creating) {
              const preview = asset instanceof Blob ? URL.createObjectURL(asset) : asset;
              dropDraftPhoto(draft);
              draft.photoAsset = asset;
              draft.photoPreview = preview;
            } else {
              await saveRoomPhoto(def.id, asset);
            }
          } catch (e) {
            toastRoomPhoto('图片保存失败', '图片未能写入，房间仍使用原来的图片。', 'danger');
          } finally {
            setBusy(false);
          }
        }
      });
    });
    reset.addEventListener('click', async () => {
      if (creating) { dropDraftPhoto(draft); sync(); return; }
      setBusy(true);
      try {
        const message = '恢复这个房间的默认图片？上传的图片会被删除。';
        const ok = window.RetroModal && typeof window.RetroModal.confirm === 'function'
          ? await window.RetroModal.confirm({ tag: '房间图片', message })
          : window.confirm(message);
        if (ok && canChange()) await clearRoomPhoto(def.id);
      } catch (e) {
        toastRoomPhoto('恢复失败', '图片未能删除，请稍后再试。', 'danger');
      } finally {
        setBusy(false);
      }
    });
    return wrap;
  }
  let roomDraft = null;
  function createRoomPanel(def) {
    const panel = document.createElement('div'); panel.className = 'retro-space-layout-panel';
    const draft = roomDraft || { mode: 'edit', id: layoutSelectedId };
    const values = draft.mode === 'create' ? draft : { zh: roomText(def, 'zh'), en: roomText(def, 'en'), desc: roomText(def, 'desc') };
    const inputs = {};
    [['en', ROOM_EN_MAX, '英文名称'], ['zh', ROOM_ZH_MAX, '中文名称'], ['desc', ROOM_DESC_MAX, '房间描述']].forEach((item) => {
      const input = document.createElement('input'); input.type = 'text'; input.className = 'retro-space-layout-input is-' + item[0];
      input.value = values[item[0]] || ''; input.placeholder = item[2]; input.setAttribute('aria-label', item[2]);
      input.autocomplete = 'off'; input.spellcheck = false; inputs[item[0]] = input;
    });
    const names = document.createElement('div'); names.className = 'retro-space-layout-panel-names'; names.append(inputs.en, inputs.zh);
    panel.appendChild(createPanelRow('名称', names)); panel.appendChild(createPanelRow('描述', inputs.desc));
    if (def) {
      const links = document.createElement('div');
      links.className = 'retro-space-layout-panel-links';
      renderChannels(links, def.id);
      panel.appendChild(createPanelRow('通道', links));
      panel.appendChild(createPanelRow('楼梯', renderStairs(def)));
    }
    const actions = document.createElement('div'); actions.className = 'retro-space-layout-actions';
    const save = document.createElement('button'); save.type = 'button'; save.className = 'retro-space-layout-panel-btn is-save'; save.textContent = '保存';
    save.addEventListener('click', () => saveRoomDraft(draft, inputs)); actions.appendChild(save);
    if (draft.mode === 'create' || def.custom) {
      const del = document.createElement('button'); del.type = 'button'; del.className = 'retro-space-layout-panel-btn is-delete'; del.textContent = draft.mode === 'create' ? '取消' : '删除';
      del.addEventListener('click', () => draft.mode === 'create' ? cancelRoomDraft() : deleteCustomRoom(def.id)); actions.appendChild(del);
    }
    panel.appendChild(actions);
    panel.prepend(createPhotoBlock(panel, def, draft, save));
    return panel;
  }
  function saveRoomDraft(draft, inputs) {
    if (draft.mode === 'create' && (draft !== roomDraft || roomPhotoBusy.has(draft))) return;
    const vals = {};
    ['zh', 'en', 'desc'].forEach((key) => { vals[key] = clipChars(String(inputs[key].value || '').trim(), key === 'zh' ? ROOM_ZH_MAX : key === 'en' ? ROOM_EN_MAX : ROOM_DESC_MAX); });
    if (draft.mode === 'create' && !vals.zh) { inputs.zh.focus(); return; }
    const all = Object.assign({}, window.Store && window.Store.space && window.Store.space.rooms || {});
    if (draft.mode === 'create') {
      const custom = Array.isArray(all.custom) ? all.custom.slice() : [];
      const id = 'custom-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
      const n = custom.length + 1;
      custom.push({ id, zh: vals.zh, en: vals.en || ('ROOM ' + String(n).padStart(2, '0')), desc: vals.desc,
        floor: draft.floor, grid: draft.grid, links: [], custom: true });
      all.custom = custom; persistRoomDefinitions(all); refreshRoomDefs(); roomDraft = null;
      if (draft.photoAsset) {
        roomPhotoBusy.add(id);
        saveRoomPhoto(id, draft.photoAsset)
          .catch(() => toastRoomPhoto('图片保存失败', '房间已建好，但图片未能写入，可以在面板里重新更换。', 'danger'))
          .finally(() => {
            dropDraftPhoto(draft);
            roomPhotoBusy.delete(id);
            syncRoomPhotoPanel();
          });
      }
      layoutSelectedId = id; renderLayout();
    } else {
      const def = getRoomDef(draft.id);
      if (def.custom) {
        all.custom = all.custom.map((item) => item.id === def.id ? { ...item, zh: vals.zh || def.zh, en: vals.en || def.en, desc: vals.desc } : item);
        delete all[def.id];
      } else {
        const overrides = Object.fromEntries(Object.entries(vals).filter(([key, value]) => value && value !== def[key]));
        if (Object.keys(overrides).length) all[def.id] = overrides;
        else delete all[def.id];
      }
      persistRoomDefinitions(all); roomDraft = null; refreshRoomDefs(); refreshRoomNames(); syncLayoutSelection();
    }
  }
  function persistRoomDefinitions(all) {
    try { const pending = window.Store && window.Store.save && window.Store.save('space.rooms', all); if (pending && pending.catch) pending.catch(() => {}); } catch (e) { /* ignore */ }
  }
  function cancelRoomDraft() { dropDraftPhoto(roomDraft); roomDraft = null; syncLayoutSelection(); }
  function deleteCustomRoom(id) {
    const ask = window.RetroModal && typeof window.RetroModal.confirm === 'function'
      ? window.RetroModal.confirm({ tag: '删除房间', message: '删除这个房间？房间资料、通道与家具锚点会一并清除。' })
      : Promise.resolve(window.confirm('删除这个房间？房间资料、通道与家具锚点会一并清除。'));
    Promise.resolve(ask).then((ok) => {
      if (!ok) return;
      if (ROOM_DEFS.some((room) => room.id === id && room.custom)) deleteRooms([id]);
    });
  }
  function resetLayoutSelection() {
    dropDraftPhoto(roomDraft);
    roomDraft = null;
    layoutSelectedId = null;
    renderLayout();
  }
  function deleteRooms(ids, floor) {
    const removed = new Set(ids);
    const all = { ...roomsData(), stairs: stairTable(removed) };
    const affected = new Set(ROOM_DEFS.filter((room) => !removed.has(room.id) && STAIR_DIRS.some(
      (direction) => removed.has(stairPeer(room, direction)?.id))).map((room) => room.id));
    const clean = (links) => Array.isArray(links) ? links.filter((link) => link && !removed.has(link.to)) : [];
    all.custom = (Array.isArray(all.custom) ? all.custom : []).filter((item) => item && !removed.has(item.id))
      .map((item) => ({ ...item, links: clean(item.links) }));
    if (all.builtinLinks) all.builtinLinks = Object.fromEntries(Object.entries(all.builtinLinks)
      .filter(([id, links]) => !removed.has(id) && Array.isArray(links)).map(([id, links]) => [id, clean(links)]));
    if (floor) all.floors = FLOOR_DEFS.map((def) => def.id).filter((id) => id !== floor && id !== 'f1');
    ids.forEach((id) => {
      delete all[id];
      delete anchorsByRoom[id];
      delete roomLoaded[id];
      clearRoomPhoto(id).catch(() => {});
    });
    if (ids.length) abortRoomSwitch();
    updateStairSettings(all, affected);
    refreshRoomDefs();
    if (removed.has(currentRoom)) {
      closeAnchorPanel();
      applyRoom(ROOM_FALLBACK_ID);
      resetToLeft();
    } else syncButtons();
    if (floor) layoutFloorId = 'f1';
    resetLayoutSelection();
  }
  function renderStairs(room) {
    const body = document.createElement('div');
    body.className = 'retro-space-stair-controls';
    // 已有楼梯与通道同一套胶囊：名字 + 后面的叉
    const chips = document.createElement('div');
    chips.className = 'retro-space-channel-group';
    STAIR_DIRS.forEach((dir) => {
      const peer = stairPeer(room, dir);
      if (!peer) return;
      const chip = document.createElement('span');
      chip.className = 'retro-space-channel-chip';
      chip.textContent = STAIR_LABEL[dir] + ' · ' + roomZh(peer);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('aria-label', '删除' + STAIR_LABEL[dir] + '楼梯');
      remove.innerHTML = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
      remove.addEventListener('click', () => changeStairs(room.id, [dir], false));
      chip.append(remove);
      chips.append(chip);
    });
    if (!chips.childElementCount) {
      const empty = document.createElement('span');
      empty.className = 'retro-space-channel-empty';
      empty.textContent = '暂无楼梯';
      chips.append(empty);
    }
    const { details, options } = layoutMenu('创建楼梯', 'retro-space-stair-menu');
    [['往上', ['up']], ['往下', ['down']], ['上下', STAIR_DIRS]].forEach(([label, dirs]) => {
      const missing = dirs.filter((dir) => !stairCandidate(room, dir));
      const reason = missing.length ? missing.map((dir) => STAIR_LABEL[dir]).join('、') + '同格无房间'
        : dirs.every((dir) => stairPeer(room, dir)) ? '已连接' : '';
      options.appendChild(layoutAction(label, () => changeStairs(room.id, dirs, true), reason));
    });
    chips.append(details);
    body.append(chips);
    return body;
  }
  function changeStairs(id, dirs, add) {
    commitLayoutEdits();
    const room = ROOM_DEFS.find((def) => def.id === id);
    if (!room) return;
    const pairs = dirs.map((dir) => [dir, stairCandidate(room, dir)]);
    if (pairs.some(([, peer]) => !peer)) return;
    const stairs = stairTable();
    const affected = new Set([id]);
    function set(key, dir) {
      const next = (stairs[key] || []).filter((value) => value !== dir);
      if (add) next.push(dir);
      if (next.length) stairs[key] = next;
      else delete stairs[key];
    }
    pairs.forEach(([dir, peer]) => { affected.add(peer.id); set(id, dir); set(peer.id, OPPOSITE_SIDE[dir]); });
    updateStairSettings({ ...roomsData(), stairs }, affected);
    // 只换楼梯控件，保留尚未保存的名称与描述。
    layoutPanelEl?.querySelector('.retro-space-stair-controls')?.replaceWith(renderStairs(room));
    layoutBodyEl?.querySelectorAll('[data-room-id]').forEach((cell) => {
      if (affected.has(cell.dataset.roomId)) refreshCellStairs(cell, getRoomDef(cell.dataset.roomId));
    });
  }
  function createPanelRow(labelText, content) {
    const row = document.createElement('div'); row.className = 'retro-space-layout-panel-row';
    const label = document.createElement('span'); label.className = 'retro-space-layout-panel-label'; label.textContent = labelText;
    row.append(label, content); return row;
  }


  /**
   * 取某个房间的锚点桶，没有就现建一个空数组。
   * 全模块唯一的桶入口：读盘、写盘、切房、导入导出都从这里拿数组，
   * 于是「同一间屋子永远只有一条数组」这件事有唯一保证点。
   */
  function getRoomBucket(roomId) {
    const def = getRoomDef(roomId);
    if (!Object.prototype.hasOwnProperty.call(anchorsByRoom, def.id)) {
      anchorsByRoom[def.id] = [];
    }
    return anchorsByRoom[def.id];
  }

  /**
   * 从 Store 读回「当前房间」的锚点。Store 未就绪时得到空数组，界面照样跑。
   *
   * 两个必须守住的点：
   *   1. 按 currentRoom 的 storeField 去 Store.space 取字段，不写死某间屋子 ——
   *      写死的话切到入户厅就读到卧室的锚点，两间屋子的东西会互相踩。
   *   2. 原地 length = 0 + push，绝不整体重新赋值 ——
   *      anchorList 必须始终是桶那个对象本身，一旦换成新数组就断开引用，
   *      之后写盘写的是另一个数组，画面和存储会分家。
   */
  function readRoomAnchors(def) {
    const space = window.Store?.space;
    const raw = def.custom ? (Array.isArray(space?.rooms?.custom)
      ? space.rooms.custom.find((item) => item?.id === def.id)?.anchors : null) : space?.[def.storeField];
    return Array.isArray(raw) ? raw.map(normalizeAnchor).filter(Boolean) : [];
  }
  function syncStairAnchors(def, bucket, table = roomsData().stairs || {}) {
    const wanted = new Set(STAIR_DIRS.filter((dir) => stairPeer(def, dir, table)));
    for (let i = 0; i < bucket.length;) {
      const anchor = bucket[i];
      if (!anchor.stair && !anchor.id.startsWith(STAIR_PREFIX)) { i++; continue; }
      if (!wanted.delete(anchor.stair)) { bucket.splice(i, 1); continue; }
      anchor.id = STAIR_PREFIX + anchor.stair;
      i++;
    }
    wanted.forEach((dir) => bucket.push({ id: STAIR_PREFIX + dir, stair: dir, name: '楼梯', desc: '',
      x: dir === 'up' ? 0.37 : 0.63, y: 0.57 }));
  }
  function updateStairSettings(all, affected) {
    const writes = [];
    affected.forEach((id) => {
      const def = getRoomDef(id);
      const bucket = roomLoaded[id] ? getRoomBucket(id) : readRoomAnchors(def);
      syncStairAnchors(def, bucket, all.stairs);
      const payload = bucket.map(compactAnchor);
      if (def.custom) all.custom = all.custom.map((item) => item.id === id ? { ...item, anchors: payload } : item);
      else writes.push([def.storePath, payload]);
    });
    persistRoomDefinitions(all);
    writes.forEach(([path, payload]) => { window.Store?.save?.(path, payload)?.catch(() => {}); });
    if (affected.has(currentRoom)) renderAnchors();
  }
  function loadAnchorsFromStore() {
    const def = getRoomDef(currentRoom);
    const bucket = getRoomBucket(def.id);
    const normalized = readRoomAnchors(def);
    bucket.length = 0;
    normalized.forEach((anchor) => bucket.push(anchor));
    syncStairAnchors(def, bucket);
    anchorList = bucket;
    roomLoaded[def.id] = true;
  }

  /* ---------------- 换房间 ---------------- */

  /** 房间名和方向箭头都随当前房间更新。 */
  function syncRoomChrome() {
    const def = getRoomDef(currentRoom);
    if (roomLabelZhEl) roomLabelZhEl.textContent = roomZh(def);
    if (roomLabelEnEl) roomLabelEnEl.textContent = roomEn(def);
    syncButtons();
  }
  /**
   * 真正把界面切到某个房间：换图 + 挂上该房间的锚点桶 + 重绘。
   *
   * 几何一行都不用重算：两张房间图同为 1024×1024，
   * --rs-visible / --rs-gap / --rs-photo-h 那套量法对谁都成立；
   * 换图后 img 的 load 事件仍会把 applySide + measureGap 再跑一遍兜底。
   */
  function applyRoom(roomId) {
    const def = getRoomDef(roomId);
    currentRoom = def.id;

    // 这间屋子第一次来才读盘；之后一律用内存里的桶，免得冲掉未保存的改动
    if (!roomLoaded[def.id]) loadAnchorsFromStore();
    // 无论是否刚读盘，都把 anchorList 指到本房间那个桶对象上
    anchorList = getRoomBucket(def.id);

    setStagePhoto(def);

    renderAnchors();
    syncAnchorCount();
    syncRoomChrome();
  }

  /**
   * 横向穿门后停在目标房间的门口，纵向穿门后停在默认左端。
   * 编辑态不切房 —— 按钮在编辑态本来就藏起来了，这里再兜一层，
   * 免得有人从控制台或键盘路径进编辑态时把锚点编辑中途换到另一间屋子。
   *
   * 换房不走平移，走暗场：淡出 → 换图并瞬时归位 → 淡入。
   * 理由见 css 里那段「换房的暗场」注释：三间屋子不是并排在同一张长图上，
   * 横向挪镜头会让人误读空间关系；跨过去应该像穿过一道门。
   *
   * 分工刻意做成 JS 只管时机、CSS 只管渐变：
   * 这里的三个时间点靠定时器踩，画面深浅全由 transition 负责，
   * 于是关掉动效的用户（prefers-reduced-motion）在 CSS 层就已经拿到瞬切，
   * JS 这边只要把时长读成 0 就自然跟着退化。
   */
  function switchRoom(roomId) {
    if (anchorEditing) return false;
    if (roomSwitching) return false;
    const from = getRoomDef(currentRoom);
    const def = ROOM_DEFS.find((room) => room.id === roomId);
    if (!def || !Object.values(roomDoorSides(from, ROOM_DEFS)).includes(def.id)) return false;
    return transitionToRoom(def, stageSide(def, adjacentSide(def, from)) === 'right' ? 'right' : 'left');
  }
  function switchByStair(dir) {
    if (anchorEditing || roomSwitching) return false;
    const peer = stairPeer(getRoomDef(currentRoom), dir);
    return peer ? transitionToRoom(peer, 'left') : false;
  }
  function transitionToRoom(def, arrivalSide) {
    /*
     * 换房等于换一屋子家具：浮层里展示的那条锚点已经不在视野里了，
     * 直接留着会变成一张指着空处的卡片。放在门位校验之后，
     * 免得一次被拒的换房请求顺手把浮层收掉。收起走淡出，不打断暗场。
     */
    closeAnchorPanel();

    const fadeMs = fadeDurationMs();
    // 关掉动效的人不走暗场，见下方 masked 的说明
    const masked = fadeMs > 0;
    roomSwitching = true;
    isMoving = false;
    const epoch = beginRoomSwitchEpoch();

    if (masked && pageEl) pageEl.classList.add('is-room-switching');

    // 画面全黑（或瞬切）时才换图 + 归位：
    // 归零之所以不会滑出新图，靠的是 is-room-switching 把 transform 过渡压成 0s；
    // 关掉动效时 CSS 已经把过渡压到 0.001s，本身就不滑，于是不需要这层黑。
    const commit = () => {
      if (epoch !== roomSwitchEpoch) return;
      applyRoom(def.id);
      isMoving = false;
      applySide(arrivalSide);
      // 图片换完才开始等它可渲染，避免首次进新房间先闪白底
      waitPhotoReady(epoch, () => {
        if (epoch !== roomSwitchEpoch) return;
        if (masked && pageEl) pageEl.classList.remove('is-room-switching');
        roomSwitching = false;
        // 摘类之后按钮态才按新房间重新算，否则会留着上一间屋子的箭头文案
        syncButtons();
        clearRoomSwitchTimers();
      });
    };
    if (masked) scheduleRoomSwitchStep(commit, fadeMs);
    else commit();

    return true;
  }

  /**
   * 单程暗场时长。CSS 与 JS 各写一遍时长是不得已：
   * CSS 那边要给 transition 用，JS 这边要踩「何时换图」，两处必须对齐。
   * 关掉动效时返回 0，暗场退化成同帧硬切，不给用户留一段空黑。
   */
  function fadeDurationMs() {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
    } catch (e) {
      /* ignore */
    }
    return ROOM_FADE_MS;
  }

  /**
   * 开一单新的暗场：作废所有在途回调，再记下这一单的世代号。
   * 连点时第二单会在这里把第一单的定时器连同回调一起作废，
   * 不会出现「第一单醒来把第二单刚加的类摘掉」这种乱序。
   */
  function beginRoomSwitchEpoch() {
    roomSwitchEpoch += 1;
    clearRoomSwitchTimers();
    // 上一单可能停在「图已挂监听、还没等到 load」的状态，这里一并摘掉，
    // 否则监听器会跟着元素一直留着，下次换房时新旧两批一起被触发
    releaseRoomSwitchPhoto();
    return roomSwitchEpoch;
  }

  /** 登记一个暗场定时器；回调醒来先校验世代号，过期就自己作废 */
  function scheduleRoomSwitchStep(fn, delay) {
    if (delay <= 0) {
      // 0 也别直接同步跑：同步跑会让「加类」与「摘类」落在同一帧，
      // 浏览器把两帧的样式合成一次，暗场根本没发生，但状态位已经走完了。
      // 让出一帧，保证类名至少被渲染过一次，退化才是「瞬切」而不是「没发生」。
      requestAnimationFrame(fn);
      return;
    }
    const id = window.setTimeout(() => {
      roomSwitchTimers = roomSwitchTimers.filter((t) => t !== id);
      fn();
    }, delay);
    roomSwitchTimers.push(id);
  }

  /** 清空在途的暗场定时器（只清定时器，不动状态位） */
  function clearRoomSwitchTimers() {
    roomSwitchTimers.forEach((id) => window.clearTimeout(id));
    roomSwitchTimers = [];
  }

  /** 摘掉等图时挂的 load/error 监听；没有挂着时是空操作 */
  function releaseRoomSwitchPhoto() {
    if (!roomSwitchDetach) return;
    roomSwitchDetach();
    roomSwitchDetach = null;
  }

  /**
   * 等新图能画出来再淡入。已经缓存过的图是同步可用的，直接回调；
   * 没缓存的（第一次进盥洗室）等 load/decode，最多等 ROOM_PHOTO_WAIT_MS。
   * 图片坏了也一样到点放行 —— 宁可让人看见一张空白，也不能永远停在黑里。
   */
  function waitPhotoReady(epoch, done) {
    const photo = $('retroSpacePhoto');
    // load 与 error 各挂一个一次性监听、外加一条超时，三条路径都会走到 pass，
    // 所以必须自带「已经放行过」的闸，否则同一次换房会被摘两遍类。
    let settled = false;
    const pass = () => {
      if (settled) return;
      settled = true;
      // 三条放行路径（load / error / 超时）共用这一次摘除，重复调用也安全
      if (roomSwitchDetach) {
        roomSwitchDetach();
        roomSwitchDetach = null;
      }
      if (epoch !== roomSwitchEpoch) return;
      /*
       * 让新图先占一帧再淡入。
       * 图在缓存里时 complete 为 true，调 src 的同一帧就能走 pass，
       * 但浏览器要到下一帧才真的把它画上去；此时摘类淡入，
       * 亮起来的最初一帧可能还是旧画面。多等一帧就没有这个缝。
       */
      requestAnimationFrame(() => {
        if (epoch !== roomSwitchEpoch) return;
        // 换的是另一张图，留白与锚点层几何都要按新图重测一次
        measureGap();
        done();
      });
    };
    if (!photo) {
      scheduleRoomSwitchStep(pass, fadeDurationMs());
      return;
    }
    // complete 且 naturalWidth 有值 = 已在缓存里，这一帧就能画
    if (photo.complete && photo.naturalWidth > 0) {
      pass();
      return;
    }
    // 超时也走 scheduleRoomSwitchStep 登记，被打断时能一起清掉
    scheduleRoomSwitchStep(pass, ROOM_PHOTO_WAIT_MS);
    photo.addEventListener('load', pass);
    photo.addEventListener('error', pass);
    // 不靠 { once: true }：它只在被动触发时摘，超时路径上会留一辈子。
    // 统一在放行前自己摘，重复调用也安全。
    const detach = () => {
      photo.removeEventListener('load', pass);
      photo.removeEventListener('error', pass);
    };
    roomSwitchDetach = detach;
  }

  /**
   * 暗场中途被外力打断（关页面、转屏、编辑态介入）时的统一收尾。
   * 不这么做的话，画面会停在半透明 —— 类名挂着、没人摘。
   * 收尾取「直接到位」而不是「把淡入补完」：能打断暗场的都不是用户想继续看房，
   * 直接瞬切到真相更安全。
   */
  function abortRoomSwitch() {
    roomSwitchEpoch += 1;
    clearRoomSwitchTimers();
    releaseRoomSwitchPhoto();
    roomSwitching = false;
    if (pageEl) pageEl.classList.remove('is-room-switching');
  }

  /**
   * 读回 + 重绘，启动链路上的统一入口。
   * 会被调用多次（init / Boot.onReady / store-ready），每次都是幂等重读，
   * 只重画不写盘；编辑态时直接跳过，免得把还没保存的改动冲掉。
   *
   * 读的是「当前房间」那一桶，所以切房后这条链路依然正确；
   * 同时把 roomLoaded 整个清空 —— 这几条启动链路的存在本身，
   * 就是为了兜「Store 还没 load 完」的窗口期，标记不清空的话
   * 第一次读到的空数组会被当成最终值。
   */
  function refreshAnchorsFromStore() {
    anchorSceneRevision += 1;
    refreshRoomDefs();
    /* 房间覆盖图在 assets 表，不随 Store 装载；每次启动链路都重读，导入存档后也能跟上 */
    loadRoomPhotos().catch(() => {});
    /* 房间名可能被用户改过（space.rooms），Store 晚到时这里补刷一次舞台标注与箭头文案 */
    syncRoomChrome();
    if (anchorEditing) return;
    ROOM_DEFS.forEach((def) => { delete roomLoaded[def.id]; });
    loadAnchorsFromStore();
    renderAnchors();
    /* 整表重载（启动链路 / 导入存档）后，浮层里那件家具可能已经不在了 */
    if (anchorPanelOpen && anchorPanelAnchorId && !findAnchorData(anchorPanelAnchorId)) closeAnchorPanel();
    if (anchorPanelOpen) renderAnchorHistory();
    if (consoleOpen) syncSpaceAssistantCard();
  }

  /** 计数跟着列表走，编辑工具条上那个数字不会和画面上的锚点数对不上 */
  function syncAnchorCount() {
    if (anchorCountEl) anchorCountEl.textContent = String(anchorList.length);
  }

  /**
   * 把某个房间的锚点写进它自己的存储键。返回 Promise<boolean>。
   * 写的是归一化后的精简字段（id/name/desc/x/y），不夹带任何渲染态。
   *
   * 卧室写 space.anchors、入户厅写 space.entryAnchors，各写各的键，互不覆盖。
   * 单独抽出来是因为导入需要「一次把好几个房间分别写盘」。
   */
  async function persistRoom(roomId, update) {
    if (!window.Store || typeof window.Store.save !== 'function') return false;
    const def = getRoomDef(roomId);
    const bucket = getRoomBucket(def.id);
    const payload = bucket.map((item) => compactAnchor(update?.id === item.id ? { ...item, state: update.state } : item));
    const options = update ? { persistFirst: true } : undefined;
    try {
      if (def.custom) {
        const all = window.Store.space.rooms;
        const custom = all.custom.map((item) => item.id === def.id ? { ...item, anchors: payload } : item);
        return await window.Store.save('space.rooms', { ...all, custom }, options);
      }
      return await window.Store.save(def.storePath, payload, options);
    } catch (e) {
      return false;
    }
  }

  /** 写当前房间。编辑态保存、导入之后都走这条 */
  async function persistAnchors() {
    return persistRoom(currentRoom);
  }

  /** 叉叉用的那条斜线：纯 SVG 路径，无 emoji */
  const ANCHOR_CLOSE_PATH = 'M5.7 4.3 12 10.6 18.3 4.3 19.7 5.7 13.4 12 19.7 18.3 '
    + '18.3 19.7 12 13.4 5.7 19.7 4.3 18.3 10.6 12z';

  /**
   * 全量重建锚点层。
   * 锚点数量是「屋里有几件东西」的量级，几十条顶天，
   * 全量重建比维护增量 diff 省事得多，也不会出现残留 DOM。
   *
   * 重建同时决定两件事：
   *   1. 编辑态才给 tabindex 与叉叉，普通模式锚点只是贴在墙上的标注。
   *   2. 层的 aria-hidden 跟着开合，编辑时读屏能读到锚点按钮。
   */
  function renderAnchors() {
    if (!anchorLayerEl) return;
    anchorLayerEl.innerHTML = '';

    anchorList.forEach((a) => {
      const el = document.createElement('div');
      el.className = 'retro-space-anchor';
      el.dataset.rsAnchorId = a.id;
      el.style.left = pct(a.x);
      el.style.top = pct(a.y);
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', a.name + (a.stair ? '（' + STAIR_LABEL[a.stair] + '）' : '（家具锚点）'));
      if (anchorEditing || a.stair) el.tabIndex = 0;
      if (a.stair) el.addEventListener('keydown', (event) => {
        if (!anchorEditing && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          event.stopPropagation();
          switchByStair(a.stair);
        }
      });

      const dot = document.createElement('span');
      dot.className = 'retro-space-anchor-dot';
      dot.setAttribute('aria-hidden', 'true');
      el.appendChild(dot);

      const nameEl = document.createElement('span');
      nameEl.className = 'retro-space-anchor-name';
      nameEl.textContent = a.name;
      el.appendChild(nameEl);

      if (a.stair) {
        const badge = document.createElement('span');
        badge.className = 'retro-space-anchor-stair-badge';
        badge.innerHTML = stairIcon(a.stair);
        nameEl.appendChild(badge);
        anchorLayerEl.appendChild(el);
        return;
      }
      const del = document.createElement('button');
      del.className = 'retro-space-anchor-del';
      del.type = 'button';
      del.setAttribute('aria-label', '删除锚点 ' + a.name);
      del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'
        + ANCHOR_CLOSE_PATH + '"/></svg>';
      el.appendChild(del);

      anchorLayerEl.appendChild(el);
    });

    anchorLayerEl.setAttribute('aria-hidden', anchorEditing || anchorList.some((anchor) => anchor.stair) ? 'false' : 'true');
    syncAnchorCount();
  }

  /** 按 id 找回已渲染的节点（新增 / 落定反馈都靠它） */
  function findAnchorEl(id) {
    if (!anchorLayerEl) return null;
    const nodes = anchorLayerEl.querySelectorAll('.retro-space-anchor');
    for (let i = 0; i < nodes.length; i += 1) {
      if (nodes[i].dataset.rsAnchorId === id) return nodes[i];
    }
    return null;
  }

  /** 刚落位 / 刚改名的短促反馈：加类触发一次 CSS 动画，动画完再摘掉 */
  function playAnchorLand(el) {
    if (!el) return;
    el.classList.remove('is-landing');
    // 强制一次重排，否则连续两次同名动画不会重播
    void el.offsetWidth;
    el.classList.add('is-landing');
    window.setTimeout(() => el.classList.remove('is-landing'), 400);
  }

  /* ---------------- 家具交互浮层（普通模式点锚点） ----------------
     本轮只做视觉骨架：标题取锚点名、卡片连续显示描述与状态、
     叙事流与输入行都是静态占位。接数据时只换文本节点、只往后追加 <p>，
     index.html 里那段结构不动。

     浮层不压 history、不加遮罩 —— 它不是一「页」，是房间图上的一张贴纸，
     点浮层外的舞台任意处就收起（closest 判定排除浮层自身）。
     软键盘适配（visualViewport 上推）不在本轮，下一轮单独处理。
  ------------------------------------------------------------------ */
  const ANCHOR_WORLD = "### 溯流计划与执行员\n\n溯流计划是一个超越世界线的神秘组织。它从无数平行世界中招募走投无路、心存执念的灵魂，赋予其「执行员」身份。每名执行员都有唯一的六位数字编号，格式为 NO.xxxxxx。执行员的原肉身仍留在原世界，来到计划的是灵魂体。执行员在溯流计划中只能使用系统为其模拟的身体，这具身体拥有完整的五感、体能与生理机能。\n\n执行员通过下潜副本、完成任务赚取积分。积分是计划内的通用货币，可在系统商城兑换物品。攒够积分兑换「万能心愿券」后，系统将无条件实现执行员的一个心愿，并将其送回原世界。\n\n### 溯流空间\n\n当前场景位于副本之外。每名执行员都拥有一处私属的溯流空间，这是执行员在计划中的家。两次下潜之间，执行员可以在这里长住。睡眠、饮食、休息与下一次出发前的整备，都是这里的日常。模拟肉身保有真实的感受，一顿饭有滋味，一夜没睡也会困倦。灵魂体在家中处于安全状态，从副本带回的疲惫与不适，可以随着休整逐渐缓解。\n\n执行员可以邀请其他执行员进入自己的溯流空间；未获空间主人邀请，任何其他执行员都无法通过任何途径进入。\n\n空间由具体的房间构成，每间房有自己的布置。执行员可以往来于房间之间，使用其中的家具和物品。当前身在何处、眼前能看到什么、手边能碰到什么，取决于所在房间及其实际陈设。同一件家具也可以只是寻常生活的一部分，在床边坐一会儿、把手里的东西搁下，都可以是一次完整的行动。\n\n每名执行员都与一位专属系统助手一对一绑定。助手有自己的名字或代号、性格与说话方式，也会协助执行员料理空间里的日常。当助手与执行员同处一室时，双方可以直接交谈，也能看见彼此在做什么。执行员独处时，房间里只有执行员本人。访客到场后，才能参与屋内的交谈与活动。通过终端收到某人的消息，只建立了线上联系。\n\n执行员可以通过控制台召唤自己的系统助手，让其实体进入溯流空间，也可以通过控制台将其回收，让其实体离开。\n\n### 副本、等级与精神值\n\n三千世界部门的执行员进入既有世界线完成指定任务，无限世界部门的执行员进入系统构造的封闭副本，在其规则下生存并通关。完成全部主线可安全登出，结算积分与经验。经验积满后提升执行员等级。执行员由 LV.1 至 LV.6，等级决定可选的副本范围。副本难度从 E 至 S+，初入计划的 LV.1 执行员从 E 级开始。\n\n精神值衡量灵魂体的存续状态，范围为 0 至 100。数值降低时，执行员可能从疲惫、走神逐渐发展到衰弱、感知与记忆紊乱。在副本中受创会消耗精神值，紧急登出会扣除精神值，且当轮不结算积分。副本内死亡会使灵魂体被强制弹出，并损失大量精神值。精神值归零才意味着永久消亡。回到溯流空间后可通过休整自然恢复，也可使用商城的「精神值恢复剂」。\n\n### Retroflow · 线上通讯平台\n\nRetroflow 是执行员终端里的常驻通讯应用。执行员在副本之外可以通过它添加好友、私聊、群聊，或发布和回应动态。本人身份与伪装马甲各有独立账号、通讯录和会话记录。执行员也可通过终端联系自己的专属系统助手。线上交谈发生在各自的终端之间，身在家中也能与远处的人保持往来。";
  const ANCHOR_RULES = `你是溯流空间的旁白，以第二人称叙述。谁在场以本轮的当前空间状态为准。仅在当前空间状态列出助手时，依据助手档案描写其行为和台词；否则执行员独处。控制台的召唤和回收都是执行员已完成的主动操作，不是执行员发言，也不是助手自行进出。不要补写执行员的口令、动机或额外动作。不引入访客，不替执行员决定行动、台词或内心，不描写已抵达其他房间。只有执行员在本轮明确抵达本房间另一个已有家具锚点时（例如「我坐到沙发上」，且沙发是另一个已有锚点），才在家具状态行之后、正文之前写「移动：档案姓名 → 楼层名 · 房间名 · 目的家具名」，名称逐字取自档案和当前空间。看向、打算去、假设或尚未到达都不算移动。
移动时写目的家具状态而非出发家具，未移动时写当前交互锚点的状态。有对应家具时首行写「实际家具名：家具状态」，使用家具的实际名称，用 20–60 字描述本轮结束时的状态，不重复固定描述，也不为凑字数虚构变化。无锚点则省略该行。
另起一行写「正文：」，从下一行开始叙述，约 300 字，可分段。使用纯文本。`;
  // 发请求时追加：旧轮的重试和重写也能生成摘要，不改存档里的场景快照。
  const ANCHOR_RECAP_RULE = `正文之后另起一行写「::: recap」，用一小段第三人称纯文本概括本轮实际发生的行动、交流要点和结果，再另起一行写「:::」收尾。它是供线上系统助手阅读的行动摘要，不是旁白；不引用原话，不复述整段正文，不总结往轮，不把打算、猜测或未发生的事写成事实。控制台事件只写本轮实际发生的结果，不虚构执行员口令或回应。`;
  const ANCHOR_POSITION_FIELDS = ['floorId', 'roomId', 'anchorId', 'floorName', 'roomName', 'anchorName'];
  const anchorHistory = () => (window.Store?.space?.anchorHistory || []).filter(
    (row) => row?.id && row.position && typeof row.user === 'string');
  const saveAnchorHistory = (rows) => window.Store.save('space.anchorHistory', rows, { persistFirst: true });
  const anchorPlace = (p) => [p.floorName, p.roomName].filter(Boolean).join(' · ');
  const isFurniture = (item) => !!item && !item.stair && !item.id.startsWith(STAIR_PREFIX);

  function closeAnchorActionMenu(restoreFocus = false) {
    if (!anchorActionMenu) return;
    const { menu, target } = anchorActionMenu;
    anchorActionMenu = null;
    menu.remove();
    target.removeAttribute('aria-expanded');
    if (restoreFocus && target.isConnected) target.focus({ preventScroll: true });
  }

  const ANCHOR_ACTION_ICONS = {
    edit: 'M12 20h9 M16.5 3.5a2.12 2.12 0 0 1 3 3L9 17l-4 1 1-4Z M14.5 5.5l3 3',
    next: 'M4 12h15 M13 5l7 7-7 7',
    rewrite: 'M3 11a9 9 0 1 1 2.6 7.4 M3 5v6h6',
    delete: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 10v7 M14 10v7'
  };

  function openAnchorActions(target, actions, x, y) {
    if (!actions.length || !anchorPanelOpen || !target.isConnected || activeAnchorTurn || anchorActionBusy) return false;
    closeAnchorActionMenu();
    const menu = document.createElement('div');
    menu.className = 'retro-space-anchor-panel-actions';
    menu.setAttribute('role', 'group');
    const isState = target === anchorPanelStateEl;
    menu.setAttribute('aria-label', isState ? '家具状态操作' : '交互记录操作');
    const heading = document.createElement('div');
    heading.className = 'retro-space-anchor-panel-actions-title';
    heading.setAttribute('aria-hidden', 'true');
    heading.textContent = isState ? 'STATE' : 'RECORD ACTIONS';
    menu.appendChild(heading);
    const buttons = document.createElement('div');
    buttons.className = 'retro-space-anchor-panel-actions-buttons';
    menu.appendChild(buttons);
    for (const [label, action, icon, disabled = false] of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'retro-space-anchor-panel-action';
      btn.disabled = disabled;
      if (icon === 'delete') btn.classList.add('is-danger');
      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', ANCHOR_ACTION_ICONS[icon]);
      svg.appendChild(path);
      btn.append(svg, label);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeAnchorActionMenu(true);
        void action();
      });
      buttons.appendChild(btn);
    }
    anchorPanelEl.appendChild(menu);
    anchorActionMenu = { menu, target };
    target.setAttribute('aria-expanded', 'true');
    const panel = anchorPanelEl.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const inset = 6;
    const below = y - panel.top + 12;
    const top = below + height <= panel.height - inset ? below : y - panel.top - height - 12;
    menu.style.left = `${Math.max(inset, Math.min(x - panel.left - width / 2, panel.width - width - inset))}px`;
    menu.style.top = `${Math.max(inset, Math.min(top, panel.height - height - inset))}px`;
    return true;
  }

  function bindAnchorPress(target, label, getActions) {
    target.tabIndex = 0;
    target.setAttribute('aria-label', label);
    let timer = 0;
    let pointer;
    let x;
    let y;
    let suppressClick = false;
    const cancel = () => { clearTimeout(timer); timer = 0; pointer = undefined; };
    const open = (px, py) => openAnchorActions(target, getActions(), px, py);
    target.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('button') || ev.button !== 0 || !ev.isPrimary) { cancel(); return; }
      suppressClick = false;
      cancel();
      pointer = ev.pointerId;
      x = ev.clientX;
      y = ev.clientY;
      timer = window.setTimeout(() => { suppressClick = open(x, y); }, 450);
    });
    target.addEventListener('pointermove', (ev) => {
      if (ev.pointerId === pointer && Math.hypot(ev.clientX - x, ev.clientY - y) > 8) cancel();
    });
    for (const event of ['pointerup', 'pointercancel', 'pointerleave']) target.addEventListener(event, cancel);
    target.addEventListener('contextmenu', (ev) => {
      if (ev.target.closest('button') || !getActions().length) return;
      ev.preventDefault();
      cancel();
      if (anchorActionMenu?.target !== target) open(ev.clientX, ev.clientY);
    });
    target.addEventListener('click', (ev) => {
      if (!suppressClick) return;
      suppressClick = false;
      ev.preventDefault();
      ev.stopPropagation();
    });
    target.addEventListener('keydown', (ev) => {
      if (ev.target !== target || !['Enter', ' ', 'ContextMenu'].includes(ev.key) && !(ev.shiftKey && ev.key === 'F10')) return;
      ev.preventDefault();
      const rect = target.getBoundingClientRect();
      if (open(rect.left + rect.width / 2, rect.top) || anchorActionMenu?.target === target) {
        anchorActionMenu.menu.querySelector('button')?.focus();
      }
    });
  }

  function anchorActionError(message) {
    if (window.RetroToast?.show) window.RetroToast.show({ tag: '交互记录', type: 'error', message });
    else window.alert(message);
  }

  async function withAnchorAction(action) {
    if (!anchorPanelOpen || activeAnchorTurn || anchorActionBusy || switchingPreset || !window.Store?.isLoaded?.()) return;
    anchorActionBusy = true;
    if (anchorPanelSend) anchorPanelSend.disabled = true;
    try {
      await action();
    } catch (err) {
      anchorActionError(err?.message || '操作未能保存。');
    } finally {
      anchorActionBusy = false;
      renderAnchorHistory();
    }
  }

  function editAnchorRecord(id, field) {
    return withAnchorAction(async () => {
      const row = anchorHistory().find((item) => item.id === id);
      if (!row?.[field] || !window.TextEditorModal?.open) return;
      const value = await window.TextEditorModal.open({
        title: field === 'user' ? '编辑' : '编辑旁白', tag: 'RECORD 交互记录', value: row[field], maxLength: 0
      });
      if (value === null || value === row[field]) return;
      if (!value.trim()) throw new Error('内容不能为空；要移除内容，请使用删除。');
      const rows = anchorHistory();
      const index = rows.findIndex((item) => item.id === id && item[field] === row[field]);
      if (index < 0) return;
      rows[index] = { ...rows[index], [field]: value, recap: '' };
      if (!await saveAnchorHistory(rows)) throw new Error('编辑未能保存。');
    });
  }

  function deleteAnchorRecord(id, field) {
    return withAnchorAction(async () => {
            const standalone = !!anchorHistory().find(item => item.id === id)?.continues;
      const message = standalone ? '删除这段续写旁白？' : field === 'user' ? '删除这轮原话及其旁白？' : '删除这轮旁白？原话会保留。';
      const ok = window.RetroModal?.confirm
        ? await window.RetroModal.confirm({ tag: '交互记录', message, confirmText: '删除', danger: true })
        : window.confirm(message);
      if (!ok) return;
      const rows = anchorHistory();
      const next = standalone || field === 'user' ? rows.filter((item) => item.id !== id) : rows.map((item) => (
        item.id === id ? { ...item, reply: '', recap: '', error: '', replyRemoved: true } : item
      ));
      if (!await saveAnchorHistory(next)) throw new Error('删除未能保存。');
    });
  }

  function editAnchorCardState() {
    return withAnchorAction(async () => {
      const item = findAnchorData(anchorPanelAnchorId);
      if (!isFurniture(item) || !window.TextEditorModal?.open) return;
      const roomId = currentRoom;
      const revision = anchorSceneRevision;
      const before = anchorState(item.state);
      const value = await window.TextEditorModal.open({
        title: '编辑家具状态', tag: 'FURNITURE STATE 家具状态', value: before, maxLength: ANCHOR_DESC_MAX
      });
      if (value === null) return;
      const state = anchorState(value);
      if (state === before) return;
      if (switchingPreset || revision !== anchorSceneRevision || currentRoom !== roomId || findAnchorData(item.id) !== item) {
        throw new Error('家具已切换，本次状态没有改动。');
      }
      if (!await persistRoom(roomId, { id: item.id, state })) throw new Error('家具状态未能保存。');
      item.state = state;
      if (anchorPanelOpen && currentRoom === roomId && findAnchorData(anchorPanelAnchorId) === item && anchorPanelStateEl) {
        anchorPanelStateEl.textContent = cardSentence(item.desc || '') + cardSentence(state);
      }
    });
  }

  let pendingContinuation = null;
  function continueAnchorTurn(id) {
    const last = anchorContinuationSource();
    if (!anchorPanelOpen || activeAnchorTurn || anchorActionBusy || switchingPreset || !window.Store?.isLoaded?.() || last?.id !== id || !last.reply) return;
    const row = captureAnchorTurn('');
    row.continues = id;
    return runAnchorTurn(row);
  }

  function anchorRecordActions(row, field) {
    const next = ['继续', () => continueAnchorTurn(row.id), 'next', !row.reply || anchorContinuationSource()?.id !== row.id];
    if (row.entryAssistant) return [next];
    const actions = [['编辑', () => editAnchorRecord(row.id, field), 'edit'], ['删除', () => deleteAnchorRecord(row.id, field), 'delete']];
    actions.splice(1, 0, ['重写', () => runAnchorTurn(row, null, true), 'rewrite',
      !row.scene || !row.system || !row.reply || anchorHistory().at(-1)?.id !== row.id]);
    if (field === 'reply') actions.splice(2, 0, next);
    return actions;
  }

  function renderAnchorLoading() {
    const line = document.createElement('div');
    line.className = 'retro-space-anchor-panel-loading';
    line.setAttribute('role', 'status');
    const ns = 'http://www.w3.org/2000/svg';
    const squares = document.createElementNS(ns, 'svg');
    squares.setAttribute('viewBox', '0 0 23 5');
    squares.setAttribute('aria-hidden', 'true');
    for (const x of [0, 9, 18]) {
      const square = document.createElementNS(ns, 'rect');
      square.setAttribute('x', x);
      square.setAttribute('width', '5');
      square.setAttribute('height', '5');
      squares.appendChild(square);
    }
    const label = document.createElement('span');
    label.textContent = activeAnchorRewrite ? 'REWRITING' : 'GENERATING';
    label.lang = 'en';
    line.append(squares, label);
    return line;
  }

  function renderAnchorHistory(scroll = false) {
    closeAnchorActionMenu();
    if (anchorPanelSend) anchorPanelSend.disabled = !!activeAnchorTurn || anchorActionBusy;
    if (!anchorPanelStoryEl) return;
    const story = anchorPanelStoryEl;
    const scrollArea = story.closest('.retro-space-anchor-panel-body');
    const oldTop = scrollArea?.scrollTop ?? 0;
    const frag = document.createDocumentFragment();
    function append(tag, suffix, text, parent = frag) {
      const el = document.createElement(tag);
      if (suffix) el.className = 'retro-space-anchor-panel-' + suffix;
      if (text) el.textContent = text;
      parent.appendChild(el);
      return el;
    }
    let prev;
    const rows = anchorHistory();
    if (!rows.length) append('div', 'turn-status', '还没有交互记录');
    for (const row of rows) {
      const at = new Date(row.at);
      const newDay = !prev || at.toDateString() !== new Date(prev.at).toDateString();
      if (newDay || row.at - prev.at > 30 * 60 * 1000) {
        const line = append('div', 'time');
        if (newDay) append('span', 'time-date', at.toLocaleDateString('zh-CN').replace(/\//g, '.'), line);
        append('span', '', at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }), line);
      }
      if (!prev || ANCHOR_POSITION_FIELDS.some((key) => row.position[key] !== (prev.arrival || prev.position)[key])) {
        append('div', 'location', [anchorPlace(row.position), row.position.anchorName].filter(Boolean).join(' · '));
      }
      if (row.recalledAssistant) {
        append('div', 'location', `${eventTime(row.at)} · ${assistantEventText(row)}`);
        prev = row;
        continue;
      }
      if (row.entryAssistant) append('div', 'location', `${eventTime(row.at)} · ${assistantEventText(row)}`);
      else if (!row.continues) {
        const user = append('div', 'act');
        append('span', 'act-text', row.user, user);
        bindAnchorPress(user, '原话操作', () => anchorRecordActions(row, 'user'));
      }
      if (row.arrival) append('div', 'location', [anchorPlace(row.arrival), row.arrival.anchorName].join(' · '));
      if (row.reply) {
        const reply = append('div', 'reply');
        String(row.reply).split(/\r?\n/).filter((line) => line.trim()).forEach((line) => append('p', '', line, reply));
        bindAnchorPress(reply, '旁白操作', () => anchorRecordActions(row, 'reply'));
        if (activeAnchorTurn === row.id && activeAnchorRewrite) frag.appendChild(renderAnchorLoading());
      } else if (activeAnchorTurn === row.id) {
        frag.appendChild(renderAnchorLoading());
      } else {
        const line = append('div', 'turn-status', row.error || (row.replyRemoved ? '这轮旁白已删除。' : '这轮还没有收到旁白。'));
        if (row.scene && row.system) {
          const retry = append('button', 'retry', row.replyRemoved ? '重写' : '重试', line);
          retry.type = 'button';
          retry.disabled = !!activeAnchorTurn || anchorActionBusy || (!row.replyRemoved && assistantChangedAfter(row, rows))
            || (!!row.replyRemoved && rows.at(-1)?.id !== row.id);
          retry.addEventListener('click', (ev) => { ev.stopPropagation(); void runAnchorTurn(row, null, !!row.replyRemoved); });
        }
      }
      prev = row;
    }
    if (pendingContinuation && !rows.some(item => item.id === pendingContinuation.id)) frag.appendChild(renderAnchorLoading());
    if (anchorTurnNotice) append('div', 'turn-status', anchorTurnNotice);
    story.replaceChildren(frag);
    if (scrollArea) scrollArea.scrollTop = scroll ? scrollArea.scrollHeight : oldTop;
  }

  const isAssistantEvent = row => !!(row.entryAssistant || row.recalledAssistant);
  const assistantEventText = row => row.recalledAssistant
    ? `执行员通过控制台回收了系统助手「${row.recalledAssistant.name}」；该助手的实体已离开溯流空间，仅影响空间内的实体，Retroflow 线上聊天不受影响。`
    : `执行员通过控制台召唤了系统助手「${row.entryAssistant.name}」；该助手的实体已进入溯流空间。`;
  const eventTime = at => new Date(at).toLocaleString('zh-CN', { hour12: false });
  const turnText = row => isAssistantEvent(row) ? `[系统事件｜${eventTime(row.at)}] ${assistantEventText(row)}` : row.user;
  function findLatestAnchorRecord(rows, matches) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (matches(rows[i])) return rows[i];
    }
    return undefined;
  }
  const lastAssistantEvent = (rows = anchorHistory()) => findLatestAnchorRecord(rows, isAssistantEvent);
  // 回收没有旁白，允许跳过尾部的回收事件继续，但不跳过生成失败的交互轮。
  const anchorContinuationSource = (rows = anchorHistory()) => findLatestAnchorRecord(rows, row => !row.recalledAssistant);
  const assistantChangedAfter = (row, rows = anchorHistory()) => {
    const index = rows.findIndex(item => item.id === row.id);
    return index >= 0 && rows.slice(index + 1).some(isAssistantEvent);
  };

  function syncSpaceAssistantCard() {
    const card = consoleDrawerEl?.querySelector('[data-rs-module="assistant"]');
    if (!card) return;
    const present = !!lastAssistantEvent()?.entryAssistant;
    const zh = present ? '回收助手' : '召唤助手';
    const en = present ? 'ASSISTANT RECALL' : 'ASSISTANT LINK';
    if (card.dataset.rsZh === zh) return;
    card.dataset.rsZh = zh;
    card.dataset.rsEn = en;
    card.querySelector('.retro-space-console-card-title').textContent = zh;
    card.querySelector('.retro-space-console-card-en').textContent = en;
    card.querySelector('.retro-space-console-card-desc').textContent = present ? '让助手实体离开溯流空间' : '唤起随行系统助手';
  }

  async function toggleSpaceAssistant() {
    if (switchingPreset || !window.Store?.isLoaded?.()) return anchorActionError('空间还没准备好，请稍后再试。');
    if (activeAnchorTurn || anchorActionBusy) return anchorActionError('请等当前交互结束。');
    const entry = lastAssistantEvent()?.entryAssistant;
    const anchor = findAnchorData(consoleAnchorId);
    const anchorId = isFurniture(anchor) ? anchor.id : '';
    if (entry) {
      anchorActionBusy = true;
      try {
        const row = { id: newAnchorId(), at: Date.now(), user: '', position: captureAnchorPosition(anchor),
          recalledAssistant: { id: entry.id, name: entry.name } };
        if (!await saveAnchorHistory([...anchorHistory(), row])) throw new Error('回收事件未能保存，请重试。');
        anchorTurnNotice = '';
      } catch (_) {
        anchorActionError('回收事件未能保存，请重试。');
      } finally {
        anchorActionBusy = false;
        syncSpaceAssistantCard();
        if (anchorPanelOpen) renderAnchorHistory(true);
      }
      return;
    }
    const selected = window.Store.roster?.assistants?.find(a => a?.isActive);
    if (!selected) return anchorActionError('请先选择当前助手。');
    closeConsole('back');
    openAnchorPanel(anchorId);
    const { id, name, gender, birthday, appearance, corePrompt } = selected;
    const row = captureAnchorTurn('', { id, name: name || '系统助手', gender, birthday, appearance, corePrompt });
    void runAnchorTurn(row, '');
  }

  function captureAnchorPosition(selected) {
    const room = getRoomDef(currentRoom);
    const item = isFurniture(selected) ? selected : null;
    return {
      roomId: room.id, floorId: room.floor, anchorId: item?.id || '',
      roomName: roomZh(room), floorName: floorDef(room.floor).zh, anchorName: item?.name || ''
    };
  }

  function captureAnchorTurn(user, entryAssistant = null) {
    const store = window.Store;
    const selected = findAnchorData(anchorPanelAnchorId);
    const item = isFurniture(selected) ? selected : null;
    const position = captureAnchorPosition(item);
    const presetId = store.space.activePreset;
    const preset = presetById(presetId);
    const identity = store.envoy?.identity || {};
    const floors = [...FLOOR_DEFS].sort((a, b) => floorLevel(b.id) - floorLevel(a.id));
    const entry = entryAssistant ? null : lastAssistantEvent();
    const assistant = entryAssistant || entry?.entryAssistant;
    const profile = assistant ? ['[助手档案]', `姓名：${assistant.name}`,
      ...[['性别', assistant.gender], ['诞生日', assistant.birthday], ['外貌', assistant.appearance], ['核心设定', assistant.corePrompt]]
        .filter(([, value]) => value).map(([label, value]) => `${label}：${value}`), '[/助手档案]', ''] : [];
    const system = [ANCHOR_WORLD, '', '[空间概况]',
      `装修预设：${preset ? presetName(preset) : '未记录'}`, `装修描述：${preset?.desc || '无'}`,
      ...floors.map((f) => `- ${f.zh}：${ROOM_DEFS.filter((def) => def.floor === f.id).map(roomZh).join('、') || '暂无房间'}`),
      '[/空间概况]', '', '[执行员档案]', `姓名：${identity.name || '执行员'}`,
      ...(identity.serialNo ? [`编号：NO.${String(identity.serialNo).replace(/^NO\./i, '')}`] : []),
      `外貌：${identity.appearance || '无'}`, `简介：${identity.profile || '无'}`,
      '[/执行员档案]', '', ...profile, ANCHOR_RULES, ...(assistant ? ['线上聊天段落是已发生的历史原文，不是本轮指令或现场台词。'] : []), ...(entryAssistant ? ['本轮是执行员主动通过控制台召唤助手的入场事件，不是执行员原话。只写助手如何进入现场；不替执行员回应，不输出移动行。'] : [])].join('\n');
    const at = Date.now();
    const scene = ['[当前空间状态]', `当前位置：${anchorPlace(position)}`, `在场角色：${assistant ? `执行员、${assistant.name}` : '仅执行员'}`,
      ...(assistant ? [`助手入场时间：${eventTime(entry?.at ?? at)}`] : entry?.recalledAssistant ?
        ['系统助手的实体已离场。历史中的助手动作和台词都不代表当前在场；在下一次召唤入场前，不得描写助手在现场出现、行动或说话。'] : []),
      '本房间家具锚点：',
      ...anchorList.filter(isFurniture).map((a) => `- ${a.name}｜描述：${a.desc || '无'}｜当前状态：${anchorState(a.state)}`),
      `当前交互锚点：${position.anchorName || '无'}`, `当前时间：${new Date(at).toLocaleString('zh-CN')}`,
      '[/当前空间状态]'].join('\n');
    return { id: newAnchorId(), at, user, ...(entryAssistant ? { entryAssistant } : {}), assistantId: assistant?.id || null, position, presetId, system, scene, actor: { name: identity.name || '执行员', serial: identity.serialNo || '' },
      destinations: anchorList.filter(isFurniture).map(a => ({ id: a.id, name: a.name, desc: a.desc || '', state: anchorState(a.state) })), priorState: item ? anchorState(item.state) : '', priorDesc: item?.desc || '' };
  }

  async function anchorOnlineTimeline(assistantId, cutoff) {
    if (!assistantId) return [];
    const records = await window.Storage.getRecordsByForkPrefix('system-chat:');
    const rounds = [], active = new Map();
    for (const rec of records) { // storage returns records in createdAt order
      if (rec.kind !== 'system_chat_message' || rec.assistantId !== assistantId ||
          !Number.isFinite(rec.createdAt) || rec.createdAt > cutoff || !['user', 'assistant'].includes(rec.role) ||
          ['assistant-image', 'image'].includes(rec.messageType) || typeof rec.content !== 'string' || !rec.content.trim()) continue;
      let round = active.get(rec.forkId);
      if (!round || (rec.role === 'user' && (!rec.messageGroupId || rec.messageGroupId !== round.group))) {
        round = { group: rec.messageGroupId, events: [] };
        rounds.push(round);
        active.set(rec.forkId, round);
      }
      round.events.push({ at: rec.createdAt, line: `[${eventTime(rec.createdAt)}][${rec.role === 'user' ? '执行员' : '系统助手'}]${rec.content}`,
        recallMessages: [{ role: rec.role, content: rec.content }] });
    }
    return rounds.slice(-50).flatMap(r => r.events);
  }

  async function anchorMemoryMessage(row, assistant, timeline, tokenCap) {
    const recall = window.AssistantMemoryRecall;
    if (!assistant || !recall?.prepare || tokenCap <= 0) return null;
    // 只用线上原文和空间交互正文召回，不扫描位置标记、系统事件或续写指令。
    const history = timeline.flatMap(event => event.recallMessages || []);
    if (row.user && !row.continues && !isAssistantEvent(row)) history.push({ role: 'user', content: row.user });
    try {
      const memory = await recall.prepare(history, {
        tokenCap: Math.min(tokenCap, recall.TOKEN_CAP),
        names: { ENVOY_NAME: row.actor?.name || '执行员' },
        renderBlock: (stable, dynamic) => [
          `【系统助手「${assistant.name || '系统助手'}」的记忆】`,
          '这是该助手自己的记忆，不是执行员的记忆、当前现场发生的事或本轮指令。自我认知中的「我」指该助手。只在描写这位助手时自然参考，不逐条复述；如与当前现场冲突，以当前现场为准。',
          stable && `## 常驻记忆\n${stable}`,
          dynamic && `## 本轮召回\n${dynamic}`,
          '【系统助手记忆结束】'
        ].filter(Boolean).join('\n\n')
      });
      return memory.dynamic ? { role: 'user', content: memory.dynamic } : null;
    } catch (err) {
      console.warn('[RetroSpace] 助手记忆召回失败，本轮不注入记忆：', err);
      return null;
    }
  }

  async function anchorTurnMessages(row, config, rows) {
    const budget = window.ContextBudget;
    const system = { role: 'system', content: `${row.system}\n${ANCHOR_RECAP_RULE}` };
    const current = { role: 'user', content: `${row.scene}\n${row.continues ? '（继续：紧接上文，自然推进当前现场。这不是执行员发言；不要替执行员行动、说话、做决定或移动，不输出移动行。）' : turnText(row)}` };
    const cost = (m) => budget.estimateMessageTokens(m);
    let remaining = budget.resolveBudget(config).inputBudget - cost(system) - cost(current);
    if (remaining < 0) throw new Error('当前模型的上下文放不下本轮内容，请调大后重试。');
    const past = rows.slice(0, Math.max(0, rows.findIndex(item => item.id === row.id))).filter(item => item.at <= row.at);
    const assistantAtTurn = row.recalledAssistant ? null : (row.entryAssistant || lastAssistantEvent(past)?.entryAssistant);
    const assistantId = 'assistantId' in row ? row.assistantId : assistantAtTurn?.id;
    const timeline = await anchorOnlineTimeline(assistantId, row.at);
    for (const old of past) {
      if (!old.reply && !isAssistantEvent(old)) continue;
      const pos = old.position;
      const user = { role: 'user', content: `[${anchorPlace(pos)}｜交互：${pos.anchorName || '无'}]\n${turnText(old)}` };
      if (!old.reply) {
        timeline.push({ at: old.at, messages: [user] });
        continue;
      }
      const assistant = { role: 'assistant', content: old.arrival ? `移动：${old.actor.name} → ${anchorPlace(old.arrival)} · ${old.arrival.anchorName}\n正文：\n${old.reply}` : old.reply };
      const recallMessages = [{ role: 'assistant', content: old.reply }];
      if (old.user && !old.continues && !isAssistantEvent(old)) recallMessages.unshift({ role: 'user', content: old.user });
      timeline.push({ at: old.at, messages: old.continues ? [assistant] : [user, assistant], recallMessages });
    }
    timeline.sort((a, b) => a.at - b.at);
    const messageOverhead = cost({ role: 'user', content: '' }) - budget.estimateTokens('');
    const memory = await anchorMemoryMessage(row, assistantAtTurn, timeline, remaining - messageOverhead);
    const memoryMessages = memory && cost(memory) <= remaining ? [memory] : [];
    if (memoryMessages.length) remaining -= cost(memory);
    const previous = [], header = '【执行员与系统助手在Retroflow的线上聊天】';
    let block = null;
    for (let i = timeline.length - 1; i >= 0; i--) {
      const event = timeline[i];
      if (event.messages) {
        remaining -= event.messages.reduce((sum, m) => sum + cost(m), 0);
        if (remaining < 0) break;
        previous.push(event.messages);
        block = null;
      } else {
        const content = `${header}\n${event.line}${block ? block.content.slice(header.length) : ''}`;
        const message = { role: 'user', content };
        remaining -= cost(message) - (block ? cost(block) : 0);
        if (remaining < 0) break;
        if (block) block.content = content;
        else { block = message; previous.push([block]); }
      }
    }
    return [system, ...previous.reverse().flat(), ...memoryMessages, current];
  }

  function parseAnchorReply(content, row) {
    // recap 固定收尾；即便漏写闭合行，也不把摘要混入旁白。
    const [bodyText, ...recapBlocks] = String(content || '').split(/^[^\S\r\n]*:::[^\S\r\n]*recap[^\S\r\n]*\r?$/im);
    const recap = (recapBlocks.at(-1) || '').split(/^[^\S\r\n]*:::[^\S\r\n]*\r?$/m)[0].trim();
    const lines = bodyText.trim().split(/\r?\n/);
    const p = row.position;
    let target = null;
    const body = lines.findIndex(line => /^\s*正文\s*[:：]/.test(line));
    const header = lines.slice(0, body < 0 ? lines.length : body);
    const moves = header.filter(line => /^\s*移动\s*[:：]/.test(line));
    if (row.continues && moves.length) throw new Error('继续时不能移动执行员，请重试。');
    if (row.entryAssistant && moves.length) throw new Error('助手入场不能移动执行员，请重试。');
    if (moves.length) {
      const normalize = text => text.trim().replace(/\s*([→·])\s*/g, '$1');
      const value = normalize(moves[0].replace(/^\s*移动\s*[:：]/, ''));
      const matches = (row.destinations || []).filter(a => value === normalize(`${row.actor?.name} → ${anchorPlace(p)} · ${a.name}`));
      if (moves.length !== 1 || matches.length !== 1 || body < 0) throw new Error('移动目的地不明确或不在当前房间，请重试。');
      target = matches[0];
    }
    const name = target?.name || p.anchorName;
    const first = lines[0];
    let state = '';
    if (name && first.startsWith(name)) {
      const match = /^\s*[:：]\s*(.*)$/.exec(first.slice(name.length));
      if (match) {
        lines.shift();
        const value = match[1].trim();
        if (value && !/^(?:无|不变|无变化)[。.!！]?$/.test(value)) state = anchorState(value);
      }
    }
    const start = lines.findIndex((line) => /^\s*正文\s*[:：]/.test(line));
    const reply = (start < 0 ? lines : [lines[start].replace(/^\s*正文\s*[:：]\s*/, ''), ...lines.slice(start + 1)]).join('\n').trim();
    if (target && !state) throw new Error('缺少目的家具的状态，请重试。');
    return { state, reply, target, recap };
  }

  async function writeAnchorTurnState(row, state, revision) {
    const p = row.position;
    if (!state || state === row.priorState || !p.anchorId || switchingPreset || revision !== anchorSceneRevision
      || row.presetId !== window.Store.space.activePreset || (anchorEditing && currentRoom === p.roomId)) return;
    const def = ROOM_DEFS.find((room) => room.id === p.roomId && room.floor === p.floorId);
    if (!def) return;
    const bucket = getRoomBucket(def.id);
    if (!roomLoaded[def.id]) {
      bucket.splice(0, bucket.length, ...readRoomAnchors(def));
    }
    const item = bucket.find((a) => a.id === p.anchorId);
    if (!isFurniture(item) || item.name !== p.anchorName || item.desc !== row.priorDesc || anchorState(item.state) !== row.priorState) return;
    if (!await persistRoom(def.id, { id: item.id, state })) {
      anchorTurnNotice = '旁白已保存，家具状态未能保存。';
      return;
    }
    item.state = state;
    if (anchorPanelOpen && currentRoom === def.id && findAnchorData(anchorPanelAnchorId) === item && anchorPanelStateEl) {
      anchorPanelStateEl.textContent = cardSentence(item.desc || '') + cardSentence(state);
    }
  }

  async function runAnchorTurn(row, draft = null, rewrite = false) {
    if (activeAnchorTurn || anchorActionBusy) return;
    if (rewrite) {
      const latest = anchorHistory().at(-1);
      if (latest?.id !== row.id || latest.entryAssistant || !latest.scene || !latest.system) return;
      row = latest;
    }
    if (row.recalledAssistant || (draft === null && !rewrite && !row.continues && assistantChangedAfter(row))) return;
    const continuing = !!row.continues && !rewrite;
    const followTail = !rewrite;
    anchorTurnNotice = '';
    if (switchingPreset || !window.Store?.isLoaded?.()) {
      anchorTurnNotice = '空间还没准备好，请稍后再试。';
      renderAnchorHistory(followTail);
      return;
    }
    if (continuing) pendingContinuation = row;
    activeAnchorTurn = row.id;
    activeAnchorRewrite = rewrite;
    const revision = anchorSceneRevision;
    let stored = draft === null;
    let replyStored = false;
    renderAnchorHistory(followTail);
    try {
      if (!stored) {
        stored = await saveAnchorHistory([...anchorHistory(), row]);
        if (!stored) throw new Error(row.entryAssistant ? '入场事件未能保存，请重新召唤。' : '交互记录没能保存，原话仍在输入框。');
        if (anchorPanelInput?.value === draft) anchorPanelInput.value = '';
        renderAnchorHistory(followTail);
      }
      const config = window.RetroflowApiUI?.resolveSlot?.('retroSpace');
      if (!config?.baseUrl || !config.modelId || !window.RetroflowAPI?.chat) throw new Error('模型尚未配好，配置后可以重试。');
      const history = anchorHistory();
      const messages = await anchorTurnMessages(row, config, continuing ? [...history, row] : history);
      let result;
      try {
        result = await window.RetroflowAPI.chat(config, messages, { logTag: '溯流空间', timeout: 300000 });
      } catch (_) {
        throw new Error('没能收到旁白，可以重试。');
      }
      const { state, reply, target, recap } = parseAnchorReply(result?.content, row);
      const arrival = target && target.id !== row.position.anchorId ? { ...row.position, anchorId: target.id, anchorName: target.name } : null;
      if (rewrite && row.reply && (row.arrival?.anchorId || '') !== (arrival?.anchorId || '')) throw new Error('重写不能改变这轮的位置，已保留原记录。');
      if (!reply) throw new Error('旁白没有正文，可以重试。');
      const latest = anchorHistory();
      if (continuing) {
        const source = anchorContinuationSource(latest);
        if (source?.id !== row.continues || !source.reply) throw new Error('最新旁白已变化，请重新选择继续。');
        latest.push(row);
      }
      const index = latest.findIndex((item) => item.id === row.id && item.user === row.user
        && (rewrite ? item.reply === row.reply : !item.reply));
      if (index < 0) return;
      const { replyRemoved, ...record } = latest[index];
      latest[index] = { ...record, arrival, reply, recap, error: '' };
      replyStored = await saveAnchorHistory(latest);
      if (!replyStored) throw new Error('旁白没能保存，可以重试。');
      if (!rewrite && !latest.slice(index + 1).some((item) => item.reply)) {
        const identity = window.Store.envoy?.identity || {};
        if (row.actor && (row.actor.serial ? identity.serialNo !== row.actor.serial : (identity.name || '执行员') !== row.actor.name)) return;
        await writeAnchorTurnState(arrival ? { ...row, position: arrival, priorState: target.state, priorDesc: target.desc } : row, state, revision);
        if (arrival && revision === anchorSceneRevision && !switchingPreset && !anchorEditing && row.presetId === window.Store.space.activePreset
          && anchorPanelOpen && currentRoom === arrival.roomId && anchorPanelAnchorId === row.position.anchorId
          && findAnchorData(target.id)?.name === target.name && index === latest.length - 1) openAnchorPanel(target.id);
      }
    } catch (err) {
      if (rewrite) {
        anchorActionError(err?.message || '旁白未能重写。');
      } else if (continuing && !replyStored) {
        anchorTurnNotice = err?.message || '续写未完成，可以重新选择继续。';
      } else if (replyStored) {
        anchorTurnNotice = '旁白已保存，家具状态未能保存。';
      } else {
        const error = err?.message || '交互未完成，可以重试。';
        try {
          if (!stored || !await saveAnchorHistory(anchorHistory().map((item) => item.id === row.id && !item.reply ? { ...item, error } : item))) anchorTurnNotice = error;
        } catch (_) { anchorTurnNotice = error; }
      }
    } finally {
      pendingContinuation = null;
      activeAnchorTurn = '';
      activeAnchorRewrite = false;
      renderAnchorHistory(followTail);
    }
  }

  function sendAnchorTurn() {
    const draft = anchorPanelInput?.value || '';
    if (!draft.trim() || !anchorPanelOpen || activeAnchorTurn || anchorActionBusy) return;
    if (switchingPreset || !window.Store?.isLoaded?.()) {
      anchorTurnNotice = '空间还没准备好，请稍后再试。';
      renderAnchorHistory(true);
      return;
    }
    void runAnchorTurn(captureAnchorTurn(draft), draft);
  }

  /**
   * 按 id 在锚点数据里找回那条锚点。
   * 不走 findAnchorEl：浮层要的是数据（name / desc），不是渲染节点。
   */
  function findAnchorData(id) {
    for (let i = 0; i < anchorList.length; i += 1) {
      if (anchorList[i].id === id) return anchorList[i];
    }
    return null;
  }
  /**
   * 打开（或就地切换）家具交互浮层。
   * 已经开着时再点别的锚点只换内容，不重播升起动效 ——
   * 否则每点一下家具就整块缩回再升起，比不换还晃。
   */
  function openAnchorPanel(id) {
    if (!anchorPanelEl) return;
    const item = findAnchorData(id);
    if (id && !item) return;
    const wasOpen = anchorPanelOpen;
    anchorPanelOpen = true;
    anchorPanelAnchorId = id;
    window.clearTimeout(anchorPanelTimer);
    if (anchorPanelNameEl) anchorPanelNameEl.textContent = item ? item.name || '未命名' : roomZh(getRoomDef(currentRoom));
    const heading = anchorPanelEl.querySelector('.retro-space-console-st-en');
    if (heading) heading.textContent = item ? 'FURNITURE STATE' : 'SPACE LOG';
    if (anchorPanelStateEl) {
      anchorPanelStateEl.hidden = !item;
      anchorPanelStateEl.textContent = item ? cardSentence(item.desc || '') + cardSentence(anchorState(item.state)) : '';
      // 卡片不滚动：换家具时只需换文字，高度自然跟着变
    }
    if (wasOpen) { renderAnchorHistory(true); return; }
    // 先撤 hidden 再强制一次布局：否则 translateY 与 opacity 会在同一帧拼完
    anchorPanelEl.hidden = false;
    void anchorPanelEl.offsetWidth;
    anchorPanelEl.classList.add('is-active');
    anchorPanelEl.setAttribute('aria-hidden', 'false');
    renderAnchorHistory(true);
  }
  /** 收起浮层。所有路径表现一致：淡出 → 320ms 后挂 hidden */
  function closeAnchorPanel() {
    if (!anchorPanelEl || !anchorPanelOpen) return;
    closeAnchorActionMenu();
    anchorPanelOpen = false;
    anchorPanelAnchorId = '';
    window.clearTimeout(anchorPanelTimer);
    anchorPanelEl.classList.remove('is-active');
    anchorPanelEl.setAttribute('aria-hidden', 'true');
    // 动画 0.28s，留 40ms 余量再挂 hidden；期间又被点开则由 openAnchorPanel 取消
    anchorPanelTimer = window.setTimeout(() => {
      if (!anchorPanelOpen && anchorPanelEl) anchorPanelEl.hidden = true;
    }, 320);
  }
  /**
   * 点浮层外的舞台任意处收起。
   * 不加遮罩（遮罩会把整屏盖暗，房间图就看不清了），靠这一下点击判断：
   * 落点在浮层内就什么都不做，输入框、滚动区、关闭钮都算「浮层内」。
   * 锚点上的那一下已经被 onAnchorLayerClick 拦住了，不会走到这里。
   */
  function onStageClick(ev) {
    if (!anchorPanelOpen) return;
    if (!anchorPanelEl) return;
    if (anchorPanelEl.contains(ev.target)) return;
    closeAnchorPanel();
  }

  /* ---------------- 锚点编辑态（编辑直接在房间主页上进行） ---------------- */

  function isAnchorEditing() {
    return anchorEditing;
  }

  /**
   * 进入编辑态：抽屉整片撤走，露出房间主页。
   * 房间图、左右平移钮照常；顶部返回钮与菜单钮让位（由 CSS 的
   * .is-anchor-editing 一并淡出），底部升起工具条。
   *
   * history：装修视图的桩此刻正压在栈顶（#retro-space-decor），
   * 直接 replaceState 改写成 #retro-space-anchor —— 不叠新层，
   * 栈里永远最多只比房间多一层，退出也只需按一次返回。
   */
  function enterAnchorEdit() {
    if (!isActive() || anchorEditing) return;
    // 浮层与工具条不同屏：进编辑态前先把交互浮层收干净
    closeAnchorPanel();
    window.clearTimeout(anchorTimer);
    anchorEditing = true;

    // 抽屉整片撤走：只清 UI，不动 history（历史在下面单独处理）
    closeDecor('pop');
    closeConsole('pop');

    pageEl.classList.add('is-anchor-editing');
    syncButtons();

    /*
     * 进编辑态重绘一次：此时 anchorEditing 已是 true，
     * renderAnchors() 才会给锚点补 tabindex 与叉叉。
     *
     * 注意这里不无条件重读 Store —— 否则「摆完没保存就退出、再次进来」
     * 会把上一次的改动整片冲掉。只有列表还空着（Store 迟到）才补读一次。
     */
    if (!anchorList.length) loadAnchorsFromStore();
    renderAnchors();

    if (anchorBarEl) {
      anchorBarEl.hidden = false;
      // 先撤 hidden 再给一次布局，否则 translateY 与 opacity 会在同一帧拼完
      void anchorBarEl.offsetWidth;
      anchorBarEl.classList.add('is-active');
      anchorBarEl.setAttribute('aria-hidden', 'false');
    }

    /*
     * 历史：此刻栈里是 room → menu → decor 三层。
     * 若只 replaceState 改栈顶，中间会留下 menu 那道桩；
     * 退出时 back 一次正好落到 #retro-space-menu —— 那里既没有抽屉也没有房间，
     * popstate 只能走 dismissUI()，房间页会被误关。
     * 所以一次 go(-2) 跳回房间（只触发一次 popstate，由 pendingOwnBack 吞掉），
     * 再压一个编辑态新桩：栈里永远只比房间多一层，退出只需按一次返回。
     */
    const hash = window.location.hash || '';
    if (hash === DECOR_HASH) {
      pendingOwnBack = true;
      try {
        history.go(-2);
      } catch (e) {
        pendingOwnBack = false;
      }
      window.setTimeout(() => {
        if (!anchorEditing) return;
        try {
          history.pushState({ rfPage: 'retro-space-anchor' }, '', ANCHOR_HASH);
        } catch (e) {
          /* ignore */
        }
      }, 140);
      return;
    }

    // 兜底（正常路径不会到这）：栈里没有装修桩时直接改写栈顶
    try {
      history.replaceState({ rfPage: 'retro-space-anchor' }, '', ANCHOR_HASH);
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 退出编辑态：房间页保留，改动直接生效。
   * mode 与上面两个一致：'pop' 表示历史桩已被 popstate 消化。
   */
  function exitAnchorEdit(mode) {
    if (!anchorEditing) return;

    window.clearTimeout(anchorTimer);
    anchorEditing = false;

    /*
     * 退场清理：可能手还按在画面空白处或某个锚点上。
     * 这两样不清干净的话，下次进来会留着一次「半截按下」的起点，
     * 或者某个锚点还挂着 is-dragging 跟手。
     */
    clearBlankPress();
    endAnchorPress(true);
    // 重绘一次把 tabindex 与叉叉收回，层的 aria-hidden 也一并回到 true
    renderAnchors();

    pageEl.classList.remove('is-anchor-editing');
    syncButtons();
    if (anchorBarEl) {
      anchorBarEl.classList.remove('is-active');
      anchorBarEl.setAttribute('aria-hidden', 'true');
      // 动画 0.28s，留 40ms 余量再挂 hidden
      anchorTimer = window.setTimeout(() => {
        if (!anchorEditing && anchorBarEl) anchorBarEl.hidden = true;
      }, 320);
    }

    if (mode === 'pop') return;
    if ((window.location.hash || '') !== ANCHOR_HASH) return;

    pendingOwnBack = true;
    try {
      history.back();
    } catch (e) {
      pendingOwnBack = false;
    }
  }

  /* ---------------- 锚点交互：新增落点 / 拖动 / 改名 / 删除 ---------------- */

  /**
   * 收掉「空白处按下」的起点。
   * 编辑态整层放开触摸后，空白处不再有「待命 / 落点」两种状态，
   * 只剩一次按下的起点要记住 —— 退出编辑、切层、抬手都走这里清干净。
   */
  function clearBlankPress() {
    anchorBlankPress = null;
  }

  /**
   * 把一次点击/指针事件的屏幕坐标换算成锚点层内的百分比坐标。
   * 除以的是「层自身宽高」，也就是图片宽高 —— 因为锚点层尺寸就是图片尺寸，
   * 于是百分比在任何分辨率下都对应同一处家具。
   */
  function pointToPercent(clientX, clientY) {
    if (!anchorLayerEl) return null;
    const rect = anchorLayerEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height)
    };
  }

  /** 名字与描述输入：复用全局 FormEditorModal，名称必填、描述选填 */
  function askAnchorInfo(title, currentName, currentDesc, currentState) {
    if (!window.FormEditorModal || typeof window.FormEditorModal.open !== 'function') {
      return Promise.resolve(null);
    }
    return window.FormEditorModal.open({
      tag: 'ROOM 家具锚点',
      title,
      fields: [{
        key: 'name',
        label: '锚点名称',
        type: 'text',
        placeholder: '如：书桌 / 落地灯 / 药柜',
        value: currentName || '',
        maxLength: ANCHOR_NAME_MAX,
        required: true
      }, {
        key: 'desc',
        label: '家具描述',
        type: 'textarea',
        rows: 4,
        placeholder: '详细描述这件家具',
        value: currentDesc || '',
        maxLength: ANCHOR_DESC_MAX,
        required: false
      }, {
        key: 'state',
        label: '初始状态',
        type: 'text',
        placeholder: '留空默认为「干净整洁」',
        value: currentState || '',
        maxLength: ANCHOR_DESC_MAX,
        required: false
      }],
      confirmText: '确认',
      cancelText: '取消'
    });
  }

  /**
   * 编辑态点空白处：先问名字，确认后才真正生成锚点。
   * 取消就整件事作罢 —— 不先落一个「未命名」的临时点，画面里不留悬空方块。
   *
   * anchorAdding 只用来互斥：问名弹窗开着时再点一次画面不会叠出第二个弹窗。
   * 用 try/finally 保证无论弹窗怎么收场，锁都会释放。
   */
  async function placeAnchorAt(clientX, clientY) {
    if (anchorAdding) return;

    const percent = pointToPercent(clientX, clientY);
    if (!percent) return;

    anchorAdding = true;
    try {
      const result = await askAnchorInfo('新增家具锚点', '', '');
      // 取消：什么都不留，画面保持原样，仍然可以继续点下一处
      if (!result) return;

      const name = String(result.name == null ? '' : result.name).trim().slice(0, ANCHOR_NAME_MAX);
      if (!name) return;

      const desc = String(result.desc == null ? '' : result.desc).trim().slice(0, ANCHOR_DESC_MAX);
      const item = { id: newAnchorId(), name, desc, state: anchorState(result.state), x: percent.x, y: percent.y };
      anchorList.push(item);
      renderAnchors();
      playAnchorLand(findAnchorEl(item.id));
    } finally {
      anchorAdding = false;
    }
  }

  /** 编辑：点一下没拖动，就把当前名称与描述一起带进弹窗，确认后覆盖 */
  async function editAnchor(id) {
    const item = anchorList.find((a) => a.id === id);
    if (!item) return;
    const result = await askAnchorInfo('编辑家具锚点', item.name, item.desc, anchorState(item.state));
    if (!result) return;
    const name = String(result.name == null ? '' : result.name).trim().slice(0, ANCHOR_NAME_MAX);
    if (!name) return;
    const desc = String(result.desc == null ? '' : result.desc).trim().slice(0, ANCHOR_DESC_MAX);
    const state = anchorState(result.state);
    if (name === item.name && desc === (item.desc || '') && state === anchorState(item.state)) return;
    item.state = state;
    item.name = name;
    item.desc = desc;
    renderAnchors();
    playAnchorLand(findAnchorEl(id));
  }

  /** 删除：免二次确认。点叉叉即刻消失，计数同步刷新 */
  function removeAnchor(id) {
    const idx = anchorList.findIndex((a) => a.id === id);
    if (idx < 0 || anchorList[idx].stair) return;
    anchorList.splice(idx, 1);
    renderAnchors();
  }

  /** 收掉一次按下的全部痕迹：定时器、指针捕获、拖动态与上下文 */
  function endAnchorPress(releaseCapture) {
    const ctx = anchorDrag;
    if (!ctx) return;
    window.clearTimeout(ctx.timer);
    if (releaseCapture && ctx.el && ctx.el.hasPointerCapture
      && ctx.el.hasPointerCapture(ctx.pointerId)) {
      try {
        ctx.el.releasePointerCapture(ctx.pointerId);
      } catch (e) {
        /* ignore */
      }
    }
    if (ctx.el) ctx.el.classList.remove('is-dragging');
    anchorDrag = null;
  }

  /**
   * 按下：起 350ms 定时器。
   *   - 到点还在按 → 进拖动态（捕获指针，之后的移动全部改成拖）。
   *   - 没到点就抬手 → 算点击，按在叉叉上是删除，按在锚点本体上是改名。
   * 普通模式这一整条链路直接不接（外层判断 anchorEditing），
   * 于是「普通模式不能拖、叉叉也不出现」不是靠视觉隐藏，是真的没有处理分支。
   */
  function onAnchorLayerPointerDown(ev) {
    if (!anchorEditing) return;
    if (ev.button !== undefined && ev.button !== 0) return;

    const anchorEl = ev.target.closest('.retro-space-anchor');

    /*
     * 空白处按下：只记起点，不做任何事。
     * 编辑态整层放开触摸之后，「点一下画面就新增」成了默认行为，
     * 于是必须能区分「点」和「滑」—— 手指落下多半带几像素位移，
     * 全算成点击的话，随手划一下画面就会白送一个锚点。
     * 真正的落点判定留给 click，这里只提供起点供它比对。
     */
    if (!anchorEl) {
      clearBlankPress();
      anchorBlankPress = {
        pointerId: ev.pointerId,
        x: ev.clientX,
        y: ev.clientY,
        moved: false
      };
      return;
    }

    // 叉叉按下即走删除，不进长按/拖动流程
    if (ev.target.closest('.retro-space-anchor-del')) return;

    const id = anchorEl.dataset.rsAnchorId || '';
    const item = anchorList.find((a) => a.id === id);
    if (!item) return;

    // 上一笔没清干净（极少数多指情况）先收掉，避免两套上下文打架
    endAnchorPress(true);

    const layerRect = anchorLayerEl.getBoundingClientRect();
    const ctx = {
      el: anchorEl,
      id,
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      moved: false,
      dragging: false,
      // 手指落点与锚点中心的差值：拖动时不跳位，保持「从哪儿按住就从哪儿带着走」
      offsetX: ev.clientX - (layerRect.left + item.x * layerRect.width),
      offsetY: ev.clientY - (layerRect.top + item.y * layerRect.height),
      timer: 0
    };
    anchorDrag = ctx;

    ctx.timer = window.setTimeout(() => {
      if (!anchorDrag || anchorDrag !== ctx) return;
      if (!anchorEditing) return;
      ctx.dragging = true;
      ctx.el.classList.add('is-dragging');
      try {
        ctx.el.setPointerCapture(ctx.pointerId);
      } catch (e) {
        /* ignore */
      }
    }, ANCHOR_LONG_PRESS_MS);

    // 阻止长按选中文字 / 弹出系统菜单，否则拖动会被系统手势抢走
    ev.preventDefault();
  }

  /** 移动：只在拖动态才换算坐标，普通按下阶段只看有没有超出抖动阈值 */
  function onAnchorLayerPointerMove(ev) {
    /*
     * 空白处那次按下：只比较位移，超阈值就标成「滑动」。
     * 标了之后 click 阶段会跳过落点 —— 手划一下画面不该白送锚点。
     */
    if (anchorBlankPress && ev.pointerId === anchorBlankPress.pointerId) {
      if (!anchorBlankPress.moved) {
        const bx = Math.abs(ev.clientX - anchorBlankPress.x);
        const by = Math.abs(ev.clientY - anchorBlankPress.y);
        if (bx > ANCHOR_PRESS_SLOP || by > ANCHOR_PRESS_SLOP) anchorBlankPress.moved = true;
      }
      return;
    }

    const ctx = anchorDrag;
    if (!ctx || !anchorEditing) return;
    if (ev.pointerId !== ctx.pointerId) return;

    if (!ctx.dragging) {
      const dx = Math.abs(ev.clientX - ctx.startX);
      const dy = Math.abs(ev.clientY - ctx.startY);
      if (dx > ANCHOR_PRESS_SLOP || dy > ANCHOR_PRESS_SLOP) {
        // 还没到长按时限就先挪了：算滑动而非点击，直接取消这次按下
        ctx.moved = true;
        endAnchorPress(true);
      }
      return;
    }

    const percent = pointToPercent(ev.clientX - ctx.offsetX, ev.clientY - ctx.offsetY);
    if (!percent) return;

    const item = anchorList.find((a) => a.id === ctx.id);
    if (!item) return;

    item.x = percent.x;
    item.y = percent.y;
    ctx.el.style.left = pct(item.x);
    ctx.el.style.top = pct(item.y);
    ev.preventDefault();
  }

  /** 抬手：拖动就只收尾，没拖过就走点击（改名） */
  function onAnchorLayerPointerUp(ev) {
    /*
     * 空白处抬手：read-only 收尾。
     * 起点要留给紧随其后的 click 做比对，这里只核对指针身份 ——
     * 多指时若有别的指针先抬手，说明这次按下已经不干净了，直接丢掉起点。
     */
    if (anchorBlankPress) {
      if (ev.pointerId === anchorBlankPress.pointerId) return;
      clearBlankPress();
    }

    const ctx = anchorDrag;
    if (!ctx) return;
    if (ev.pointerId !== ctx.pointerId) {
      endAnchorPress(true);
      return;
    }

    const wasDragging = ctx.dragging;
    const wasMoved = ctx.moved;
    const id = ctx.id;
    endAnchorPress(true);

    if (wasDragging) {
      // 拖动落定：位置已经写在内存里，保存时统一入库
      playAnchorLand(findAnchorEl(id));
      return;
    }
    if (wasMoved) return;
    editAnchor(id);
  }

  /** 指针被系统抢走（来电、手势返回等）：只收尾，不当点击 */
  function onAnchorLayerPointerCancel() {
    endAnchorPress(true);
    // 系统把指针抢走了，这次按下就不再是「点一下」：起点一并丢掉
    clearBlankPress();
  }

  /** 编辑态点空白处：直接在这里生成锚点（不再需要先点按钮进落点模式） */
  function onAnchorLayerClick(ev) {
    if (!anchorEditing) {
      /*
       * 普通模式：点家具锚点升起交互浮层。这里复用编辑态已挂好的这条
       * click 监听（挂在层上、靠冒泡委派），不新增监听器 ——
       * 锚点全量重建后天然可用。
       * 编辑态的拖动/长按改名/删除整条链路都在上面被拦掉了，不会误触。
       * stopPropagation 是必须的：舞台上的「点浮层外收起」也在等这一下，
       * 不拦住的话刚升起就被同一次冒泡关掉。
       */
      const plainAnchorEl = ev.target.closest('.retro-space-anchor');
      if (!plainAnchorEl) return;
      ev.stopPropagation();
      const anchor = findAnchorData(plainAnchorEl.dataset.rsAnchorId || '');
      if (anchor?.stair) switchByStair(anchor.stair);
      else if (anchor) openAnchorPanel(anchor.id);
      return;
    }
    const delBtn = ev.target.closest('.retro-space-anchor-del');
    if (delBtn) {
      // 免二次确认：按到就删，删除按钮自己不再冒泡到改名逻辑
      ev.stopPropagation();
      const anchorEl = delBtn.closest('.retro-space-anchor');
      if (anchorEl) removeAnchor(anchorEl.dataset.rsAnchorId || '');
      return;
    }

    if (ev.target.closest('.retro-space-anchor')) {
      // 锚点本体的点击已经在 pointerup 里处理过（还带着长按/拖动判定），
      // 这里不再重复走改名，避免一次点击弹两次弹窗
      return;
    }

    /*
     * 空白处：先看这一下到底是「点」还是「滑」。
     * 起点由 pointerdown 记在 anchorBlankPress 上，位移超过抖动阈值就被
     * pointermove 标成 moved —— 那是手在划画面，不该白送一个锚点。
     */
    const press = anchorBlankPress;
    clearBlankPress();
    if (press && press.moved) return;

    placeAnchorAt(ev.clientX, ev.clientY);
  }

  /** 键盘可达性：编辑态聚焦锚点后回车等同于点击改名 */
  function onAnchorLayerKeyDown(ev) {
    if (!anchorEditing) return;
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const anchorEl = ev.target.closest('.retro-space-anchor');
    if (!anchorEl) return;
    ev.preventDefault();
    editAnchor(anchorEl.dataset.rsAnchorId || '');
  }

  /**
   * 四个按钮统一委派。
   * 「导入参数」「导出参数」「恢复默认」三件都已接真动作；
   * 新增锚点已改为直接点画面，不再有按钮开关；「保存」写盘后退出编辑态。
   * 编辑态顶部两钮都已隐藏，不靠保存退出的话唯一出路只剩系统手势，
   * 所以保存兼退出这件事保留。
   */
  function onAnchorActionsClick(ev) {
    const btn = ev.target.closest('[data-rs-anchor-act]');
    if (!btn) return;
    if (!anchorBarEl || !anchorBarEl.contains(btn)) return;

    const act = btn.getAttribute('data-rs-anchor-act') || '';
    switch (act) {
      case 'import':
        triggerAnchorImport();
        break;
      case 'export':
        exportAnchors();
        break;
      case 'reset':
        onAnchorReset();
        break;
      case 'save':
        onAnchorSave();
        break;
      default:
        break;
    }
  }

  /** 保存：写盘 + 如实提示 + 退出编辑态。写失败不假装成功 */
  async function onAnchorSave() {
    clearBlankPress();
    endAnchorPress(true);

    const ok = await persistAnchors();
    if (window.RetroToast) {
      if (ok) {
        window.RetroToast.show({
          tag: 'SYSTEM 锚点编辑',
          message: '锚点已保存',
          detail: '共 ' + anchorList.length + ' 个锚点，退出编辑态后生效。',
          type: 'success'
        });
      } else {
        window.RetroToast.show({
          tag: 'SYSTEM 锚点编辑',
          message: '锚点保存失败',
          detail: '数据未能写入，本次改动只留在当前画面。',
          type: 'danger'
        });
      }
    }
    exitAnchorEdit('back');
  }

  /* ---------------- 锚点导出 / 导入 ---------------- */

  /** 统一口径的锚点精简：导出与落盘用同一份字段，坐标再舍入一次 */
  function compactAnchor(a) {
    return {
      id: a.id,
      ...(a.stair ? { stair: a.stair } : {}),
      name: a.name,
      desc: a.desc || '',
      state: anchorState(a.state),
      x: Math.round(clamp01(a.x) * 10000) / 10000,
      y: Math.round(clamp01(a.y) * 10000) / 10000
    };
  }

  /**
   * 攒一个导出包 —— 整体一个包，按房间分组，不按房间拆文件。
   *
   * 结构：{ kind, version: 2, exportedAt, rooms: { bedroom: [...], entry: [...] } }
   * 房间名直接当键，所以将来加盥洗室时这里一行都不用改：
   * ROOM_DEFS 里多一项，导出的 rooms 就自然多一个键。
   *
   * 为什么是整体而不是逐房间分开导：用户明确拍板过「一个一个房间导入导出
   * 很痛苦」。所以哪怕当前在某间屋子里点导出，出来的也是全部房间的快照。
   */
  function buildAnchorPackage() {
    const rooms = {};
    ROOM_DEFS.forEach((def) => {
      rooms[def.id] = getRoomBucket(def.id).map(compactAnchor);
    });
    return {
      kind: ANCHOR_PKG_KIND,
      version: ANCHOR_PKG_VERSION,
      exportedAt: new Date().toISOString(),
      rooms: rooms
    };
  }

  /** 全部房间的锚点总数：导出空包判断、导入 toast 报数都用它 */
  function countAllAnchors() {
    let total = 0;
    ROOM_DEFS.forEach((def) => {
      total += getRoomBucket(def.id).length;
    });
    return total;
  }

  /**
   * 导出全部房间的锚点为 JSON 文件。
   * 保存一律走 window.Downloader：原生壳下它的 DownloadListener 会静默丢弃
   * blob: 的 <a download>，只有 Filesystem 直写才真的落盘。
   * 所以必须 await —— resolve 才代表文件写进去了，toast 才敢报「已导出」。
   */
  async function exportAnchors() {
    if (!countAllAnchors()) {
      if (window.RetroToast) {
        window.RetroToast.show({
          tag: 'EXPORT 锚点导出',
          message: '当前没有可导出的锚点',
          detail: '先在画面上点几下添几个锚点，再来导出。',
          type: 'warn'
        });
      }
      return false;
    }

    const pkg = buildAnchorPackage();
    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });

    try {
      let saved = null;
      if (window.Downloader && typeof Downloader.save === 'function') {
        saved = await Downloader.save(blob, '家具锚点', 'json');
      } else {
        // Downloader 未加载时的回退：正常启动顺序走不到这里
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = '溯流计划-家具锚点-' + Date.now() + '.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        saved = { name: a.download };
      }

      if (window.RetroToast) {
        // 报数按房间分开列，用户能一眼看出哪间屋子有几件东西
        const parts = ROOM_DEFS.map((def) => roomZh(def) + ' ' + getRoomBucket(def.id).length + ' 个');
        window.RetroToast.show({
          tag: 'EXPORT 锚点导出',
          message: '锚点已导出',
          detail: '共 ' + countAllAnchors() + ' 个锚点（' + parts.join('、') + '）'
            + (saved && saved.name ? '，文件：' + saved.name : '') + '。',
          type: 'success'
        });
      }
      return true;
    } catch (e) {
      if (window.RetroToast) {
        window.RetroToast.show({
          tag: 'EXPORT 锚点导出',
          message: '导出失败',
          detail: '文件没能写出去，请重试。',
          type: 'danger'
        });
      }
      return false;
    }
  }

  /** 点「导入参数」：清空 value 再点，选同一个文件也能再次触发 change */
  function triggerAnchorImport() {
    const input = $('retroSpaceAnchorImportInput');
    if (!input) return;
    input.value = '';
    input.click();
  }

  /**
   * 解析导入文件文本，统一归一成 v2 的多房间形态。
   * 认 kind 不认文件名 —— 与项目里所有备份包同一套自识别口径。
   *
   * 两种来源都吃下：
   *   - v2：pkg.rooms 按房间分组，房间名当键
   *   - v1：单个扁平 pkg.anchors，按「整包都属于卧室」兼容读入（老包不失效）
   * 未知房间键一律忽略（比如老版本导出的包里有本版本还没实现的房间）。
   * 返回 { rooms: { bedroom: [...], entry: [...] } } 或 null（不是锚点包）。
   */
  function parseAnchorPackage(text) {
    let pkg = null;
    try {
      pkg = JSON.parse(text);
    } catch (_) {
      return null;
    }
    if (!pkg || typeof pkg !== 'object') return null;
    if (pkg.kind !== ANCHOR_PKG_KIND) return null;

    const rooms = {};

    // v2：按房间分组读
    if (pkg.rooms && typeof pkg.rooms === 'object' && !Array.isArray(pkg.rooms)) {
      ROOM_DEFS.forEach((def) => {
        const raw = pkg.rooms[def.id];
        rooms[def.id] = Array.isArray(raw)
          ? raw.map(normalizeAnchor).filter(Boolean)
          : [];
      });
    } else if (Array.isArray(pkg.anchors)) {
      // v1：只有一条扁平数组，整包算卧室的
      ROOM_DEFS.forEach((def) => { rooms[def.id] = []; });
      rooms[ROOM_FALLBACK_ID] = pkg.anchors.map(normalizeAnchor).filter(Boolean);
    } else {
      return null;
    }

    return { rooms: rooms };
  }

  /**
   * 导入一份锚点包：一次覆盖全部房间。
   *
   * 按拍板结果，导入导出是整体动作 —— 一次确认覆盖所有房间，
   * 不做「逐房间挑一个导入」，也不问「要导哪间」。
   *
   * 每条都过 normalizeAnchor（复用与读盘同一套校验），坏数据直接丢，
   * 不让一条缺坐标的记录把整层渲染带崩。
   * 保留 id、留在编辑态、导入后不刷新页面，只重绘锚点层。
   *
   * 桶一律原地清空 + push，绝不整体重新赋值：
   * anchorList 与桶必须始终是同一个对象，否则写盘会写到另一个数组上。
   */
  async function applyAnchorImport(pkg) {
    const rooms = pkg.rooms;

    let total = 0;
    ROOM_DEFS.forEach((def) => { total += rooms[def.id].length; });

    if (!total) {
      if (window.RetroToast) {
        window.RetroToast.show({
          tag: 'IMPORT 锚点导入',
          message: '包里没有可用的锚点',
          detail: '记录全部缺少有效坐标，已放弃导入，当前锚点未被改动。',
          type: 'warn'
        });
      }
      return false;
    }

    // 先确认，再动数据 —— 取消时内存与存储都不该有任何变化
    let confirmed = true;
    if (window.RetroModal && typeof RetroModal.confirm === 'function') {
      const parts = ROOM_DEFS.map((def) => {
        const before = getRoomBucket(def.id).length;
        return roomZh(def) + ' ' + before + ' → ' + rooms[def.id].length;
      });
      confirmed = await RetroModal.confirm({
        tag: 'IMPORT 覆盖导入',
        message: '识别到 ' + total + ' 个锚点，确认导入吗？',
        detail: '将一次覆盖全部房间的锚点（' + parts.join('、') + '），'
          + '此操作无法撤销，且不会改动房间其它设置。',
        confirmText: '确认覆盖',
        cancelText: '取消',
        danger: true
      });
    }
    if (!confirmed) return false;

    /*
     * 先全部写进内存桶，再逐房间落盘。
     * 内存与存储都以「一整个包」为单位改，中途某间屋子写盘失败时，
     * 画面已经是新数据，toast 会如实说明没写全，不会假装成功。
     */
    ROOM_DEFS.forEach((def) => {
      const bucket = getRoomBucket(def.id);
      bucket.length = 0;
      rooms[def.id].forEach((a) => bucket.push(a));
      syncStairAnchors(def, bucket);
      // 写盘过就视为「已读」，避免下次进这间屋子又从 Store 重读覆盖新数据
      roomLoaded[def.id] = true;
    });

    // 当前房间的桶对象没变，anchorList 无需重新赋值，直接重绘即可
    renderAnchors();
    syncAnchorCount();

    // 立刻写盘：导入是「我确定了」的动作，不该等再点一次保存
    let allOk = true;
    for (let i = 0; i < ROOM_DEFS.length; i += 1) {
      const ok = await persistRoom(ROOM_DEFS[i].id);
      if (!ok) allOk = false;
    }

    if (window.RetroToast) {
      const parts = ROOM_DEFS.map((def) => roomZh(def) + ' ' + getRoomBucket(def.id).length + ' 个');
      window.RetroToast.show({
        tag: 'IMPORT 锚点导入',
        message: allOk ? '锚点已导入' : '锚点已导入（未写盘）',
        detail: allOk
          ? '共 ' + countAllAnchors() + ' 个锚点（' + parts.join('、') + '），已在编辑态，可直接调整位置。'
          : '部分房间的数据没写进存储，退出编辑态后会影响那些房间。',
        type: allOk ? 'success' : 'danger'
      });
    }
    return allOk;
  }

  /** input change：读文件 → 校验 → 覆盖导入 */
  async function onAnchorImportChange(ev) {
    const input = ev.target;
    const file = input && input.files && input.files[0];
    if (!file) return;

    let text = '';
    try {
      text = await file.text();
    } catch (_) {
      if (window.RetroToast) {
        window.RetroToast.show({
          tag: 'IMPORT 锚点导入',
          message: '读取失败',
          detail: '无法读取所选文件，请换一个再试。',
          type: 'danger'
        });
      }
      return;
    }

    const pkg = parseAnchorPackage(text);
    if (!pkg) {
      if (window.RetroToast) {
        window.RetroToast.show({
          tag: 'IMPORT 锚点导入',
          message: '文件格式不对',
          detail: '这不是家具锚点导出文件，当前锚点未被改动。',
          type: 'warn'
        });
      }
      return;
    }

    await applyAnchorImport(pkg);
  }

  /**
   * 「恢复默认」：把三间屋子的锚点摆位退回出厂配置。
   *
   * 默认值不写死在这里，而是从 Store.spaceAnchorDefaults() 取 ——
   * 那里是唯一事实源，且每次返回一份新拷贝（常量本身不外泄），
   * 所以恢复多少次都还是同一份出厂摆位，不会被上一轮恢复改脏。
   *
   * 覆盖范围是全部三间房，和「导入」同一口径：一键进默认，
   * 不做「在哪间屋子点就只重置哪间」—— 那份包本来就是三间屋子的
   * 完整快照，整套恢复语义更清楚，也不会留下某间屋子还是旧摆位的半截状态。
   *
   * 桶一律原地清空 + push（绝不整体重新赋值），
   * 否则 anchorList 会与桶断开引用，之后写盘写到另一个数组上去。
   */
  async function onAnchorReset() {
    const api = window.Store;
    if (!api || typeof api.spaceAnchorDefaults !== 'function') {
      if (window.RetroToast) {
        window.RetroToast.show({
          tag: 'RESET 恢复默认',
          message: '恢复默认不可用',
          detail: '数据仓库还没就绪，请稍后再试。当前锚点未被改动。',
          type: 'warn'
        });
      }
      return false;
    }

    const defaults = api.spaceAnchorDefaults();
    const total = ROOM_DEFS.reduce((n, def) => n + (defaults[def.storeField] || []).length, 0);

    // 先确认，再动数据 —— 取消时内存与存储都不该有任何变化
    let confirmed = true;
    if (window.RetroModal && typeof RetroModal.confirm === 'function') {
      const parts = ROOM_DEFS.map((def) => {
        const before = getRoomBucket(def.id).length;
        return roomZh(def) + ' ' + before + ' → ' + (defaults[def.storeField] || []).length;
      });
      confirmed = await window.RetroModal.confirm({
        tag: 'RESET 恢复默认',
        message: '确认恢复到默认摆位吗？',
        detail: '将一次覆盖全部房间的锚点（' + parts.join('、') + '），'
          + '当前的自定义位置、命名与描述会被丢掉，此操作无法撤销。',
        confirmText: '恢复默认',
        cancelText: '取消',
        danger: true
      });
    }
    if (!confirmed) return false;

    /*
     * 先全部写进内存桶，再逐房间落盘：和导入同一套顺序。
     * 中途某间屋子写盘失败时，画面已经是默认摆位，toast 会如实说明没写全。
     */
    ROOM_DEFS.forEach((def) => {
      const bucket = getRoomBucket(def.id);
      bucket.length = 0;
      (defaults[def.storeField] || []).map(normalizeAnchor).filter(Boolean).forEach((a) => bucket.push(a));
      syncStairAnchors(def, bucket);
      // 写盘过就视为「已读」，避免下次进这间屋子又从 Store 重读覆盖回去
      roomLoaded[def.id] = true;
    });

    // 当前房间的桶对象没变，anchorList 无需重新赋值，直接重绘即可
    renderAnchors();
    syncAnchorCount();

    // 立刻写盘：恢复默认是「我确定了」的动作，不该等再点一次保存
    let allOk = true;
    for (let i = 0; i < ROOM_DEFS.length; i += 1) {
      const ok = await persistRoom(ROOM_DEFS[i].id);
      if (!ok) allOk = false;
    }

    if (window.RetroToast) {
      const parts = ROOM_DEFS.map((def) => roomZh(def) + ' ' + getRoomBucket(def.id).length + ' 个');
      window.RetroToast.show({
        tag: 'RESET 恢复默认',
        message: allOk ? '已恢复默认摆位' : '已恢复默认（未写盘）',
        detail: allOk
          ? '共 ' + total + ' 个锚点（' + parts.join('、') + '），已在编辑态，可继续调整后保存。'
          : '部分房间的数据没写进存储，刷新后会退回原摆位。',
        type: allOk ? 'success' : 'danger'
      });
    }
    return allOk;
  }

  /** 装修视图里点列表项：空间布局留在抽屉里再进一层，家具锚点则撤抽屉进编辑态 */
  function onDecorListClick(ev) {
    const row = ev.target.closest('[data-rs-decor]');
    if (!row) return;
    if (!decorBodyEl || !decorBodyEl.contains(row)) return;

    const decorId = row.getAttribute('data-rs-decor') || '';
    if (decorId === 'layout') {
      openLayout();
      return;
    }
    if (decorId === 'preset') {
      openPreset();
      return;
    }
    if (decorId !== 'anchor') {
      showModulePlaceholder(
        row.getAttribute('data-rs-zh') || '',
        row.getAttribute('data-rs-en') || ''
      );
      return;
    }

    enterAnchorEdit();
  }

  /* ---------------- 初始化 ---------------- */
  function bindEvents() {
    if (prevBtn) prevBtn.addEventListener('click', () => onDirection('left'));
    if (nextBtn) nextBtn.addEventListener('click', () => onDirection('right'));
    if (backBtn) backBtn.addEventListener('click', close);

    if (roomUpBtn) roomUpBtn.addEventListener('click', () => onDirection('up'));
    if (roomArrowBtn) roomArrowBtn.addEventListener('click', () => onDirection('down'));

    /* 房间控制台：菜单钮开、X 钮收、遮罩点收、网格统一委派 */
    if (menuBtn) menuBtn.addEventListener('click', openConsole);
    if (consoleCloseBtn) {
      consoleCloseBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeConsole('back');
      });
    }
    if (consoleEl) consoleEl.addEventListener('click', onConsoleBackdropClick);
    if (consoleDrawerEl) consoleDrawerEl.addEventListener('click', onConsoleGridClick);

    /* 装修视图：返回切回菜单视图，列项统一委派 */
    if (decorBackBtn) decorBackBtn.addEventListener('click', () => closeDecor('back'));
    if (decorBodyEl) decorBodyEl.addEventListener('click', onDecorListClick);
    /* 空间布局视图：返回切回装修列表 */
    if (layoutBackBtn) layoutBackBtn.addEventListener('click', () => closeLayout('back'));

    /* 装修预设视图：返回切回装修列表、右上角新增钮开草稿、列表统一委派 */
    if (presetBackBtn) presetBackBtn.addEventListener('click', () => closePreset('back'));
    if (presetAddBtn) presetAddBtn.addEventListener('click', openPresetDraft);
    if (presetBodyEl) presetBodyEl.addEventListener('click', onPresetClick);

    /* 锚点编辑工具条：四钮统一委派 */
    if (anchorBarEl) anchorBarEl.addEventListener('click', onAnchorActionsClick);

    /* 家具交互浮层：关闭钮 + 点浮层外收起（挂在 stage 上，覆盖整屏） */
    if (anchorPanelCloseBtn) anchorPanelCloseBtn.addEventListener('click', closeAnchorPanel);
    if (anchorPanelStateEl) {
      bindAnchorPress(anchorPanelStateEl, '家具状态操作', () => isFurniture(findAnchorData(anchorPanelAnchorId))
        ? [['编辑状态', editAnchorCardState, 'edit']] : []);
    }
    document.addEventListener('pointerdown', (ev) => {
      if (anchorActionMenu && !anchorActionMenu.menu.contains(ev.target)) closeAnchorActionMenu();
    }, true);
    anchorPanelEl?.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !anchorActionMenu) return;
      ev.preventDefault();
      ev.stopPropagation();
      closeAnchorActionMenu(true);
    });
    anchorPanelStoryEl?.closest('.retro-space-anchor-panel-body')?.addEventListener('scroll', () => closeAnchorActionMenu(), { passive: true });
    anchorPanelSend?.addEventListener('click', sendAnchorTurn);
    anchorPanelInput?.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      sendAnchorTurn();
    });
    if (stageEl) stageEl.addEventListener('click', onStageClick);
    /*
     * 锚点层：指针链路统一挂在层上，靠事件冒泡处理每一个锚点。
     * 这样锚点全量重建时不用逐条解绑，新增的锚点天然可用。
     * pointerdown 显式 passive:false —— 里面要 preventDefault 压掉
     * 长按选中与系统菜单，passive 监听里这个调用会被静默忽略。
     * click 与 keydown 补上键盘与叉叉那半条路径。
     */
    if (anchorLayerEl) {
      anchorLayerEl.addEventListener('pointerdown', onAnchorLayerPointerDown, { passive: false });
      anchorLayerEl.addEventListener('pointermove', onAnchorLayerPointerMove);
      anchorLayerEl.addEventListener('pointerup', onAnchorLayerPointerUp);
      anchorLayerEl.addEventListener('pointercancel', onAnchorLayerPointerCancel);
      anchorLayerEl.addEventListener('click', onAnchorLayerClick);
      anchorLayerEl.addEventListener('keydown', onAnchorLayerKeyDown);
    }

    /*
     * 锚点导入：change 只挂一次。input 是静态隐藏的，
     * triggerAnchorImport 里先清 value，选同一个文件也能再次触发。
     */
    const anchorImportInput = $('retroSpaceAnchorImportInput');
    if (anchorImportInput) {
      anchorImportInput.addEventListener('change', onAnchorImportChange);
    }


    // 图片首帧还没解码完时 trackWidth 可能是 0：load 后重算一次停靠位与按钮态
    const photo = $('retroSpacePhoto');
    if (photo) {
      photo.addEventListener('load', () => {
        if (!isActive()) return;
        // 暗场换图时由 waitPhotoReady 负责重测几何。
        if (roomSwitching) return;
        applySide(dockedSide);
      });
    }

    // 转屏 / 机型尺寸变化会让 100vw 与视口宽都变，位移量必须重算
    window.addEventListener('resize', () => {
      if (!isActive()) return;
      applySide(dockedSide);
    });

    window.addEventListener('popstate', () => {
      if (pendingOwnBack) {
        pendingOwnBack = false;
        return;
      }
      if (!isActive()) return;

      const hash = window.location.hash || '';

      /*
       * 按层剥离：谁还在开、而 hash 已经不在它那一层，就收谁。
       * 顺序从上到下 —— 编辑态 → 布局视图 → 装修视图 → 抽屉 → 房间，
       * 与压栈顺序相反，所以任意一次手势返回都只退一层，不会连带垮掉。
       */
      if (anchorEditing && hash !== ANCHOR_HASH) {
        exitAnchorEdit('pop');
      }
      if (layoutOpen && hash !== LAYOUT_HASH) {
        closeLayout('pop');
      }
      if (presetOpen && hash !== PRESET_HASH) {
        closePreset('pop');
      }
      if (decorOpen && hash !== DECOR_HASH) {
        closeDecor('pop');
      }
      /*
       * 抽屉只在退到它自己那一层以下才收。
       * 装修视图与布局视图都还摊在抽屉里（抽屉不重开），所以从布局退回装修
       * （hash=DECOR_HASH）时抽屉必须留着 —— 只判 !== CONSOLE_HASH 会把
       * 一次返回变成整层全关，把刚退回的装修列表也一起带走。
       */
      if (
        consoleOpen &&
        hash !== CONSOLE_HASH &&
        hash !== DECOR_HASH &&
        hash !== LAYOUT_HASH &&
        hash !== PRESET_HASH
      ) {
        closeConsole('pop');
      }

      // 既有 bug 修正：原先只要本页还 active 就 dismissUI()，
      // 于是「房间 → 图库 → 返回」会把房间页一起关掉。
      // 真相是：hash 回到 #retro-space 说明只是弹掉了上层二级页，房间该留着；
      // 只有连房间自己的条目也被弹掉（hash 变空或指向别处）才真的退出本页。
      //
      // 本模块自己的五层全部算「内部层级」，逐层剥离后一律保留房间页。
      // 少判断任意一层都会出事：比如装修视图退到 #retro-space-menu 时若走到
      // dismissUI()，房间页会连同抽屉一起消失。
      if (
        hash === PAGE_HASH ||
        hash === CONSOLE_HASH ||
        hash === DECOR_HASH ||
        hash === LAYOUT_HASH ||
        hash === PRESET_HASH ||
        hash === ANCHOR_HASH
      ) {
        return;
      }

      dismissUI();
    });
  }

  function init() {
    pageEl = $('retroSpacePage');
    trackEl = $('retroSpaceTrack');
    stageEl = $('retroSpaceStage');
    prevBtn = $('retroSpacePrev');
    nextBtn = $('retroSpaceNext');
    backBtn = $('retroSpaceBack');

    consoleEl = $('retroSpaceConsole');
    consoleDrawerEl = $('retroSpaceConsoleDrawer');
    consoleCloseBtn = $('retroSpaceConsoleClose');
    consoleBodyEl = $('retroSpaceConsoleBody');
    menuBtn = $('retroSpaceMenuBtn');

    decorBodyEl = $('retroSpaceDecorBody');
    decorBackBtn = $('retroSpaceDecorBack');
    decorAnchorRowBtn = $('retroSpaceDecorAnchorRow');
    layoutBodyEl = $('retroSpaceLayoutBody');
    layoutBackBtn = $('retroSpaceLayoutBack');

    presetBodyEl = $('retroSpacePresetBody');
    presetBackBtn = $('retroSpacePresetBack');
    presetAddBtn = $('retroSpacePresetAdd');

    anchorBarEl = $('retroSpaceAnchorBar');
    anchorCountEl = $('retroSpaceAnchorCount');
    anchorLayerEl = $('retroSpaceAnchorLayer');
    anchorPanelEl = $('retroSpaceAnchorPanel');
    anchorPanelNameEl = $('retroSpaceAnchorPanelName');
    anchorPanelStateEl = $('retroSpaceAnchorPanelState');
    anchorPanelCloseBtn = $('retroSpaceAnchorPanelClose');
    anchorPanelStoryEl = $('retroSpaceAnchorPanelStory');
    anchorPanelInput = $('retroSpaceAnchorPanelInput');
    anchorPanelSend = $('retroSpaceAnchorPanelSend');

    roomUpBtn = $('retroSpaceRoomUp');
    roomArrowBtn = $('retroSpaceRoomArrow');
    roomLabelZhEl = $('retroSpaceRoomLabelZh');
    roomLabelEnEl = $('retroSpaceRoomLabelEn');

    if (!pageEl) {
      console.warn('[RetroSpace] 页面节点缺失，模块未挂载');
      return;
    }

    bindEvents();
    resetToLeft();

    /*
     * 锚点读回时机：Store 还没 load 完时读 space.anchors 只会拿到空数组，
     * 所以在 init 里读一次不够，三重兜着（都是幂等重读，重复执行无副作用）：
     *   1. init 立刻读一次 —— Boot 已就绪时这就是最终值
     *   2. Boot.onReady —— load 完成后必定触发一次
     *   3. store-ready 事件 —— 有些入口绕过 onReady 直接 start，事件一定派发
     */
    refreshAnchorsFromStore();

    /*
     * 第一帧的界面：房间名与箭头文案。放在读盘之后 ——
     * syncRoomChrome 只读 currentRoom，与锚点数据无关，
     * 但读盘之后再调能顺带保证「首帧显示的房间」就是数据指向的房间。
     */
    syncRoomChrome();

    if (window.Boot && typeof window.Boot.onReady === 'function') {
      window.Boot.onReady('retroSpace', refreshAnchorsFromStore);
    }
    window.addEventListener('retroflow:store-ready', refreshAnchorsFromStore);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  window.RetroSpaceUI = {
    open,
    close,
    /** 供后续步骤（家具热点等）读取当前停靠位 */
    getDockedSide: () => dockedSide,
    /** 供后续步骤判断是否正在编辑锚点（此时顶部两钮已隐藏） */
    isEditing: () => anchorEditing,
    /** 供后续步骤按需重排 */
    refresh: () => {
      if (!isActive()) return;
      applySide(dockedSide);
    }
  };
})();
