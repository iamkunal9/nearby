import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { derivePeerId } from "./lib/identity";
import { useStore } from "./store/useStore";
import "./index.css";

function start() {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}

// The id must be settled before App connects with it. Without it the random
// default still works, it just isn't protected while briefly disconnected.
derivePeerId(useStore.getState().myToken)
  .then((myPeerId) => useStore.setState({ myPeerId }))
  .catch(console.error)
  .finally(start);
