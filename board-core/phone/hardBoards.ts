/**
 * 第 5 项加难的测试白板（12-21）。B1–B4 太简单：五种方案成绩差不多，B4 上排得一模一样，
 * 而且 4 块板的便签都写了 near，「谁解释谁」不用读文字就知道。这批板专门补这几种情况：
 *
 * - B1n / B2n / B3n：B1–B3 原样，只把便签的 near 删掉（白板助手的说明书只是建议写 near，模型会漏）
 * - H1 登录流程：两个失败分支各自回到起点（两条回边），4 张便签都写在最后、都不写 near
 * - H2 部署五步：便签紧跟在它解释的步骤后面写，但不写 near（模型常见的写法，规则按顺序能对）
 * - H3 CI 流水线：11 个方框，一分三、三合一，两条长回边
 * - H4 网站后台：9 个方框、11 根箭头互相交错（网状），便签写在最后、不写 near
 * - H5 多节长文：一篇文章四节，节里有段落、列表、小流程、代码和输出，便签有的写 near、有的不写
 * - H6 三列对比：3 种方案 × 3 项属性，按「一列写完再写下一列」的顺序写入，没有箭头
 * - H7 决策树：三层、4 个叶子，箭头上写「是 / 否」
 * - H8 外卖订单：12 个方框的长链，三个失败分支，4 张便签写在最后、不写 near
 * - R1 白板助手真画的板：正式站 mytest1 12-21 的原样（四个话题混在一起写，方框写在它的标题前面，
 *   箭头指向后面才写的方框）
 *
 * NOTE_TRUTH 是改卷用的答案：每张便签真正解释的是哪个条目（出题时定的，不看任何方案的结果）。
 * 跑分时用它量「便签离它解释的条目多远」；离开 60 px 以上算挂错（以前挂对的都在 12–29 px，挂错的在 88 px 以上）。
 */
import { TEST_BOARDS } from "../fixtures.js";

import type { ItemInput } from "../types.js";

const withoutNear = (items: ItemInput[]): ItemInput[] =>
  items.map(({ near, ...rest }) => rest);

const truthFromNear = (items: ItemInput[]) =>
  Object.fromEntries(
    items
      .filter((it) => it.type === "note" && it.near)
      .map((it) => [it.id, it.near!]),
  );

const box = (id: string, text: string): ItemInput => ({
  id,
  type: "box",
  text,
});
const arrow = (
  id: string,
  from: string,
  to: string,
  label?: string,
): ItemInput => ({ id, type: "arrow", from, to, ...(label ? { label } : {}) });
const note = (id: string, text: string, near?: string): ItemInput => ({
  id,
  type: "note",
  text,
  ...(near ? { near } : {}),
});

export const H1_LOGIN: ItemInput[] = [
  { id: "title", type: "heading", text: "用户登录是怎么走的" },
  {
    id: "intro",
    type: "text",
    text: "用户输入账号密码后，服务器先查格式，再按账号查用户、比对密码，全部通过才发令牌。任何一步失败都回到输入页，并说明原因。",
  },
  box("in", "输入账号和密码"),
  box("fmt", "检查格式"),
  box("db", "按账号查用户"),
  box("cmp", "比对密码哈希"),
  box("tok", "发放登录令牌"),
  box("home", "进入首页"),
  box("err1", "提示：格式不对"),
  box("err2", "提示：账号或密码错误"),
  arrow("a1", "in", "fmt"),
  arrow("a2", "fmt", "db", "格式对"),
  arrow("a3", "db", "cmp"),
  arrow("a4", "cmp", "tok", "一致"),
  arrow("a5", "tok", "home"),
  arrow("a6", "fmt", "err1", "格式不对"),
  arrow("a7", "cmp", "err2", "不一致"),
  arrow("a8", "err1", "in", "重新输入"),
  arrow("a9", "err2", "in", "重新输入"),
  note("n1", "密码只存哈希值，数据库里看不到明文"),
  note("n2", "令牌 1 小时后过期，过期要重新登录"),
  note("n3", "同一账号连续错 5 次，锁定 10 分钟"),
  note("n4", "手机号和邮箱都可以当账号"),
];

