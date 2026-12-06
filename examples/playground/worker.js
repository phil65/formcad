import { startCadWorker } from "./dist/worker.js";

startCadWorker(new URL("./pkg/solidcraft_wasm_bg.wasm", import.meta.url));
