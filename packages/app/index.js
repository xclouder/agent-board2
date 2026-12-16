import { registerRootComponent } from "expo";
import "./src/runtime";
import { initDiagnostics } from "./src/diagnostics";
import App from "./src/App";

initDiagnostics();
registerRootComponent(App);