export const H2_DEPLOY: ItemInput[] = [
  { id: "title", type: "heading", text: "把网站部署上线的五步" },
  box("s1", "1. 本地写好代码"),
  note("n1", "先在本机跑一遍测试"),
  box("s2", "2. 推到 GitHub"),
  box("s3", "3. Vercel 自动构建"),
  note("n2", "构建失败会发邮件提醒"),
  box("s4", "4. 打开预览地址验收"),
  box("s5", "5. 合并到 master，上线正式站"),
  note("n3", "正式站地址不变，用户刷新就能看到"),
  arrow("a1", "s1", "s2"),
  arrow("a2", "s2", "s3"),
  arrow("a3", "s3", "s4"),
  arrow("a4", "s4", "s5", "验收通过"),
  arrow("a5", "s4", "s1", "有问题，改了再推"),
];

export const H3_CI: ItemInput[] = [
  { id: "title", type: "heading", text: "一次提交要经过的检查" },
  box("c", "提交代码"),
  box("dep", "安装依赖"),
  box("ut", "单元测试"),
  box("tc", "类型检查"),
  box("lint", "代码风格"),
  box("bld", "打包构建"),
  box("pre", "部署到预览"),
  box("qa", "人工验收"),
  box("prod", "部署正式站"),
  box("mon", "盯 10 分钟报错率"),
  box("rb", "自动回滚"),
  arrow("a1", "c", "dep"),
  arrow("a2", "dep", "ut"),
  arrow("a3", "dep", "tc"),
  arrow("a4", "dep", "lint"),
  arrow("a5", "ut", "bld"),
  arrow("a6", "tc", "bld"),
  arrow("a7", "lint", "bld"),
  arrow("a8", "bld", "pre"),
  arrow("a9", "pre", "qa"),
  arrow("a10", "qa", "prod", "通过"),
  arrow("a11", "qa", "c", "不通过"),
  arrow("a12", "prod", "mon"),
  arrow("a13", "mon", "rb", "报错率升高"),
  arrow("a14", "rb", "c", "修好再提交"),
  note("n1", "风格问题大多能自动修", "lint"),
];

export const H4_BACKEND: ItemInput[] = [
  { id: "title", type: "heading", text: "一个网站后台的组成" },
  {
    id: "desc",
    type: "text",
    text: "浏览器的请求先到 API，API 按需要找认证服务、缓存和数据库；慢的活交给消息队列，后台任务慢慢做。",
  },
  box("web", "浏览器"),
  box("cdn", "CDN（图片、脚本）"),
  box("api", "API 服务"),
  box("auth", "认证服务"),
  box("cache", "缓存 Redis"),
  box("db", "数据库 Postgres"),
  box("mq", "消息队列"),
  box("job", "后台任务"),
  box("mail", "邮件服务"),
  arrow("a1", "web", "cdn", "静态文件"),
  arrow("a2", "web", "api", "接口请求"),
  arrow("a3", "api", "auth", "查令牌"),
  arrow("a4", "auth", "db"),
  arrow("a5", "api", "cache", "先查缓存"),
  arrow("a6", "cache", "db", "没命中"),
  arrow("a7", "api", "db", "写入"),
  arrow("a8", "api", "mq", "发任务"),
  arrow("a9", "mq", "job"),
  arrow("a10", "job", "db", "更新状态"),
  arrow("a11", "job", "mail", "发通知"),
  note("n1", "缓存 5 分钟过期，过期再查数据库"),
  note("n2", "发通知失败会自动重试 3 次"),
];

export const H5_GIT_ARTICLE: ItemInput[] = [
  { id: "title", type: "heading", text: "学会用 Git 的四件事" },
  {
    id: "p0",
    type: "text",
    text: "Git 记录代码的每一次改动。会这四件事，就能放心改代码，改坏了也能回去。",
  },
  { id: "h2a", type: "heading", level: 2, text: "1. 提交：给改动拍照" },
  {
    id: "pa",
    type: "text",
    text: "改完一批文件后，用 git add 选中，再用 git commit 拍一张照片，写清楚这次改了什么。",
  },
  {
    id: "la",
    type: "list",
    items: [
      "git status：看改了哪些文件",
      "git add 文件名：选中要拍的",
      'git commit -m "说明"：拍照',
    ],
  },
  note("na", "说明写「为什么改」，比写「改了什么」更有用"),
  { id: "h2b", type: "heading", level: 2, text: "2. 分支：另开一条路" },
  box("b1", "master：正式的代码"),
  box("b2", "feature：在这里试新功能"),
  box("b3", "合并回 master"),
  arrow("e1", "b1", "b2", "git switch -c"),
  arrow("e2", "b2", "b3", "试好了"),
  note("nb", "试坏了直接删掉分支，master 不受影响", "b2"),
  { id: "h2c", type: "heading", level: 2, text: "3. 撤销：回到之前" },
  {
    id: "code",
    type: "code",
    text: "git log --oneline\ngit restore app.py\ngit revert 3f2a1c9",
  },
  box("out", "改坏的文件回到上一次提交的样子"),
  arrow("e3", "code", "out", "运行"),
  note("nc1", "restore 只改工作区，不动历史"),
  note("nc2", "revert 会新增一次提交，历史不丢"),
  { id: "h2d", type: "heading", level: 2, text: "4. 同步：和别人一起写" },
  box("pull", "git pull：拿别人的改动"),
  box("push", "git push：送出自己的改动"),
  arrow("e4", "pull", "push", "先拿再送"),
  {
    id: "pd",
    type: "text",
    text: "先 pull 再 push，冲突在自己电脑上解决，不会把别人的改动冲掉。",
  },
  {
    id: "end",
    type: "text",
    text: "四件事里最常用的是提交和同步，每天都会用到。",
  },
];

