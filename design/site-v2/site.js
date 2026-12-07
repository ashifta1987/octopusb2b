/* Services mega menu, mobile sheet, sticky sub-nav highlighting, help search. */
(function () {
  var isPhone = function () { return window.matchMedia('(max-width: 1079px)').matches; };
  var trigger = document.querySelector('[data-mega-trigger]');
  var panel = document.querySelector('[data-mega-panel]');
  var menuBtn = document.querySelector('[data-menu-trigger]');
  var sheet = document.querySelector('[data-sheet="menu"]');

  function openSheet() {
    if (!sheet) return;
    sheet.setAttribute('data-open', 'true');
    document.body.style.overflow = 'hidden';
    var f = sheet.querySelector('a[href], button');
    if (f) f.focus();
  }
  function closeSheet() {
    if (!sheet) return;
    sheet.setAttribute('data-open', 'false');
    document.body.style.overflow = '';
    if (menuBtn) menuBtn.focus();
  }
  function closeMega(focus) {
    if (!trigger || !panel) return;
    trigger.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    if (focus) trigger.focus();
  }

  if (trigger && panel) {
    trigger.addEventListener('click', function () {
      if (isPhone()) { openSheet(); return; }
      var open = trigger.getAttribute('aria-expanded') === 'true';
      if (open) { closeMega(false); return; }
      trigger.setAttribute('aria-expanded', 'true');
      panel.hidden = false;
      var f = panel.querySelector('a[href]');
      if (f) f.focus();
    });
    document.addEventListener('click', function (e) {
      if (trigger.getAttribute('aria-expanded') !== 'true') return;
      if (trigger.contains(e.target) || panel.contains(e.target)) return;
      closeMega(false);
    });
  }
  if (menuBtn) menuBtn.addEventListener('click', openSheet);
  Array.prototype.forEach.call(document.querySelectorAll('[data-sheet-close], .sheet-scrim'), function (el) {
    el.addEventListener('click', closeSheet);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (sheet && sheet.getAttribute('data-open') === 'true') { closeSheet(); return; }
    closeMega(true);
  });

  /* sticky sub-nav: mark the section currently in view */
  var subLinks = Array.prototype.slice.call(document.querySelectorAll('.subnav a'));
  if (subLinks.length && 'IntersectionObserver' in window) {
    var byId = {};
    subLinks.forEach(function (a) {
      var el = document.getElementById(a.getAttribute('href').slice(1));
      if (el) byId[el.id] = a;
    });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var a = byId[en.target.id];
        if (!a) return;
        if (en.isIntersecting) {
          subLinks.forEach(function (x) { x.style.borderBottomColor = 'transparent'; x.style.color = ''; });
          a.style.borderBottomColor = 'var(--navy)';
          a.style.color = 'var(--navy)';
        }
      });
    }, { rootMargin: '-130px 0px -70% 0px' });
    Object.keys(byId).forEach(function (id) { io.observe(document.getElementById(id)); });
  }

  /* help search */
  var input = document.querySelector('[data-help-search]');
  if (input) {
    var root = document.querySelector('[data-help-root]');
    var groups = Array.prototype.slice.call(root.querySelectorAll('[data-help-group]'));
    var items = Array.prototype.slice.call(root.querySelectorAll('details'));
    var count = document.querySelector('[data-help-count]');
    var empty = document.querySelector('[data-help-empty]');
    var expand = document.querySelector('[data-help-expand]');
    var total = items.length;

    items.forEach(function (d) { d.dataset.text = d.textContent.toLowerCase(); });

    function apply() {
      var q = input.value.trim().toLowerCase();
      var shown = 0;
      items.forEach(function (d) {
        var hit = !q || d.dataset.text.indexOf(q) !== -1;
        d.hidden = !hit;
        if (hit) { shown++; if (q) d.open = true; }
      });
      groups.forEach(function (g) {
        var any = g.querySelector('details:not([hidden])');
        g.hidden = !any;
      });
      if (empty) empty.hidden = shown !== 0;
      if (count) count.textContent = q ? (shown + (shown === 1 ? ' answer' : ' answers') + ' match “' + input.value.trim() + '”') : '';
    }
    input.addEventListener('input', apply);
    input.addEventListener('search', apply);

    if (expand) {
      expand.addEventListener('click', function () {
        var anyClosed = items.some(function (d) { return !d.hidden && !d.open; });
        items.forEach(function (d) { if (!d.hidden) d.open = anyClosed; });
        expand.textContent = anyClosed ? 'Close all' : 'Open all';
      });
    }
    if (count) count.textContent = '';
    void total;
  }
})();
