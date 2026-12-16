import { documentLanguage } from "../kit.mjs";
import { readFileSync } from "node:fs";
import { kit } from "../kit.mjs";
const { cover, entryPath, h, head, menu, metadata, paginate, pager, paragraphs, publicLink, searchForm, seo, slugPattern } = kit;
const manifest=JSON.parse(readFileSync(new URL("../kujo-theme.json",import.meta.url)));
const defaultNav=[{label:"Course catalog",url:"/courses"},{label:"Instructors",url:"/instructors"}];
const link=(entry)=>`<a href="${entryPath(entry)}">${h(entry.title)}</a>`;

function button(value,text,variant="button") {
  const href=publicLink(value);
  return href ? `<a class="${variant}" href="${h(href)}">${h(text)}</a>` : "";
}
function layout(context,page) {
  const {settings,pathname,menus}=context;
  return `<!doctype html><html ${documentLanguage(context.settings)}><head>${head(context,page)}<script src="/assets/progress.js" type="module"></script></head><body>
  <a class="skip" href="#main">Skip to content</a><header class="mast width"><a class="brand" href="/">${h(settings.site_title)}</a>
  <nav aria-label="Primary">${menu(menus.header,defaultNav,pathname)}</nav>${button(settings.learning_url,"Learning account","link-button")}</header>
  <main id="main" tabindex="-1">${page.body}</main><footer class="foot width"><a class="brand" href="/">${h(settings.site_title)}</a>
  <nav aria-label="Footer">${menu(menus.footer,defaultNav,pathname)}</nav></footer></body></html>`;
}

function cards(items) {
  return items.length ? `<div class="cards">${items.map((entry)=>`<article>${cover(entry,'loading="lazy"')}
    <h3>${link(entry)}</h3><p>${h(entry.excerpt)}</p></article>`).join("")}</div>` : '<p class="empty">No courses or profiles have been published here yet.</p>';
}

function lessonSummary(lesson) {
  const data=metadata(lesson.meta_json);
  const duration=Number.isInteger(data.lesson_minutes) && data.lesson_minutes>0 && data.lesson_minutes<721 ? `${data.lesson_minutes} min` : "";
  return `<li>${link(lesson)}${duration ? `<span>${duration}</span>` : ""}${data.requires_enrollment === true
    ? "<span>Enrollment required</span>" : `<span class="marked" data-lesson-state="${h(lesson.slug)}" hidden>Complete</span>`}</li>`;
}

const lessonsIn = (rows,slug)=>rows.filter((lesson)=>metadata(lesson.meta_json).course_slug === slug)
  .sort((a,b)=>Number(metadata(a.meta_json).lesson_order || 0)-Number(metadata(b.meta_json).lesson_order || 0));

async function home(context) {
  const [courses,people,intro]=await Promise.all([
    context.cms.list("course",{count:9}),context.cms.list("instructor",{count:5}),context.cms.entry("page","academy-home"),
  ]);
  return {body:`<section class="hero"><div class="width hero-inner"><header>
    <h1>${h(intro?.title || context.settings.site_title)}</h1><p>${h(intro?.excerpt || context.settings.site_description)}</p>
    ${button("/courses","Explore courses")}</header>${intro ? cover(intro,'fetchpriority="high"') : ""}</div></section>
    <section class="width section"><div class="section-head"><h2>Courses</h2><a href="/courses">Browse the catalog →</a></div>${cards(courses.items)}</section>
    <section class="width section"><div class="section-head"><h2>Meet your instructors</h2><a href="/instructors">All instructors →</a></div>${cards(people.items)}</section>`};
}

async function archive(context,type,title) {
  const {cms,settings,searchParams,pathname}=context;
  const feed=await cms.recent(type);
  const query=type === "course" ? (searchParams.get("q") || "").trim().slice(0,200) : "";
  const entries=feed.items.filter((entry)=>!query || `${entry.title} ${entry.excerpt}`.toLowerCase().includes(query.toLowerCase()));
  const found=paginate(entries,searchParams.get("page"),settings.page_size);
  return {title,robots:query ? "noindex,follow" : "",body:`<section class="width listing"><h1>${h(title)}</h1>
    ${type === "course" ? searchForm(query,"Search courses") : ""}<h2 class="sr-only">Published entries</h2>
    ${cards(found.items)}${pager(found,pathname,query)}${feed.truncated ? '<p class="empty">This view contains up to 200 published entries.</p>' : ""}</section>`};
}

