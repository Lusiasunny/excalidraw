/** 对话框解析模型给的工具参数：字符串里直接换行能修；修不好就说清楚，不当成空参数 */
import { parseToolArgs } from "./agent.js";

describe("parseToolArgs", () => {
  it("parses normal JSON", () => {
    expect(parseToolArgs('{"a":1}')).toEqual({ args: { a: 1 } });
    expect(parseToolArgs("")).toEqual({ args: {} });
    expect(parseToolArgs(undefined)).toEqual({ args: {} });
  });

  it("escapes raw newlines and tabs inside strings", () => {
    const raw =
      '{"items":[{"id":"c","type":"figure","program":"模板 电路 串联 电源=U\n并联 电压表=V 在=R1"}]}';
    const r = parseToolArgs(raw);
    expect(r).toEqual({
      args: {
        items: [
          {
            id: "c",
            type: "figure",
            program: "模板 电路 串联 电源=U\n并联 电压表=V 在=R1",
          },
        ],
      },
    });
    // 已经转义过的不重复转义；字符串外的换行照常
    expect(parseToolArgs('{\n "t": "a\\\\nb\\"c",\n "u": "x\ty"\n}')).toEqual({
      args: { t: 'a\\nb"c', u: "x\ty" },
    });
  });

  it("explains broken JSON instead of calling the tool with nothing", () => {
    const r = parseToolArgs('{"items":[{"id":"a"');
    expect("error" in r && r.error).toContain("工具参数不是合法的 JSON");
    expect("error" in r && r.error).toContain('{"items":[{"id":"a"');
    expect("error" in parseToolArgs("[1,2]")).toBe(true);
  });
});
