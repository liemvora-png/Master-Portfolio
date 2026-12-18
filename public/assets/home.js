(function () {
  // Programme unfolding: rows assemble on scroll; content stays visible without JS or under reduced motion.
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduce && "IntersectionObserver" in window) {
    document.documentElement.classList.add("home-motion");
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("in-view");
        observer.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.15 });

    document.querySelectorAll("[data-reveal]").forEach(function (el, i) {
      el.style.setProperty("--i", String(i % 5));
      observer.observe(el);
    });

    var newsList = document.getElementById("home-news-list");
    if (newsList && "MutationObserver" in window) {
      new MutationObserver(function () {
        newsList.querySelectorAll(".home-news-item").forEach(function (row, idx) {
          if (row.hasAttribute("data-reveal")) return;
          row.setAttribute("data-reveal", "");
          row.style.setProperty("--i", String(idx % 5));
          observer.observe(row);
        });
      }).observe(newsList, { childList: true });
    }
  }
})();
