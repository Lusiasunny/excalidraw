/* eslint-disable */
// 讲题 v2 页面上的图标和题目小图：照原型（完整流程/app.js）原样搬过来
export const PI: Record<string, string> = {
  cam: '<svg class="i " viewBox="0 0 24 24"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  img: '<svg class="i " viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/></svg>',
  clip: '<svg class="i " viewBox="0 0 24 24"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>',
  home: '<svg class="i " viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>',
  list: '<svg class="i " viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9h10M7 13h10M7 17h6"/></svg>',
  ask: '<svg class="i " viewBox="0 0 24 24"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  chart:
    '<svg class="i " viewBox="0 0 24 24"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 6-7"/></svg>',
  gear: '<svg class="i " viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  back: '<svg class="i " viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg>',
  x: '<svg class="i " viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  right: '<svg class="i " viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>',
  check:
    '<svg class="i " viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  flash:
    '<svg class="i " viewBox="0 0 24 24"><path d="M13 2 3 14h9l-1 8 10-12h-9z"/></svg>',
  rot: '<svg class="i " viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  edit: '<svg class="i " viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  play: '<svg class="i " viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  down: '<svg class="i " viewBox="0 0 24 24"><path d="M12 4v12M6 10l6 6 6-6"/><path d="M4 20h16"/></svg>',
  search:
    '<svg class="i " viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  clock:
    '<svg class="i " viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  spark:
    '<svg class="i " viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>',
  phone:
    '<svg class="i " viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>',
  up: '<svg class="i " viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  wifi: '<svg class="i " viewBox="0 0 24 24"><path d="M2 8.8a15 15 0 0 1 20 0"/><path d="M5 12.6a10 10 0 0 1 14 0"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><path d="M12 20h.01"/><path d="m3 3 18 18"/></svg>',
  tq: '<svg class="i " viewBox="0 0 24 24"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  key: '<svg class="i " viewBox="0 0 24 24"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/></svg>',
  you: '<svg class="i " viewBox="0 0 24 24"><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/></svg>',
};

export const TH: Record<string, string> = {
  tri: '<svg viewBox="0 0 60 60"><path d="M10 8 L10 50 L52 50 Z"/><path class="r" d="M10 50 L25 30"/><path d="M10 45 H15 V50" stroke-width="1.1"/></svg>',
  para: '<svg viewBox="0 0 60 60"><path d="M4 40 H56 M22 6 V56" stroke-width="1.1"/><path d="M8 12 Q30 70 52 12"/><circle class="r" cx="30" cy="41" r="2"/></svg>',
  line: '<svg viewBox="0 0 60 60"><path d="M6 48 H56 M12 4 V54" stroke-width="1.1"/><path d="M12 18 L48 48" /><path class="r" d="M12 18 L12 48 L48 48" stroke-dasharray="3 3"/></svg>',
  circle:
    '<svg viewBox="0 0 60 60"><circle cx="30" cy="30" r="22"/><path d="M8 30 H52 L22 10 Z"/><path class="r" d="M8 30 L22 10"/></svg>',
  lever:
    '<svg viewBox="0 0 60 60"><path d="M6 26 H54" stroke-width="2.4"/><path d="M6 26 L2 34 H10 Z"/><path d="M30 26 V40"/><rect x="25" y="40" width="10" height="8"/><path class="r" d="M54 26 V8 M50 12 L54 8 L58 12"/></svg>',
  slope:
    '<svg viewBox="0 0 60 60"><path d="M4 52 H56 L4 18 Z"/><path d="M20 28 L30 21 L36 30 L26 37 Z"/><path class="r" d="M28 30 V48 M25 45 L28 48 L31 45"/></svg>',
  circuit:
    '<svg viewBox="0 0 60 60"><rect x="8" y="12" width="44" height="36" rx="2"/><path d="M24 12 V6 M30 12 V9" /><rect x="20" y="44" width="10" height="8" fill="#fff"/><circle class="r" cx="44" cy="30" r="5" fill="#fff"/></svg>',
  lens: '<svg viewBox="0 0 60 60"><path d="M4 40 H56" stroke-width="1.1"/><path d="M30 14 Q36 30 30 46 Q24 30 30 14"/><path d="M12 40 V30" /><path class="r" d="M12 30 L30 30 L48 46"/></svg>',
  flask:
    '<svg viewBox="0 0 60 60"><path d="M10 14 L32 30" stroke-width="2.2"/><path d="M14 40 Q14 46 20 46 Q26 46 26 40 Q26 32 20 32 Q14 32 14 40" /><path d="M32 30 H50 V50"/><path class="r" d="M40 54 Q50 46 54 54"/></svg>',
};
