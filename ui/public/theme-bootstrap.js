// Runs before React under script-src 'self'. Mirror lib/theme.ts, including
// the default when the browser denies storage or a preference is invalid.
(function () {
  var mode, density;
  try {
    mode = localStorage.getItem("clepsydra.theme");
    density = localStorage.getItem("clepsydra.density");
  } catch { /* Storage blocked. */ }
  var dark = mode === "dark" ||
    (mode === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.classList.toggle("paper", !dark);
  root.style.colorScheme = dark ? "dark" : "light";
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? "#101010" : "#ffffff";
  if (density === "compact" || density === "spacious") root.dataset.density = density;
})();
