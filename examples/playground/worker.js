import { startCadWorker } from "./dist/worker.js";

startCadWorker(new URL("./pkg/formcad_bg.wasm", import.meta.url));
