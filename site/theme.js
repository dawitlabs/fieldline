const scheme = matchMedia("(prefers-color-scheme: dark)");
const apply = () => (document.documentElement.dataset.theme = scheme.matches ? "dark" : "light");
apply();
scheme.addEventListener("change", apply);
