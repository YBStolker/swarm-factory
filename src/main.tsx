import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import "./ui/styles.css";

const root = document.getElementById("root");

if (root === null) {
  throw new Error("#root is missing");
}

// No StrictMode: its double effect invocation would boot two Pixi renderers and
// two workers in development. M1 owns the canvas imperatively.
createRoot(root).render(<App />);
