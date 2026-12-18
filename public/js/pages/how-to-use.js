import { highlightNav } from "/js/common.js";
highlightNav();
const tabs = [...document.querySelectorAll("[role=tab]")];
function pick(t) {
  for (const b of tabs) {
    const on = b === t;
    b.setAttribute("aria-selected", on);
    document.getElementById(b.getAttribute("aria-controls")).hidden = !on;
  }
  history.replaceState(null, "", "#" + (t.id === "t-team" ? "team" : "contributor"));
}
tabs.forEach((b) => b.addEventListener("click", () => pick(b)));
if (location.hash === "#team") pick(tabs[1]);
