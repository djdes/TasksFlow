import "./lib/polyfills";
import { createRoot } from "react-dom/client";
import App from "./App";
import { installErrorReporting } from "./lib/error-reporting";
import { installHumanCheck } from "./lib/human-check";
import { enterDemo, isDemo } from "./demo/demo-mode";
import { registerServiceWorker } from "./lib/pwa";
import { applyReadingPrefs } from "./lib/reading-prefs";
import "./index.css";
import "./motion.css";
import "./workspace.css";

async function start() {
  // «Крупный текст» и «Контраст» — до первого рендера, без мигания мелким текстом.
  applyReadingPrefs();
  // /demo — кабинет без регистрации: API отвечает из памяти браузера.
  if (window.location.pathname === "/demo") {
    enterDemo();
    window.history.replaceState(null, "", "/dashboard");
  }
  if (isDemo()) {
    const { installDemoApi } = await import("./demo/demo-api");
    installDemoApi();
  } else {
    installErrorReporting();
    installHumanCheck();
  }
  createRoot(document.getElementById("root")!).render(<App />);
  registerServiceWorker();
}

void start();
