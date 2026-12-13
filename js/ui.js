// Small DOM helpers.

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Tagged template that escapes interpolated values unless wrapped in raw(). */
export function html(strings, ...values) {
  let out = "";
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) {
      const v = values[i];
      if (v && v.__raw) out += v.value;
      else if (Array.isArray(v)) out += v.map((x) => (x && x.__raw ? x.value : esc(x))).join("");
      else out += esc(v);
    }
  });
  return { __raw: true, value: out };
}
export const raw = (value) => ({ __raw: true, value });

export function render(el, tpl) { el.innerHTML = tpl.__raw ? tpl.value : esc(tpl); }

let toastTimer = 0;
export function toast(msg, ms = 2800) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

export function setHeader(title, { back = false } = {}) {
  document.getElementById("page-title").textContent = title;
  document.title = title === "Recipes" ? "Recipe Tracker" : `${title} · Recipe Tracker`;
  document.getElementById("back-btn").hidden = !back;
}

export function setActiveTab(name) {
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.tab === name));
}

/** Show a blocking busy overlay; returns a function that updates or closes it. */
export function busy(message) {
  const el = document.createElement("div");
  el.className = "busy";
  el.innerHTML = `<div class="busy-card"><div class="spinner"></div><p></p></div>`;
  el.querySelector("p").textContent = message;
  document.body.appendChild(el);
  return {
    update: (m) => { el.querySelector("p").textContent = m; },
    close: () => el.remove(),
  };
}
