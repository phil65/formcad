import type { CadRecipe } from "../../ts/recipe.ts";

export interface PlaygroundPreset {
  id: string;
  label: string;
  recipe: CadRecipe;
}

export declare const PRESETS: PlaygroundPreset[];
