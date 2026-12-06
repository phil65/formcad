import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, evalNumber, init, runRecipe } from "../ts/index.ts";

beforeAll(async () => {
  await init();
});

describe("parametric expression evaluator", () => {
  test("evaluates arithmetic, parameters, and math functions", () => {
    const p = { width: 60, wall: 3 };
    expect(evalNumber("width / 2 - wall", p)).toBe(27);
    expect(evalNumber("max(wall * 2, 10)", p)).toBe(10);
    expect(evalNumber("-wall + (width - 10) / 5", p)).toBe(7);
  });

  test("rejects unknown parameters and division by zero", () => {
    expect(() => evalNumber("foo + 1", {})).toThrow(/Unknown parameter/);
    expect(() => evalNumber("10 / 0", {})).toThrow(/Division by zero/);
  });
});

describe("declarative JSON CAD recipes", () => {
  test("builds a parametric NEMA-17 motor mount plate with fillets and 2x2 bolt pattern", () => {
    const motorMount: CadRecipe = {
      name: "nema17-mount",
      params: {
        size: 60,
        thickness: 6,
        cornerRadius: 6,
        boreDiameter: 22.5,
        holeSpacing: 31,
        holeDiameter: 3.4,
      },
      steps: [
        {
          op: "box",
          id: "blank",
          size: ["size", "size", "thickness"],
          center: [true, true, false],
        },
        {
          op: "fillet",
          id: "rounded",
          target: "blank",
          edges: "vertical",
          radius: "cornerRadius",
        },
        {
          op: "cylinder",
          id: "centerBore",
          radius: "boreDiameter / 2",
          height: "thickness + 4",
          origin: [0, 0, -2],
        },
        {
          op: "cylinder",
          id: "boltOne",
          radius: "holeDiameter / 2",
          height: "thickness + 4",
          origin: ["-holeSpacing / 2", "-holeSpacing / 2", -2],
        },
        {
          op: "patternLinear",
          id: "bolts",
          target: "boltOne",
          count: 2,
          step: ["holeSpacing", 0, 0],
          count2: 2,
          step2: [0, "holeSpacing", 0],
        },
        {
          op: "subtract",
          id: "mount",
          target: "rounded",
          tool: ["centerBore", "bolts"],
        },
        {
          op: "style",
          id: "final",
          target: "mount",
          name: "NEMA17_Mount",
          color: "#0f172a",
        },
      ],
      outputs: ["final"],
    };

    const res = runRecipe(motorMount);
    try {
      expect(res.outputs.length).toBe(1);
      const part = res.outputs[0];
      const m = part.measure();
      const expectedArea =
        60 * 60 -
        (4 - Math.PI) * 36 -
        Math.PI * (22.5 / 2) ** 2 -
        4 * Math.PI * (3.4 / 2) ** 2;
      expect(m.volume).toBeCloseTo(expectedArea * 6, 0);
      expect(m.isManifold).toBe(true);
      expect(part.name).toBe("NEMA17_Mount");
      expect(part.color).toEqual([15, 23, 42]);
      expect(res.summary).toContain("NEMA17_Mount");

      // Re-run with parameter override: size = 80
      const larger = runRecipe(motorMount, { size: 80 });
      try {
        expect(larger.outputs[0].measure().bounds.size[0]).toBeCloseTo(80, 2);
        expect(larger.outputs[0].measure().volume).toBeGreaterThan(m.volume);
      } finally {
        larger.dispose();
      }
    } finally {
      res.dispose();
    }
  });

  test("builds a shelled electronics enclosure with outer fillets and internal standoffs", () => {
    const enclosure: CadRecipe = {
      name: "pi-enclosure",
      params: {
        length: 90,
        width: 60,
        height: 24,
        wall: 2.5,
        filletR: 4,
      },
      steps: [
        {
          op: "box",
          id: "outer",
          size: ["length", "width", "height"],
          center: [true, true, false],
        },
        {
          op: "fillet",
          id: "rounded",
          target: "outer",
          edges: "vertical",
          radius: "filletR",
        },
        {
          op: "shell",
          id: "shellBody",
          target: "rounded",
          openFaces: "top",
          thickness: "-wall",
        },
        {
          op: "cylinder",
          id: "standoffOne",
          radius: 3.5,
          height: 6,
          origin: [-29, -24.5, "wall - 0.5"],
        },
        {
          op: "patternLinear",
          id: "standoffs",
          target: "standoffOne",
          count: 2,
          step: [58, 0, 0],
          count2: 2,
          step2: [0, 49, 0],
        },
        {
          op: "union",
          id: "caseBody",
          bodies: ["shellBody", "standoffs"],
        },
      ],
      outputs: ["caseBody"],
    };

    const res = runRecipe(enclosure);
    try {
      const m = res.outputs[0].measure();
      expect(m.isManifold).toBe(true);
      expect(m.bounds.size[0]).toBeCloseTo(90, 2);
      expect(m.bounds.size[1]).toBeCloseTo(60, 2);
      expect(m.bounds.size[2]).toBeCloseTo(24, 2);
      // Hollow interior above standoffs
      expect(res.outputs[0].classifyPoint([0, 0, 15])).toBe("outside");
      // Inside a standoff
      expect(res.outputs[0].classifyPoint([29, 24.5, 5])).toBe("inside");
    } finally {
      res.dispose();
    }
  });
});
