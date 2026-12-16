import { parentPort, workerData } from "node:worker_threads";
import { choose } from "../../shared/pathblock.js";
parentPort!.postMessage(choose(workerData.state, workerData.level));