export const H6_COMPARE: ItemInput[] = [
  { id: "title", type: "heading", text: "三种部署方式怎么选" },
  {
    id: "intro",
    type: "text",
    text: "按费用、上手难度、能不能自动扩容三项比较。",
  },
  box("vh", "自己的服务器"),
  box("v1", "费用：每月固定 50 元起"),
  box("v2", "上手：要自己装系统、配环境"),
  box("v3", "扩容：手动加机器"),
  box("fh", "云函数"),
  box("f1", "费用：按调用次数，没人用不花钱"),
  box("f2", "上手：只写函数，不管机器"),
  box("f3", "扩容：自动"),
  box("ph", "托管平台（Vercel）"),
  box("p1", "费用：个人项目免费"),
  box("p2", "上手：连上 GitHub 就能部署"),
  box("p3", "扩容：自动"),
  {
    id: "concl",
    type: "text",
    text: "结论：个人项目先用托管平台，流量大了再看云函数。",
  },
  note("n1", "云函数第一次调用可能要等 1–2 秒（冷启动）"),
];

export const H7_DECISION: ItemInput[] = [
  { id: "title", type: "heading", text: "周末出门前的判断" },
  box("q1", "下雨吗？"),
  box("q2", "雨大吗？"),
  box("q3", "太阳大吗？"),
  box("l1", "待在家里看电影"),
  box("l2", "带伞去咖啡馆"),
  box("l3", "戴帽子去公园"),
  box("l4", "去爬山"),
  arrow("a1", "q1", "q2", "是"),
  arrow("a2", "q1", "q3", "否"),
  arrow("a3", "q2", "l1", "大"),
  arrow("a4", "q2", "l2", "小"),
  arrow("a5", "q3", "l3", "是"),
  arrow("a6", "q3", "l4", "否"),
  note("n1", "爬山前再看一眼空气质量"),
];

export const H8_DELIVERY: ItemInput[] = [
  { id: "title", type: "heading", text: "一份外卖从下单到送达" },
  box("o1", "用户下单"),
  box("o2", "支付"),
  box("o3", "商家接单"),
  box("o4", "做菜"),
  box("o5", "等骑手"),
  box("o6", "骑手取餐"),
  box("o7", "配送中"),
  box("o8", "送达"),
  box("o9", "用户评价"),
  box("x1", "支付失败"),
  box("x2", "商家拒单，自动退款"),
  box("x3", "发超时赔付券"),
  arrow("a1", "o1", "o2"),
  arrow("a2", "o2", "o3", "成功"),
  arrow("a3", "o2", "x1", "失败"),
  arrow("a4", "x1", "o2", "重新支付"),
  arrow("a5", "o3", "o4", "接单"),
  arrow("a6", "o3", "x2", "拒单"),
  arrow("a7", "o4", "o5"),
  arrow("a8", "o5", "o6"),
  arrow("a9", "o6", "o7"),
  arrow("a10", "o7", "o8"),
  arrow("a11", "o8", "o9"),
  arrow("a12", "o7", "x3", "超过 45 分钟"),
  note("n1", "15 分钟内没付款，订单自动取消"),
  note("n2", "出餐慢时会提醒商家"),
  note("n3", "骑手位置每 10 秒更新一次"),
  note("n4", "评价可以带图"),
];