async function course(context,entry) {
  const {cms,settings}=context;
  const data=metadata(entry.meta_json);
  const [all,teacher]=await Promise.all([cms.related("lesson","course_slug",entry.slug),slugPattern.test(data.instructor_slug || "")
    ? cms.entry("instructor",data.instructor_slug): null]);
  const lessons=lessonsIn(all.items,entry.slug);
  const enroll=publicLink(data.enrollment_url) || settings.enrollment_url;
  return {...seo(entry,""),body:`<article class="width detail"><header><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p>
    ${teacher ? `<p>Taught by ${link(teacher)}</p>` : ""}${button(enroll,"Enroll")}</header>${cover(entry)}
    <div class="course-grid"><div class="prose">${paragraphs(entry.body)}</div><section class="lesson-panel"><h2>Course lessons</h2>
    ${lessons.length ? `<ol class="lesson-list">${lessons.map(lessonSummary).join("")}</ol>` : '<p class="empty">Lessons will appear here when published.</p>'}
    </section></div></article>`};
}

async function lesson(context,entry) {
  const {cms,settings}=context;
  const data=metadata(entry.meta_json);
  const courseSlug=slugPattern.test(data.course_slug || "") ? data.course_slug : "";
  const [parent,feed]=courseSlug ? await Promise.all([cms.entry("course",courseSlug),cms.related("lesson","course_slug",courseSlug)]) : [null,{items:[]}];
  const siblings=lessonsIn(feed.items,courseSlug);
  const current=siblings.findIndex((item)=>item.slug === entry.slug);
  const previous=current>0 ? siblings[current-1] : null;
  const following=current>=0 ? siblings[current+1] : null;
  const account=publicLink(data.entitlement_url) || publicLink(settings.learning_url) || publicLink(settings.enrollment_url);
  const restricted=data.requires_enrollment === true;
  return {...seo(entry,""),...(restricted && { robots: "noindex,follow" }),body:`<article class="width detail"><header>${parent ? `<p>${link(parent)}</p>` : ""}<h1>${h(entry.title)}</h1>
    <p class="deck">${h(entry.excerpt)}</p></header><div class="course-grid"><div class="prose">${restricted
    ? `<div class="restricted"><h2>Continue in your learning account</h2><p>Open the course provider to verify enrollment before viewing this lesson.</p>
    ${button(account,"Open learning account")}</div>`
    : `${cover(entry)}${paragraphs(entry.body)}<button class="button" type="button" data-complete="${h(entry.slug)}">Mark complete on this device</button>
    <p data-progress-status aria-live="polite"></p>`}</div>${siblings.length ? `<section class="lesson-panel"><h2>Course lessons</h2><ol class="lesson-list">${siblings.map(lessonSummary).join("")}</ol></section>` : ""}</div>
    ${previous || following ? `<nav aria-label="Lesson navigation" class="pager">${previous ? link(previous) : ""}${following ? link(following) : ""}</nav>` : ""}</article>`};
}

async function detail(context,type,slug) {
  const entry=await context.cms.entry(type,slug);
  if (!entry) return null;
  if (type === "course") return course(context,entry);
  if (type === "lesson") return lesson(context,entry);
  const associated=type === "instructor" ? (await context.cms.related("course","instructor_slug",slug)).items.filter((item)=>metadata(item.meta_json).instructor_slug === slug) : [];
  return {...seo(entry,""),body:`<article class="width detail"><h1>${h(entry.title)}</h1><p class="deck">${h(entry.excerpt)}</p>
    ${cover(entry)}<div class="prose">${paragraphs(entry.body)}</div>${associated.length ? `<section class="section"><h2>Courses</h2>${cards(associated)}</section>` : ""}</article>`};
}

async function page(context) {
  const {pathname}=context;
  if (pathname === "/") return home(context);
  if (pathname === "/courses") return archive(context,"course","Course catalog");
  if (pathname === "/instructors") return archive(context,"instructor","Instructors");
  const [,type,slug]=pathname.split("/");
  return manifest.content_types.includes(type) && slugPattern.test(slug || "") && pathname === `/${type}/${slug}` ? detail(context,type,slug) : null;
}
const missing=()=>({title:"Page not found",body:'<section class="width listing"><h1>Page not found</h1><p>This lesson or page is unavailable.</p><a href="/courses">Browse courses</a></section>'});
const unavailable=()=>({title:"Learning site temporarily unavailable",body:'<section class="width listing"><h1>Learning site temporarily unavailable</h1><p>Try again shortly to load the catalog.</p><a href="/">Return home</a></section>'});
export const theme={manifest,layout,page,missing,unavailable};
