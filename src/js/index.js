// Single module entry for the app
import { init, wireEvents, controller } from "./controller/questController.js";
import {
  getKeystrokeLog,
  clearKeystrokeLog,
  buildConfusionMatrix,
} from "./state/keystrokeLog.js";

// Console access to the keystroke log, e.g.
// console.table(CJL.keystrokeLog.confusionMatrix())
window.CJL = {
  ...window.CJL,
  keystrokeLog: {
    entries: getKeystrokeLog,
    clear: clearKeystrokeLog,
    confusionMatrix: buildConfusionMatrix,
  },
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", function () {
    init();
    wireEvents();
  });
} else {
  init();
  wireEvents();
}

// Optional: expose minimal debug toggle via URL hash
try {
  if (window && window.location && /debug/.test(window.location.hash)) {
    controller.setDebug && controller.setDebug(true);
  }
} catch (e) {}
