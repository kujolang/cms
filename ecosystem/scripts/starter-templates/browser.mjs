export function mount(root) {
  const button = root.querySelector("[data-toggle]");
  const content = root.querySelector("[data-details]");
  if (!button || !content) return;
  button.setAttribute("aria-expanded", String(!content.hidden));
  button.addEventListener("click", () => {
    content.hidden = !content.hidden;
    button.setAttribute("aria-expanded", String(!content.hidden));
  });
}
