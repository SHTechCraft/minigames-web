import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

const storedTheme = localStorage.getItem("shtc:theme");
document.documentElement.classList.toggle("dark", storedTheme === "dark" || (!storedTheme && matchMedia("(prefers-color-scheme: dark)").matches));
createRoot(document.getElementById("root")!).render(<App />);
