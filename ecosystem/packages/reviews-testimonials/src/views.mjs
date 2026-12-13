const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escape = (value) => String(value).replace(/[&<>"']/g, (character) => entities[character]);

function layout(title, content, bodyClass = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><link rel="stylesheet" href="/assets/reviews.css"><script type="module" src="/assets/reviews.mjs"></script></head><body class="${escape(bodyClass)}"><main><header><h1>${escape(title)}</h1></header><p id="notice" role="status"></p>${content}</main></body></html>`;
}

function reviewCard(review, quote) {
  const text = quote ? `<blockquote>${escape(review.body)}</blockquote>` : `<p>${escape(review.body)}</p>`;
  return `<article class="review"><h2>${escape(review.title)}</h2><p class="rating">${review.rating} out of 5</p>${text}<footer>${escape(review.author)}${review.verified ? " · Verified customer" : ""}</footer></article>`;
}

const form = `<section><h2>Share your experience</h2>
<form id="review" method="post">
<label>Public display name<input name="author" required maxlength="80" autocomplete="nickname"></label>
<label>Headline<input name="title" required maxlength="120"></label>
<label>Rating<select name="rating" required><option value="">Choose a rating</option><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></label>
<label>Review<textarea name="body" required minLength="20" maxlength="2000"></textarea></label>
<label>Customer verification code <small>(optional)</small><input name="proof" maxlength="180" autocomplete="off"></label>
<label class="check"><input name="publishConsent" type="checkbox" required>I agree to publish this review and my display name.</label>
<label class="check"><input name="testimonialConsent" type="checkbox">You may also display this review as a testimonial.</label>
<label class="honeypot" aria-hidden="true">Leave empty<input name="website" tabindex="-1" autocomplete="off"></label>
<button type="submit" disabled>Submit review</button>
<noscript><p>Enable JavaScript to submit a review.</p></noscript>
</form></section>`;

export function publicPage(collection, reviews, testimonials, offset, hasMore) {
  const kind = testimonials ? "testimonials" : "reviews";
  const key = escape(collection.key);
  const pages = `<nav aria-label="Review pages">${offset ? `<a href="/${kind}/${key}?offset=${offset - 12}">Previous</a>` : ""}${hasMore && offset < 12_000 ? `<a href="/${kind}/${key}?offset=${offset + 12}">Next</a>` : ""}</nav>`;
  const items = reviews.length ? reviews.map((review) => reviewCard(review, testimonials)).join("") :
    `<p>No published ${kind} yet.</p>`;
  const palette = collection.appearance?.palette ?? "paper";
  const arrangement = collection.appearance?.layout ?? "grid";
  return layout(collection.label + " " + kind, `<nav aria-label="Collection"><a href="/reviews/${key}">Reviews</a><a href="/testimonials/${key}">Testimonials</a></nav><section class="list">${items}</section>${pages}${testimonials ? "" : form}`, `review-palette-${palette} review-layout-${arrangement}`);
}

export const adminPage = layout("Reviews & Testimonials", `<section><h2>Access your workspace</h2><label>Administration bearer<input id="credential" type="password" autocomplete="off"></label><button id="unlock">Open workspace</button><button id="lock" class="secondary">Lock</button></section><div id="workspace"></div>`);

export const notFound = layout("Collection unavailable", "<p>This collection could not be found.</p>");
