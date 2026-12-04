import "@fontsource/pixelify-sans/400.css";
import "@fontsource/dotgothic16/400.css";
import { render } from "@solidjs/web";

import { boot } from "./App.tsx";
import "./styles.css";

void boot(document.getElementById("app")!, (app, root) => render(app as () => never, root));
