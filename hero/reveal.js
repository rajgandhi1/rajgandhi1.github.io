// Text below the hero fades up once, as it scrolls into view. Without this script everything is simply shown
const watch = new IntersectionObserver(seen => {
    for (const e of seen) if (e.isIntersecting || e.boundingClientRect.top < 0) {
        e.target.classList.remove('wait');
        watch.unobserve(e.target);
    }
});

for (const el of document.querySelectorAll('.plain h2, .body > :not(ul), .body li')) {
    if (el.getBoundingClientRect().top < innerHeight) continue;
    el.classList.add('reveal', 'wait');
    watch.observe(el);
}
