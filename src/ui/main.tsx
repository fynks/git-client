import { render } from "preact";
import { App } from "./App";
import "./styles/global.css";

document.title = "Git Client";

const root = document.getElementById("root");
if (root) render(<App />, root);
