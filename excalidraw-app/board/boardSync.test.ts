import { chatPanelInset } from "./boardSync";

const addPanel = (left: number) => {
  const panel = document.createElement("section");
  panel.className = "board-chat__panel";
  panel.getBoundingClientRect = () => ({ left } as DOMRect);
  document.body.appendChild(panel);
};

describe("chatPanelInset（对话框开着时给新条目让出右边）", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("对话框没开：不让", () => {
    expect(chatPanelInset()).toBe(0);
  });

  it("宽屏上对话框浮在右边：让出它的宽度", () => {
    addPanel(window.innerWidth - 376);
    expect(chatPanelInset()).toBe(376);
  });

  it("手机上对话框铺满整屏：不让", () => {
    addPanel(0);
    expect(chatPanelInset()).toBe(0);
  });
});
