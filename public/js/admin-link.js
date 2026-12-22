// Kdo jednou otevřel admin.html (nebo admin-hours.html), má od té doby v kalendáři vpravo nahoře odkaz na správu.
// Načítá se v <head> bez defer, aby odkaz při načítání neproblikl.
(function () {
  var ADMIN_KEY = 'adminLink';
  try {
    if (/\/admin(-hours)?(\.html)?$/.test(location.pathname)) localStorage.setItem(ADMIN_KEY, '1');
    if (localStorage.getItem(ADMIN_KEY)) document.documentElement.setAttribute('data-admin', '');
  } catch (e) { /* soukromý režim apod. */ }
})();
