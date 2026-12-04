import { render } from "@solidjs/web";

import { boot } from "./App.tsx";
import "./styles.css";

void boot(document.getElementById("app")!, (app, root) => render(app as () => never, root));
