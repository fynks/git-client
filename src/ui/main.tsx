import { render } from "preact";
import { App } from "./App";
import "./styles/global.css";

document.title = "Git Client";

// This page was served, so the launcher token is spent and the cookie is set:
// drop it from the address bar, the history entry and any bookmark.
const url = new URL(location.href);
if (url.searchParams.has("token")) {
  url.searchParams.delete("token");
  history.replaceState(history.state, "", url);
}

const root = document.getElementById("root");
if (root) render(<App />, root);
