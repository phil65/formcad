import type { CadRecipe } from "../../ts/recipe.js";

export interface PlaygroundPreset {
  id: string;
  label: string;
  recipe: CadRecipe;
}

export declare const PRESETS: PlaygroundPreset[];
