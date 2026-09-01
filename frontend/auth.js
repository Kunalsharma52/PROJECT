// Change this if your backend runs somewhere other than localhost:5050
const API_BASE = "http://localhost:5050";

function getToken() {
  return localStorage.getItem("token");
}

function logout() {
  localStorage.removeItem("token");
  localStorage.removeItem("username");
  window.location.href = "index.html";
}

function showMessage(text, type) {
  const el = document.getElementById("message");
  if (!el) return;
  el.textContent = text;
  el.className = `message show ${type}`;
}

function hideMessage() {
  const el = document.getElementById("message");
  if (!el) return;
  el.className = "message";
}

// Wires up every .eye-toggle button on the page: click to reveal/hide
// the password in the input it's paired with via data-target.
function setupPasswordToggles() {
  document.querySelectorAll(".eye-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.target);
      if (!input) return;
      const isHidden = input.type === "password";
      input.type = isHidden ? "text" : "password";
      btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
      btn.classList.toggle("active", isHidden);
    });
  });
}
