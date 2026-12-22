// Run before the first paint on both the startup and connection screens.
const root = document.documentElement;
let language = navigator.language;
let mode: string | null = null;
try {
  language = localStorage.getItem("omp-lang") || language;
  mode = localStorage.getItem("omp-theme-mode");
} catch {
  // Private WebViews can disable storage.
}
root.lang = /^zh/i.test(language) ? "zh-CN" : "en";
if (mode === "system") {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const update = () => { root.dataset.colorMode = dark.matches ? "dark" : "light"; };
  update();
  dark.addEventListener("change", update);
} else {
  root.dataset.colorMode = mode === "light" ? "light" : "dark";
}
