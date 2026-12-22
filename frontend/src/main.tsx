import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/overpass";
import "@fontsource/overpass-mono/400.css";
import "@fontsource/overpass-mono/600.css";
import "./index.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