/** 正式站 mytest1 12-21 的原样（白板助手几次对话画的，只去掉了位置） */
export const R1_REAL: ItemInput[] = [
  { id: "heading1", type: "heading", text: "y=2x+1 函数图像" },
  {
    id: "text1",
    type: "text",
    text: "这是一条斜率为2、y轴截距为1的直线，经过点(0,1)和(1,3)。",
  },
  { id: "perceive", type: "box", text: "感知\n接收输入\n理解环境" },
  { id: "decide", type: "box", text: "决策\n分析信息\n制定计划" },
  { id: "act", type: "box", text: "行动\n执行计划\n输出结果" },
  { id: "arrow1", type: "arrow", from: "step1", to: "step2", label: "简化" },
  { id: "arrow2", type: "arrow", from: "step2", to: "step3", label: "除法" },
  { id: "agent-title", type: "heading", text: "Agent 的三个部件" },
  {
    id: "agent-intro",
    type: "text",
    text: "Agent 由感知、决策、行动三个核心模块组成，依次处理信息并执行任务。",
  },
  { id: "point1", type: "box", text: "点(0,1)\ny轴截距" },
  { id: "point2", type: "box", text: "点(1,3)\n斜率2" },
  { id: "line1", type: "arrow", from: "point1", to: "point2", label: "斜率2" },
  { id: "circuit-title", type: "heading", text: "串联和并联的区别" },
  {
    id: "circuit-intro",
    type: "text",
    text: "串联：电流只有一条路径；并联：电流有多条路径。",
  },
  {
    id: "series-box",
    type: "box",
    text: "串联电路\n电流只有一条路径\n灯泡依次亮起",
  },
  {
    id: "parallel-box",
    type: "box",
    text: "并联电路\n电流有多条路径\n灯泡可独立开关",
  },
  {
    id: "series-arrow",
    type: "arrow",
    from: "series-box",
    to: "parallel-box",
    label: "对比",
  },
  {
    id: "series-note",
    type: "note",
    text: "一个灯泡坏，全部熄灭",
    near: "series-box",
  },
  {
    id: "parallel-note",
    type: "note",
    text: "一个灯泡坏，其他继续亮",
    near: "parallel-box",
  },
  { id: "equation-title", type: "heading", text: "解方程：x+3x=5" },
  {
    id: "equation-intro",
    type: "text",
    text: "这是一个简单的线性方程，通过合并同类项和除法求解。",
  },
  { id: "step1", type: "box", text: "合并同类项\nx + 3x = 4x" },
  { id: "step2", type: "box", text: "方程变为\n4x = 5" },
  { id: "step3", type: "box", text: "两边除以4\nx = 5/4" },
  { id: "step4", type: "box", text: "最终解\nx = 1.25" },
  { id: "arrow3", type: "arrow", from: "step3", to: "step4", label: "结果" },
];

export const HARD_BOARDS: Record<string, ItemInput[]> = {
  B1n: withoutNear(TEST_BOARDS.B1),
  B2n: withoutNear(TEST_BOARDS.B2),
  B3n: withoutNear(TEST_BOARDS.B3),
  H1: H1_LOGIN,
  H2: H2_DEPLOY,
  H3: H3_CI,
  H4: H4_BACKEND,
  H5: H5_GIT_ARTICLE,
  H6: H6_COMPARE,
  H7: H7_DECISION,
  H8: H8_DELIVERY,
  R1: R1_REAL,
};

/**
 * 改卷答案：板 → { 便签 id: 它解释的条目 id }。两个条目都说得通时写成数组，挂在哪个旁边都算对
 * （量到其中最近的那个）。
 */
export const NOTE_TRUTH: Record<string, Record<string, string | string[]>> = {
  B1: truthFromNear(TEST_BOARDS.B1),
  B2: truthFromNear(TEST_BOARDS.B2),
  B3: truthFromNear(TEST_BOARDS.B3),
  B4: {},
  B1n: truthFromNear(TEST_BOARDS.B1),
  B2n: truthFromNear(TEST_BOARDS.B2),
  B3n: truthFromNear(TEST_BOARDS.B3),
  H1: { n1: "cmp", n2: "tok", n3: ["err2", "cmp"], n4: ["in", "db"] },
  H2: { n1: "s1", n2: "s3", n3: "s5" },
  H3: { n1: "lint" },
  H4: { n1: "cache", n2: ["mail", "job"] },
  H5: { na: ["la", "pa"], nb: "b2", nc1: "code", nc2: "code" },
  H6: { n1: ["fh", "f1", "f2", "f3"] },
  H7: { n1: "l4" },
  H8: { n1: ["o2", "x1"], n2: ["o4", "o5"], n3: ["o7", "o6"], n4: "o9" },
  R1: truthFromNear(R1_REAL),
};

/** 离它解释的条目超过这么远算挂错（px） */
export const NOTE_MISS_PX = 60;
