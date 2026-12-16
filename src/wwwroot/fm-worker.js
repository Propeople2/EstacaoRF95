import {evaluateFM} from './fm-quality.js';
self.onmessage=({data})=>self.postMessage(evaluateFM(data.capture,data.frequency));
