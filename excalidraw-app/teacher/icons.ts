/* eslint-disable */
// 讲题 v2 的图标：照原型（完整流程/board2.js 的 I、shared/board.js 的莫诺头像）原样搬过来
export const I = {
  pause:
    '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l1-5L16 4l4 4L9 19z"/><path d="M13.5 6.5l4 4"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  mic: '<svg class="mic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  send: '<svg class="snd" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  tq: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  key: '<svg class="ic" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M11.5 2.3a.5.5 0 0 1 1 0l2.3 4.7a2.1 2.1 0 0 0 1.6 1.2l5.2.7a.5.5 0 0 1 .3.9l-3.8 3.7a2.1 2.1 0 0 0-.6 1.9l.9 5.1a.5.5 0 0 1-.8.6l-4.6-2.4a2.1 2.1 0 0 0-2 0L6.4 21a.5.5 0 0 1-.8-.6l.9-5.1a2.1 2.1 0 0 0-.6-1.9L2.2 9.8a.5.5 0 0 1 .3-.9l5.1-.7a2.1 2.1 0 0 0 1.6-1.2z"/></svg>',
  you: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/></svg>',
  eye: '<svg class="ey" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeoff:
    '<svg class="ey" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.7 5.1A10.7 10.7 0 0 1 22 12a14 14 0 0 1-1.6 2.4"/><path d="M14.1 14.2a3 3 0 0 1-4.2-4.2"/><path d="M17.5 17.5A10.7 10.7 0 0 1 2 12a14 14 0 0 1 4.5-5.1"/><path d="m2 2 20 20"/></svg>',
  tpen:
    '<svg viewBox="0 -3 40 40"><path d="M5 24 L24 1 Q27 -2 30 1 L33 4 Q36 7 33 10 L12 31 Z" style="fill:var(--tc)"/>' +
    '<path d="M24 1 Q27 -2 30 1 L33 4 Q36 7 33 10 L29.5 6.5 Q31 5 29 3 L27 1.5 Z" style="fill:var(--tc-deep)"/>' +
    '<path d="M2 33 L5 24 L12 31 Z" fill="#f1e3c8"/><path d="M2 33 L3.2 29.4 L5.6 31.8 Z" fill="#1c1c1e"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  // 工具像 iPhone 标记里的笔：竖着放，笔尖是当前颜色
  t_pen:
    '<svg viewBox="0 0 20 46"><path class="bd" d="M4 46V15L10 2l6 13v31z"/><path class="tp" d="M7.4 7.6 10 2l2.6 5.6z"/><rect class="bn" x="4" y="24" width="12" height="5"/></svg>',
  t_hl: '<svg viewBox="0 0 20 46"><path class="bd" d="M3 46V17l3-5h8l3 5v29z"/><path class="tp" d="M6 12V5.5L14 2v10z"/><rect class="bn" x="3" y="24" width="14" height="5"/></svg>',
  t_er: '<svg viewBox="0 0 20 46"><path class="bd" d="M3 46V13q0-7 7-7t7 7v33z"/><path class="tp er" d="M3 16q0-10 7-10t7 10v3H3z"/></svg>',
  bot:
    '<svg class="bot" viewBox="0 0 160 130" aria-label="莫诺老师">' +
    '<line class="ant" x1="80" y1="30" x2="80" y2="14"/><circle class="bulb" cx="80" cy="11" r="6"/>' +
    '<rect x="14" y="62" width="10" height="30" rx="4" fill="#2d3038"/><rect x="136" y="62" width="10" height="30" rx="4" fill="#2d3038"/>' +
    '<rect class="head" x="22" y="30" width="116" height="96" rx="26"/>' +
    '<rect class="screen" x="34" y="42" width="92" height="66" rx="16"/>' +
    '<rect class="eye" x="58" y="56" width="11" height="18" rx="3"/><rect class="eye" x="91" y="56" width="11" height="18" rx="3"/>' +
    '<g class="mouth"><rect x="68" y="86" width="4" height="10" rx="2"/><rect x="74" y="84" width="4" height="14" rx="2"/>' +
    '<rect x="80" y="86" width="4" height="10" rx="2"/><rect x="86" y="84" width="4" height="14" rx="2"/></g></svg>',
};
