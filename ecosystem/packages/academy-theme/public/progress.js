const key="kujo.academy.completed.v1";
const isSlug=(value)=>typeof value === "string" && /^[a-z0-9][a-z0-9_-]{1,63}$/u.test(value);

function load() {
  try {
    const values=JSON.parse(window.localStorage.getItem(key));
    return new Set(Array.isArray(values) ? values.filter(isSlug).slice(-500) : []);
  } catch { return new Set(); }
}
const completed=load();
const markers=[...document.querySelectorAll("[data-lesson-state]")];
for (const marker of markers) marker.hidden=!completed.has(marker.dataset.lessonState);
for (const button of document.querySelectorAll("[data-complete]")) {
  const lesson=button.dataset.complete;
  if (!isSlug(lesson)) continue;
  const status=document.querySelector("[data-progress-status]");
  if (completed.has(lesson)) {
    button.disabled=true;
    status.textContent="Completed on this device.";
  }
  button.addEventListener("click",()=>{
    completed.add(lesson);
    try {
      window.localStorage.setItem(key,JSON.stringify([...completed].slice(-500)));
      status.textContent="Completed on this device.";
      button.disabled=true;
      for (const marker of markers) if (marker.dataset.lessonState === lesson) marker.hidden=false;
    } catch { status.textContent="This browser did not save the lesson status."; }
  });
}
