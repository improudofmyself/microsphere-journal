/* Site visit counter, shown in the footer of every page.
   Counts one visit per browser session (opening several pages in one sitting counts once),
   using the free Abacus counting service: https://abacus.jasoncameron.dev
   If the service can't be reached, the footer simply shows nothing. */
(function () {
  var API = 'https://abacus.jasoncameron.dev';
  var KEY = 'microspherejournal.org/visits';
  var el = document.getElementById('visits');
  if (!el) return;

  function show(n) {
    if (typeof n !== 'number') return;
    el.textContent = n.toLocaleString('en-IN') + (n === 1 ? ' visit' : ' visits');
    el.hidden = false;
  }

  var counted = false;
  try { counted = sessionStorage.getItem('ms-visit-counted') === '1'; } catch (e) {}
  if (location.protocol === 'file:' || /^(localhost|127\.)/.test(location.hostname)) counted = true;

  fetch(API + (counted ? '/get/' : '/hit/') + KEY)
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d) return;
      if (!counted) { try { sessionStorage.setItem('ms-visit-counted', '1'); } catch (e) {} }
      show(d.value);
    })
    .catch(function () {});
})();
