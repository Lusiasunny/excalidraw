import { fileIdsInAllBoards } from "../data/localStorage";

import { boardIdFromUrl, boardStorageKey, isBoardStorageKey } from "./boardId";

describe("每块白板各存一份本机画布", () => {
  it("地址里的 ?board：没有或不合法就是 main", () => {
    expect(boardIdFromUrl("")).toBe("main");
    expect(boardIdFromUrl("?board=mytest1")).toBe("mytest1");
    expect(boardIdFromUrl("?board=../x")).toBe("main");
  });

  it("main 用原来的键（原来画的都还在），别的板加后缀", () => {
    expect(boardStorageKey("excalidraw", "main")).toBe("excalidraw");
    expect(boardStorageKey("excalidraw", "mytest1")).toBe(
      "excalidraw:board:mytest1",
    );
    expect(isBoardStorageKey("excalidraw:board:mytest1", "excalidraw")).toBe(
      true,
    );
    expect(isBoardStorageKey("excalidraw-state", "excalidraw")).toBe(false);
  });

  it("清图片时算上所有板用到的（打开 A 板不删 B 板的图）", () => {
    localStorage.clear();
    localStorage.setItem(
      "excalidraw",
      JSON.stringify([{ id: "1", type: "image", fileId: "f-main" }]),
    );
    localStorage.setItem(
      "excalidraw:board:b",
      JSON.stringify([
        { id: "2", type: "image", fileId: "f-b" },
        { id: "3", type: "rectangle" },
      ]),
    );
    localStorage.setItem("excalidraw:board:bad", "{坏了");
    localStorage.setItem(
      "excalidraw-state",
      JSON.stringify({ fileId: "not-a-scene" }),
    );
    expect(fileIdsInAllBoards().sort()).toEqual(["f-b", "f-main"]);
    localStorage.clear();
  });
});
