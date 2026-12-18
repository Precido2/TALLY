import { highlightNav } from "/js/common.js";
highlightNav();
for (const pre of document.querySelectorAll("pre.copy")) {
  const b = document.createElement("button");
  b.className = "copy-btn"; b.type = "button"; b.textContent = "Copy";
  b.onclick = async () => { try { await navigator.clipboard.writeText(pre.innerText.replace(/^Copy\n?/, "")); b.textContent = "Copied"; } catch { b.textContent = "Press Ctrl+C"; } setTimeout(() => (b.textContent = "Copy"), 1500); };
  pre.append(b);
}
