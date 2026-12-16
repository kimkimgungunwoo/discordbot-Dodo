import { choose } from "../../../shared/pathblock";
self.onmessage = ({ data }) => self.postMessage(choose(data.state, data.level));
