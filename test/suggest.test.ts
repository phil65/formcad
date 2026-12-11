import { describe, expect, test } from "bun:test";
import { evalNumber, resolveParams, validateRecipe } from "../ts/index.js";
import { suggestName } from "../ts/suggest.js";

const messages = (recipe: unknown) => validateRecipe(recipe).errors.map((e) => `${e.path}: ${e.message}`);

describe("suggestName", () => {
  test("typos, transpositions and case", () => {
    expect(suggestName("filet", ["fillet", "chamfer"])).toBe("fillet");
    expect(suggestName("cneter", ["center", "size"])).toBe("center");
    expect(suggestName("Width", ["width", "depth"])).toBe("width");
  });

  test("nothing when far, the same name, or a tie", () => {
    expect(suggestName("zzzz", ["box", "cylinder"])).toBeUndefined();
    expect(suggestName("size", ["size"])).toBeUndefined();
    expect(suggestName("dz", ["dx", "dy"])).toBeUndefined();
  });
});

describe("validation messages", () => {
  test("a misspelled required field is one issue with the right name", () => {
    expect(messages({ steps: [{ op: "box", id: "b", sizee: [1, 2, 3] }] })).toEqual([
      '$.steps[0].sizee: Unknown property "sizee" (did you mean "size"?)',
    ]);
  });

  test("a misspelled optional field", () => {
    expect(messages({ steps: [{ op: "box", id: "b", size: [1, 2, 3], cneter: true }] })).toEqual([
      '$.steps[0].cneter: Unknown property "cneter" (did you mean "center"?)',
    ]);
  });

  test("an unknown field without a close name lists the fields", () => {
    const [msg] = messages({ steps: [{ op: "box", id: "b", size: [1, 2, 3], note: "x" }] });
    expect(msg).toStartWith('$.steps[0].note: Unknown property "note"; the fields are: op, id, when, repeat, separate, expect, size');
  });

  test("ops: a suggestion, or the list", () => {
    const ok = { op: "box", id: "b", size: [1, 2, 3] };
    expect(messages({ steps: [ok, { op: "filet", id: "f", target: "b" }] })).toEqual([
      '$.steps[1].op: Unknown op "filet" (did you mean "fillet"?)',
    ]);
    const [msg] = messages({ steps: [{ op: "magic", id: "m" }] });
    expect(msg).toContain('Unknown op "magic"; one of: box, cylinder');
  });

  test("selector words and enum values", () => {
    const box = { op: "box", id: "b", size: [10, 10, 10] };
    const [sel] = messages({ steps: [box, { op: "fillet", id: "f", target: "b", edges: "verticle", radius: 1 }] });
    expect(sel).toEndWith('got string "verticle" (did you mean "vertical"?)');
    const hole = { op: "hole", id: "h", target: "b", face: "top", at: [[0, 0]], size: "m3" };
    const [size] = messages({ steps: [box, hole] });
    expect(size).toEndWith('got "m3" (did you mean "M3"?)');
  });
});

describe("expression messages", () => {
  test("unknown parameter and function", () => {
    expect(() => evalNumber("widht / 2", { width: 10 })).toThrow(
      'Unknown parameter "widht" in expression "widht / 2" (did you mean "width"?)',
    );
    expect(() => evalNumber("sqr(4)", {})).toThrow('Unknown function "sqr" in expression "sqr(4)" (did you mean "sqrt"?)');
    expect(() => evalNumber("foo + 1", {})).toThrow(/Unknown parameter "foo" in expression "foo \+ 1"$/);
  });

  test("operators of other languages say what to write; mod", () => {
    expect(() => evalNumber("r * 1.5^2", { r: 2 })).toThrow('"^" is not an operator in expression "r * 1.5^2": write pow(a, b)');
    expect(() => evalNumber("(2 ** 3)", {})).toThrow('"**" is not an operator in expression "(2 ** 3)": write pow(a, b)');
    expect(() => evalNumber("i % 2", { i: 3 })).toThrow('"%" is not an operator in expression "i % 2": write mod(a, b)');
    expect(evalNumber("mod(7, 3)", {})).toBe(1);
    expect(evalNumber("mod(-1, 4)", {})).toBe(3);
    expect(evalNumber("mod(5.5, 2)", {})).toBe(1.5);
    expect(() => resolveParams({ a: 2, b: "a^2" })).toThrow("write pow(a, b)");
  });
});
